import json
import logging
from base64 import urlsafe_b64encode
from datetime import UTC, datetime, timedelta

import boto3
import pytest
from moto import mock_aws

from app.domain.ai import AiProvider
from app.repositories.dynamodb import DynamoApplicationRepository
from app.repositories.dynamodb_account import DynamoAccountRepository
from app.repositories.dynamodb_ai import DynamoAiSettingsRepository
from app.repositories.dynamodb_auto_apply import DynamoAutoApplySettings
from app.repositories.dynamodb_email import DynamoEmailRepository
from app.repositories.dynamodb_gmail import DynamoGmailRepository
from app.repositories.dynamodb_tables import create_tables
from app.services.ai_providers import ProviderError
from app.services.ai_queue import AiQueueService
from app.services.ai_queue_drain import drain_ai_queue_page
from app.services.email_processing import process_message

NOW = datetime(2026, 10, 18, 12, tzinfo=UTC)
TODAY = "2026-10-18"
TOKEN = {"ciphertext": "c", "nonce": "n", "encrypted_data_key": "k"}
AI_KEY = {"ciphertext": "ai-c", "nonce": "ai-n", "encrypted_data_key": "ai-k"}
SECRET = "synthetic-provider-key-0000"
BODY = "We invite you to interview for the Software Engineer Intern role at Acme."
FIELDS = ("company", "role", "employment_type", "season", "year", "status", "requisition_id")
MODELS = {AiProvider.GEMINI: "gemini-test-model"}


def _gmail(message_id, *, received):
    return {
        "id": message_id,
        "threadId": f"thread-{message_id}",
        "internalDate": str(int(received.timestamp() * 1000)),
        "payload": {
            "mimeType": "text/plain",
            "headers": [
                {"name": "Subject", "value": "Update"},
                {"name": "From", "value": "Recruiting <jobs@acme.test>"},
            ],
            "body": {"data": urlsafe_b64encode(BODY.encode()).decode().rstrip("=")},
        },
    }


def _output():
    values = {field: None for field in FIELDS}
    evidence = {field: None for field in FIELDS}
    values.update(company="Acme", status="interviewing")
    evidence.update(company="role at Acme", status="invite you to interview")
    return {**values, "kind": "application_update", "evidence": evidence}


class Cipher:
    def decrypt_refresh_token(self, owner_id, encrypted):
        return "refresh"

    def decrypt(self, owner_id, credential_type, encrypted):
        assert credential_type == "ai_api_key"
        return SECRET


class OAuth:
    def refresh_access_token(self, token):
        return "access"


class Fetch:
    def __init__(self):
        self.messages = {}
        self.calls = []
        self.on_fetch = None

    def get_message(self, access_token, message_id):
        self.calls.append(message_id)
        if self.on_fetch is not None:
            self.on_fetch()
        return self.messages[message_id]


class Provider:
    def __init__(self):
        self.calls = []
        self.results = []

    def extract(self, api_key, model, prompt_input):
        assert api_key == SECRET and model == "gemini-test-model"
        self.calls.append(prompt_input.user)
        result = self.results.pop(0) if self.results else _output()
        if isinstance(result, Exception):
            raise result
        if callable(result):
            return result()
        return result


class Publisher:
    def __init__(self):
        self.sent = []

    def send_message(self, *, QueueUrl, MessageBody):
        self.sent.append((QueueUrl, json.loads(MessageBody)))


class Env:
    pass


@pytest.fixture
def env():
    with mock_aws():
        client = boto3.client("dynamodb", region_name="us-east-1")
        create_tables(
            client, applications_table="Applications", events_table="Events",
            users_table="Users",
        )
        e = Env()
        e.client = client
        e.auto_apply = DynamoAutoApplySettings(client=client, users_table="Users")
        e.ai = DynamoAiSettingsRepository(client=client, users_table="Users")
        e.accounts = DynamoAccountRepository(client=client, users_table="Users")
        e.applications = DynamoApplicationRepository(
            client=client, applications_table="Applications", events_table="Events"
        )
        e.emails = DynamoEmailRepository(
            client=client, applications_table="Applications", events_table="Events",
            plan_users_table="Users",
        )
        e.connections = DynamoGmailRepository(
            client=client, users_table="Users", oauth_states_table="OAuthStates"
        )
        e.fetch = Fetch()
        e.provider = Provider()
        e.publisher = Publisher()
        for owner in ("user-a", "user-b"):
            ready(e, owner)
        yield e


