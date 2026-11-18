import json
from datetime import UTC, datetime
from uuid import uuid4

from boto3.dynamodb.types import TypeDeserializer
from botocore.exceptions import ClientError

from app.domain.ai import AI_DAILY_LIMIT
from app.repositories.dynamodb_sync import SyncUnavailable


def _publish(publisher, queue_url, owner_id, run_id, generation):
    try:
        publisher.send_message(
            QueueUrl=queue_url,
            MessageBody=json.dumps({
                "owner_id": owner_id, "run_id": run_id, "generation": generation,
            }),
        )
    except ClientError:
        # The run remains durable and the next recovery pass can enqueue it.
        pass


def _scan_pages(client, table, page_size, **filters):
    decoder = TypeDeserializer()
    request = {"TableName": table, "Limit": page_size, **filters}
    while True:
        page = client.scan(**request)
        for encoded in page.get("Items", []):
            yield {key: decoder.deserialize(value) for key, value in encoded.items()}
        if "LastEvaluatedKey" not in page:
            return
        request["ExclusiveStartKey"] = page["LastEvaluatedKey"]


def dispatch_daily(
    client, syncs, publisher, users_table, queue_url, now: datetime, *, page_size=100
):
    started = 0
    for user in _scan_pages(
        client, users_table, page_size,
        FilterExpression=(
            "attribute_exists(email) AND attribute_exists(encrypted_token) "
            "AND attribute_not_exists(deletion_state)"
        ),
        ProjectionExpression="owner_id",
    ):
        try:
            run = syncs.start(user["owner_id"], uuid4().hex, now)
        except SyncUnavailable:
            continue
        _publish(publisher, queue_url, run.owner_id, run.run_id, run.generation)
        started += 1
    return started


def recover_unfinished(
    client, publisher, users_table, sync_runs_table, queue_url, now: datetime,
    *, page_size=100,
):
    republished = 0
    for run in _scan_pages(
        client, sync_runs_table, page_size,
        FilterExpression=(
            "#state = :pending OR (#state = :running AND lease_expires_at < :now)"
        ),
        ExpressionAttributeNames={"#state": "status"},
        ExpressionAttributeValues={
            ":pending": {"S": "pending"},
            ":running": {"S": "running"},
            ":now": {"S": now.isoformat()},
        },
        ProjectionExpression="owner_id, run_id, generation",
    ):
        user_response = client.get_item(
            TableName=users_table,
            Key={"owner_id": {"S": run["owner_id"]}},
            ConsistentRead=True,
        )
        user = user_response.get("Item", {})
        if (
            user.get("active_run_id", {}).get("S") != run["run_id"]
            or user.get("generation", {}).get("N") != str(run["generation"])
            or "encrypted_token" not in user
        ):
            try:
                client.update_item(
                    TableName=sync_runs_table,
                    Key={
                        "owner_id": {"S": run["owner_id"]},
                        "run_id": {"S": run["run_id"]},
                    },
                    UpdateExpression=(
                        "SET #state = :failed, completed_at = :now "
                        "REMOVE lease_id, lease_expires_at"
                    ),
                    ConditionExpression="#state = :pending OR #state = :running",
                    ExpressionAttributeNames={"#state": "status"},
                    ExpressionAttributeValues={
                        ":failed": {"S": "failed"},
                        ":pending": {"S": "pending"},
                        ":running": {"S": "running"},
                        ":now": {"S": now.isoformat()},
                    },
                )
            except ClientError as error:
                if error.response["Error"]["Code"] != "ConditionalCheckFailedException":
                    raise
            continue
        _publish(publisher, queue_url, run["owner_id"], run["run_id"], int(run["generation"]))
        republished += 1
    return republished


def recover_deletions(
    client, publisher, users_table, deletion_queue_url, now: datetime, *, page_size=100
):
    republished = 0
    for user in _scan_pages(
        client, users_table, page_size,
        FilterExpression=(
            "deletion_state = :deleting AND "
            "(attribute_not_exists(deletion_lease_expires_at) "
            "OR deletion_lease_expires_at < :now)"
        ),
        ExpressionAttributeValues={
            ":deleting": {"S": "deleting"},
            ":now": {"N": str(int(now.timestamp()))},
        },
        ProjectionExpression="owner_id",
    ):
        try:
            publisher.send_message(
                QueueUrl=deletion_queue_url,
                MessageBody=json.dumps({
                    "kind": "delete_account", "owner_id": user["owner_id"],
                }),
            )
        except ClientError:
            # The record stays durable; the next recovery pass retries.
            continue
        republished += 1
    return republished


