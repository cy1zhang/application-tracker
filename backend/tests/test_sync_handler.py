import json

import pytest

from app import sync_handler
from app.repositories.dynamodb_sync import StaleSyncRun
from app.services.google_oauth import OAuthReconnectRequired


class FakeSyncs:
    def __init__(self):
        self.failures = []

    def fail(self, owner_id, run_id, generation, lease_id, status, now):
        self.failures.append((owner_id, run_id, generation, status))


@pytest.fixture
def setup(monkeypatch):
    for key in ("APPLICATIONS_TABLE", "EVENTS_TABLE", "USERS_TABLE", "SYNC_QUEUE_URL"):
        monkeypatch.setenv(key, key)
    syncs = FakeSyncs()
    monkeypatch.setattr(sync_handler, "_dependencies", lambda: {
        "client": object(), "syncs": syncs,
    })
    return syncs, monkeypatch


def delivery(count="1"):
    return {"Records": [{
        "messageId": "sqs-1",
        "body": json.dumps({"owner_id": "owner-a", "run_id": "run-1", "generation": 1}),
        "attributes": {"ApproximateReceiveCount": count},
    }]}


def test_transient_failure_returns_batch_failure_without_releasing_run(setup, caplog) -> None:
    syncs, monkeypatch = setup

    def fail(**kwargs):
        raise RuntimeError("private provider detail")

    monkeypatch.setattr(sync_handler, "process_sync_page", fail)

    assert sync_handler.handler(delivery(), None) == {
        "batchItemFailures": [{"itemIdentifier": "sqs-1"}]
    }
    assert syncs.failures == []
    assert "RuntimeError" in caplog.text
    assert "private provider detail" not in caplog.text


def test_exhausted_delivery_marks_partial_and_retries_to_dead_letter(setup) -> None:
    syncs, monkeypatch = setup

    def fail(**kwargs):
        raise RuntimeError("synthetic transient error")

    monkeypatch.setattr(sync_handler, "process_sync_page", fail)

    assert sync_handler.handler(delivery("5"), None)["batchItemFailures"] == [
        {"itemIdentifier": "sqs-1"}
    ]
    assert syncs.failures == [("owner-a", "run-1", 1, "partial")]


@pytest.mark.parametrize("error, status", [
    (OAuthReconnectRequired("revoked"), "reconnect_required"),
    (StaleSyncRun(), None),
])
def test_revoked_or_stale_work_is_acknowledged(setup, error, status) -> None:
    syncs, monkeypatch = setup

    def fail(**kwargs):
        raise error

    monkeypatch.setattr(sync_handler, "process_sync_page", fail)

    assert sync_handler.handler(delivery(), None) == {"batchItemFailures": []}
    assert [item[3] for item in syncs.failures] == ([status] if status else [])


def test_apply_plan_message_runs_apply_page_without_a_sync_run(setup) -> None:
    _, monkeypatch = setup
    calls = []
    monkeypatch.setattr(
        sync_handler, "_apply_plan_page", lambda dependencies, owner_id: calls.append(owner_id)
    )
    event = {"Records": [{
        "messageId": "sqs-1",
        "body": json.dumps({"mode": "apply_plan", "owner_id": "owner-a"}),
        "attributes": {"ApproximateReceiveCount": "1"},
    }]}

    assert sync_handler.handler(event, None) == {"batchItemFailures": []}
    assert calls == ["owner-a"]


def test_ai_drain_message_runs_one_drain_page_without_a_sync_run(setup) -> None:
    _, monkeypatch = setup
    calls = []
    monkeypatch.setattr(
        sync_handler, "_ai_drain_page", lambda dependencies, owner_id: calls.append(owner_id)
    )
    monkeypatch.setattr(sync_handler, "process_sync_page", lambda **kwargs: 1 / 0)
    event = {"Records": [{
        "messageId": "sqs-1",
        "body": json.dumps({"mode": "ai_drain", "owner_id": "owner-a"}),
        "attributes": {"ApproximateReceiveCount": "1"},
    }]}

    assert sync_handler.handler(event, None) == {"batchItemFailures": []}
    assert calls == ["owner-a"]


class FakeAutoApply:
    def __init__(self, mode):
        self.mode = mode

    def get_mode(self, owner_id):
        assert owner_id == "owner-a"
        return self.mode


class FakePublisher:
    def __init__(self):
        self.sent = []

    def send_message(self, *, QueueUrl, MessageBody):
        self.sent.append((QueueUrl, json.loads(MessageBody)))


class Run:
    def __init__(self, status):
        self.status = status
        self.mode = "incremental"
        self.processed_count = 3


@pytest.mark.parametrize("status, mode, drains", [
    ("completed", "on", 1),
    ("completed", "plan", 1),
    ("completed", "off", 0),
    ("running", "on", 0),
])
def test_completed_sync_run_enqueues_one_ai_drain(monkeypatch, status, mode, drains) -> None:
    for key in ("APPLICATIONS_TABLE", "EVENTS_TABLE", "USERS_TABLE"):
        monkeypatch.setenv(key, key)
    monkeypatch.setenv("SYNC_QUEUE_URL", "sync-queue")
    publisher = FakePublisher()
    monkeypatch.setattr(sync_handler, "_dependencies", lambda: {
        "client": object(), "syncs": FakeSyncs(), "publisher": publisher,
        "auto_apply": FakeAutoApply(mode),
    })
    monkeypatch.setattr(sync_handler, "process_sync_page", lambda **kwargs: Run(status))

    assert sync_handler.handler(delivery(), None) == {"batchItemFailures": []}
    assert publisher.sent == [
        ("sync-queue", {"mode": "ai_drain", "owner_id": "owner-a"})
    ] * drains


def test_dependencies_pass_the_sender_ignore_rules_to_the_worker(monkeypatch) -> None:
    from app.repositories.dynamodb_sender_ignore import DynamoSenderIgnoreRules

    for key in (
        "APPLICATIONS_TABLE", "EVENTS_TABLE", "USERS_TABLE", "SYNC_RUNS_TABLE",
        "OAUTH_STATES_TABLE", "GMAIL_KMS_KEY_ARN", "GMAIL_OAUTH_SECRET_NAME",
    ):
        monkeypatch.setenv(key, key)
    monkeypatch.setattr(sync_handler.boto3, "client", lambda *a, **k: object())

    rules = sync_handler._dependencies()["sender_ignore"]

    assert isinstance(rules, DynamoSenderIgnoreRules)
    assert rules._users_table == "USERS_TABLE"