def ready(e, owner, mode="plan"):
    e.connections.save_connection(owner, 0, f"{owner}@example.test", TOKEN, NOW)
    e.auto_apply.set_mode(owner, mode)
    e.ai.save(owner, AiProvider.GEMINI, AI_KEY, "0000", True, NOW)


def queue(e, message_id, *, owner="user-a", age_days=0):
    gmail = _gmail(message_id, received=NOW - timedelta(days=age_days))
    e.fetch.messages[message_id] = gmail
    process_message(owner, gmail, [], e.emails, mode="plan")


def drain(e, owner="user-a", page_size=5):
    service = AiQueueService(
        emails=e.emails, settings=e.auto_apply, applications=e.applications,
        connections=e.connections, cipher=Cipher(), oauth=OAuth(), fetch=e.fetch,
        clock=lambda: NOW, publisher=e.publisher, queue_url="sync-queue",
    )
    return drain_ai_queue_page(
        owner, service=service, emails=e.emails, ai_settings=e.ai,
        auto_apply=e.auto_apply, cipher=Cipher(), provider_factory=lambda _: e.provider,
        models=MODELS, publisher=e.publisher, queue_url="sync-queue",
        clock=lambda: NOW, page_size=page_size,
    )


def queued(e, owner="user-a"):
    return [item["source_message_id"] for item in e.emails.list_ai_queue(owner)]


def requests_today(e, owner="user-a"):
    return e.ai.public_view(owner, TODAY).requests_today


def set_usage(e, count, owner="user-a"):
    e.client.update_item(
        TableName="Users", Key={"owner_id": {"S": owner}},
        UpdateExpression="SET ai_usage_day = :d, ai_requests_today = :n",
        ExpressionAttributeValues={":d": {"S": TODAY}, ":n": {"N": str(count)}},
    )


def created(e, owner="user-a"):
    return e.applications.list(owner_id=owner, limit=10, cursor=None).items


def test_plan_mode_saves_plans_oldest_first_without_executing(env) -> None:
    queue(env, "new", age_days=0)
    queue(env, "old", age_days=2)

    result = drain(env)

    assert (result.requests, result.stopped, result.remaining) == (2, None, False)
    assert list(dict.fromkeys(env.fetch.calls)) == ["old", "new"]
    assert queued(env) == []
    for message_id in ("old", "new"):
        stored = env.emails.get_event_item("user-a", message_id)
        assert stored["ai_plan"]["model"] == "gemini-test-model"
        assert "executed_at" not in stored["ai_plan"]
    assert created(env) == []
    assert requests_today(env) == 2
    assert env.publisher.sent == []


def test_on_mode_executes_through_the_audited_path(env) -> None:
    env.auto_apply.set_mode("user-a", "on")
    queue(env, "m1")

    assert drain(env).requests == 1

    stored = env.emails.get_event_item("user-a", "m1")
    assert stored["outcome"] == "applied" and stored["ai_plan"]["executed_at"]
    [application] = created(env)
    assert application.company == "Acme"
    history = env.applications.list_events(
        owner_id="user-a", application_id=application.application_id
    )
    assert [event.event_type for event in history] == ["created"]


def test_budget_exhaustion_stops_and_leaves_items_queued(env) -> None:
    for index in range(3):
        queue(env, f"m{index}", age_days=3 - index)
    set_usage(env, 49)

    result = drain(env)

    assert (result.requests, result.stopped) == (1, "budget")
    assert queued(env) == ["m1", "m2"]
    assert requests_today(env) == 50
    assert env.publisher.sent == []
    env.fetch.calls.clear()
    assert drain(env).stopped == "budget"
    assert env.fetch.calls == [] and len(env.provider.calls) == 1