def recover_stranded_plans(
    client, publisher, users_table, events_table, queue_url, *, page_size=100
):
    """Enqueue apply_plan for auto-apply owners holding saved but unexecuted plans."""
    enqueued = 0
    for user in _scan_pages(
        client, users_table, page_size,
        FilterExpression="auto_apply_mode = :on AND attribute_not_exists(deletion_state)",
        ExpressionAttributeValues={":on": {"S": "on"}},
        ProjectionExpression="owner_id",
    ):
        if not _has_unexecuted_plan(client, events_table, user["owner_id"]):
            continue
        try:
            publisher.send_message(
                QueueUrl=queue_url,
                MessageBody=json.dumps({"mode": "apply_plan", "owner_id": user["owner_id"]}),
            )
        except ClientError:
            continue  # the plan stays saved; the next recovery pass retries
        enqueued += 1
    return enqueued


def recover_ai_queues(
    client, publisher, users_table, events_table, queue_url, now: datetime,
    *, page_size=100,
):
    """Enqueue ai_drain for ready owners with queued mail and budget left today."""
    enqueued = 0
    for user in _scan_pages(
        client, users_table, page_size,
        FilterExpression=(
            "auto_apply_mode IN (:on, :plan) AND ai_enabled = :true "
            "AND ai_key_status = :ok AND attribute_exists(ai_encrypted_key) "
            "AND attribute_exists(encrypted_token) "
            "AND attribute_not_exists(deletion_state) "
            "AND (attribute_not_exists(ai_usage_day) OR ai_usage_day <> :today "
            "OR ai_requests_today < :limit)"
        ),
        ExpressionAttributeValues={
            ":on": {"S": "on"}, ":plan": {"S": "plan"}, ":true": {"BOOL": True},
            ":ok": {"S": "ok"},
            ":today": {"S": now.astimezone(UTC).date().isoformat()},
            ":limit": {"N": str(AI_DAILY_LIMIT)},
        },
        ProjectionExpression="owner_id",
    ):
        if not _has_queued_message(client, events_table, user["owner_id"]):
            continue
        try:
            publisher.send_message(
                QueueUrl=queue_url,
                MessageBody=json.dumps({"mode": "ai_drain", "owner_id": user["owner_id"]}),
            )
        except ClientError:
            continue  # the mail stays queued; the next recovery pass retries
        enqueued += 1
    return enqueued


def _has_queued_message(client, events_table, owner_id) -> bool:
    # Mirrors dynamodb_email.is_queued.
    return _has_event(
        client, events_table, owner_id,
        "attribute_not_exists(ai_plan) AND attribute_not_exists(resolution) "
        "AND (outcome = :pending OR ai_backfill = :true)",
        {":pending": {"S": "pending_ai"}, ":true": {"BOOL": True}},
    )


def _has_unexecuted_plan(client, events_table, owner_id) -> bool:
    return _has_event(
        client, events_table, owner_id,
        "attribute_exists(ai_plan) AND attribute_not_exists(ai_plan.executed_at) "
        "AND attribute_not_exists(resolution) AND attribute_not_exists(undone_at)",
        {},
    )


def _has_event(client, events_table, owner_id, condition, values) -> bool:
    request = {
        "TableName": events_table,
        "KeyConditionExpression": "owner_id = :owner AND begins_with(event_id, :prefix)",
        "FilterExpression": condition,
        "ExpressionAttributeValues": {
            ":owner": {"S": owner_id}, ":prefix": {"S": "gmail#"}, **values,
        },
        "ProjectionExpression": "event_id",
    }
    while True:
        page = client.query(**request)
        if page.get("Items"):
            return True
        if "LastEvaluatedKey" not in page:
            return False
        request["ExclusiveStartKey"] = page["LastEvaluatedKey"]