def test_invalid_key_is_marked_and_stops_the_drain(env) -> None:
    queue(env, "m1", age_days=1)
    queue(env, "m2")
    env.provider.results = [ProviderError("invalid_key")]

    result = drain(env)

    assert (result.requests, result.stopped) == (1, "invalid_key")
    assert env.ai.get("user-a").key_status == "invalid"
    assert queued(env) == ["m1", "m2"]
    assert drain(env).stopped == "no_provider"


@pytest.mark.parametrize("category", ["rate_limited", "provider_unavailable"])
def test_provider_outage_stops_without_retrying(env, category) -> None:
    queue(env, "m1", age_days=1)
    queue(env, "m2")
    env.provider.results = [ProviderError(category)]

    result = drain(env)

    assert (result.requests, result.stopped) == (1, category)
    assert len(env.provider.calls) == 1
    assert queued(env) == ["m1", "m2"]
    assert env.ai.get("user-a").key_status == "ok"


def test_invalid_output_moves_on_and_third_one_goes_to_review(env) -> None:
    queue(env, "bad", age_days=1)
    queue(env, "good")
    env.provider.results = [{"not": "an extraction"}]

    assert drain(env).requests == 2
    assert queued(env) == ["bad"]
    assert int(env.emails.get_event_item("user-a", "bad")["ai_attempts"]) == 1

    env.provider.results = [ProviderError("invalid_output"), {"still": "bad"}]
    drain(env)
    drain(env)

    stored = env.emails.get_event_item("user-a", "bad")
    assert stored["outcome"] == "review_required"
    assert stored["rule_reason"] == "ai_invalid_output"
    assert queued(env) == []


@pytest.mark.parametrize("setup, reason", [
    (lambda e: e.auto_apply.set_mode("user-a", "off"), "auto_apply_off"),
    (lambda e: e.ai.save("user-a", AiProvider.GEMINI, None, None, False, NOW), "no_provider"),
    (lambda e: e.ai.delete("user-a"), "no_provider"),
])
def test_off_mode_and_missing_provider_do_nothing(env, setup, reason) -> None:
    queue(env, "m1")
    setup(env)

    assert drain(env).stopped == reason

    assert env.provider.calls == [] and env.fetch.calls == []
    assert requests_today(env) == 0


def test_provider_without_a_configured_model_does_nothing(env) -> None:
    queue(env, "m1")
    env.ai.save("user-a", AiProvider.OPENAI, AI_KEY, "0000", True, NOW)

    assert drain(env).stopped == "no_provider"
    assert env.provider.calls == []


def test_second_owner_is_never_touched(env) -> None:
    queue(env, "a1")
    queue(env, "b1", owner="user-b")
    set_usage(env, 3, owner="user-b")
    before = env.client.get_item(
        TableName="Users", Key={"owner_id": {"S": "user-b"}}, ConsistentRead=True
    )["Item"]

    drain(env)

    assert set(env.fetch.calls) == {"a1"}
    assert queued(env, "user-b") == ["b1"]
    after = env.client.get_item(
        TableName="Users", Key={"owner_id": {"S": "user-b"}}, ConsistentRead=True
    )["Item"]
    assert after == before


def test_deleting_account_is_not_drained(env) -> None:
    queue(env, "m1")
    env.accounts.begin_deletion("user-a", "name-a", NOW)

    result = drain(env)

    assert result.requests == 0 and result.stopped is not None
    assert env.provider.calls == []
    assert requests_today(env) == 0
    assert "ai_plan" not in env.emails.get_event_item("user-a", "m1")


def test_deletion_during_the_drain_stops_before_another_request(env) -> None:
    queue(env, "m1", age_days=1)
    queue(env, "m2")

    def begin_then_answer():
        env.accounts.begin_deletion("user-a", "name-a", NOW)
        return _output()

    env.provider.results = [begin_then_answer]

    result = drain(env)

    assert (result.requests, result.stopped) == (1, "gmail_changed")
    assert len(env.provider.calls) == 1
    for message_id in ("m1", "m2"):
        assert "ai_plan" not in env.emails.get_event_item("user-a", message_id)


@pytest.mark.parametrize("change", [
    lambda e: e.ai.save("user-a", AiProvider.GEMINI, None, None, False, NOW),
    lambda e: e.ai.save("user-a", AiProvider.GEMINI, AI_KEY, "1111", True, NOW),
    lambda e: e.ai.delete("user-a"),
])
@pytest.mark.parametrize("mode", ["plan", "on"])
def test_result_is_discarded_when_ai_settings_change_during_the_call(env, change, mode) -> None:
    env.auto_apply.set_mode("user-a", mode)
    queue(env, "m1", age_days=1)
    queue(env, "m2")

    def change_then_answer():
        change(env)
        return _output()

    env.provider.results = [change_then_answer]

    result = drain(env)

    assert (result.requests, result.stopped) == (1, "settings_changed")
    assert queued(env) == ["m1", "m2"]
    assert "ai_attempts" not in env.emails.get_event_item("user-a", "m1")
    assert created(env) == []


def test_gmail_reconnect_after_fetch_stops_before_the_provider_call(env) -> None:
    queue(env, "m1")

    def reconnect():
        env.fetch.on_fetch = None
        env.connections.disconnect("user-a")
        env.connections.save_connection("user-a", 2, "user-a@example.test", TOKEN, NOW)

    env.fetch.on_fetch = reconnect

    result = drain(env)

    assert (result.requests, result.stopped) == (0, "gmail_unavailable")
    assert env.provider.calls == []
    assert requests_today(env) == 0
    assert queued(env) == ["m1"]


def test_full_page_with_progress_enqueues_one_more_drain(env) -> None:
    for index in range(3):
        queue(env, f"m{index}", age_days=3 - index)

    result = drain(env, page_size=2)

    assert (result.requests, result.remaining) == (2, True)
    assert env.publisher.sent == [
        ("sync-queue", {"mode": "ai_drain", "owner_id": "user-a"})
    ]
    assert queued(env) == ["m2"]


def test_last_page_and_stopped_page_do_not_enqueue(env) -> None:
    queue(env, "m1", age_days=1)
    queue(env, "m2")
    assert drain(env, page_size=2).remaining is False
    assert env.publisher.sent == []

    for index in range(3):
        queue(env, f"n{index}", age_days=3 - index)
    env.provider.results = [ProviderError("rate_limited")]
    drain(env, page_size=2)
    assert env.publisher.sent == []


def test_concurrent_drain_holding_the_lease_is_skipped(env) -> None:
    queue(env, "m1")
    assert env.ai.claim_queue_drain("user-a", "other", now=NOW, seconds=600)

    assert drain(env).stopped == "lease_unavailable"
    assert env.provider.calls == []

    env.ai.release_queue_drain("user-a", "other")
    assert drain(env).requests == 1


def test_expired_lease_is_taken_over_and_released_after_the_page(env) -> None:
    queue(env, "m1")
    assert env.ai.claim_queue_drain(
        "user-a", "crashed", now=NOW - timedelta(minutes=11), seconds=600
    )

    assert drain(env).requests == 1

    item = env.client.get_item(
        TableName="Users", Key={"owner_id": {"S": "user-a"}}, ConsistentRead=True
    )["Item"]
    assert "ai_drain_lease" not in item and "ai_drain_until" not in item


def test_logs_carry_no_content_prompt_output_or_key(env, caplog) -> None:
    queue(env, "m1")
    caplog.set_level(logging.DEBUG, logger="app")

    drain(env)

    assert "ai_drain_page" in caplog.text
    for private in (SECRET, "Acme", "interview", "Recruiting", "m1"):
        assert private not in caplog.text
