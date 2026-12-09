"""Mail from a sender the owner chose to ignore stops at the deterministic filter."""

from base64 import urlsafe_b64encode
from datetime import UTC, datetime, timedelta

import boto3
import pytest
from moto import mock_aws

from app.domain.applications import ApplicationCreate
from app.domain.sender_ignore import SenderIgnoreRule
from app.repositories.dynamodb import DynamoApplicationRepository
from app.repositories.dynamodb_email import DynamoEmailRepository
from app.repositories.dynamodb_gmail import DynamoGmailRepository
from app.repositories.dynamodb_sender_ignore import DynamoSenderIgnoreRules
from app.repositories.dynamodb_sync import DynamoSyncRepository
from app.repositories.dynamodb_tables import create_tables
from app.services.email_processing import process_message
from app.services.email_rules import ApplicationCandidate
from app.services.gmail_fetch import MessagePage
from app.services.sync_worker import process_sync_page

NOW = datetime(2026, 10, 18, tzinfo=UTC)
IGNORED = "Talent <talent@noise.example>"
RULES = [
    SenderIgnoreRule(
        rule_id="rule-1", kind="domain", value="noise.example",
        created_at=NOW - timedelta(days=3),
    )
]
# Application wording that would otherwise veto every hard filter.
INTERVIEW = "Acme invites you to interview for Software Engineer Intern."
VAGUE = "Acme has an update about your candidacy."


def _gmail(message_id, text, *, sender=IGNORED, subject="Your application", thread="thread-1"):
    return {
        "id": message_id,
        "threadId": thread,
        "internalDate": str(int(NOW.timestamp() * 1000)),
        "payload": {
            "mimeType": "text/plain",
            "headers": [
                {"name": "Subject", "value": subject},
                {"name": "From", "value": sender},
            ],
            "body": {"data": urlsafe_b64encode(text.encode()).decode().rstrip("=")},
        },
    }


def _unparseable(message_id, *, sender=IGNORED):
    return {
        "id": message_id,
        "threadId": "thread-u",
        "internalDate": str(int(NOW.timestamp() * 1000)),
        "payload": {"headers": [
            {"name": "Subject", "value": "Interview availability"},
            {"name": "From", "value": sender},
        ]},
    }


class ExplodingEscalator:
    def escalate(self, *args, **kwargs):
        raise AssertionError("ignored senders must never reach the AI")


@pytest.fixture
def setup():
    with mock_aws():
        client = boto3.client("dynamodb", region_name="us-east-1")
        create_tables(client, applications_table="Applications", events_table="Events")
        applications = DynamoApplicationRepository(
            client=client, applications_table="Applications", events_table="Events"
        )
        emails = DynamoEmailRepository(
            client=client, applications_table="Applications", events_table="Events"
        )
        application = applications.create(
            owner_id="user-a",
            payload=ApplicationCreate(
                company="Acme", role="Software Engineer Intern", status="applied"
            ),
            application_id="app-1", event_id="create-1",
            occurred_at=NOW - timedelta(days=1),
        )
        candidates = [
            ApplicationCandidate(application=application, thread_ids=frozenset({"thread-1"}))
        ]
        yield client, emails, candidates, applications


def _item(client, message_id, owner="user-a"):
    response = client.get_item(
        TableName="Events",
        Key={"owner_id": {"S": owner}, "event_id": {"S": f"gmail#{message_id}"}},
    )
    return response.get("Item")


@pytest.mark.parametrize("mode", ["off", "plan", "on"])
def test_ignored_sender_is_recorded_as_filtered_in_every_mode(setup, mode):
    client, emails, candidates, applications = setup

    outcome = process_message(
        "user-a", _gmail("m1", INTERVIEW), candidates, emails,
        escalator=ExplodingEscalator(), mode=mode, ignored_senders=RULES,
    )

    assert (outcome.outcome, outcome.reason) == ("ignored", "filtered:sender_ignored")
    item = _item(client, "m1")
    assert item["outcome"] == {"S": "ignored"}
    assert item["reason"] == {"S": "filtered:sender_ignored"}
    assert item["sender"] == {"S": IGNORED}
    assert "text" not in item and "evidence" not in item
    # Even an interview on a tracked thread is not applied.
    assert applications.get(owner_id="user-a", application_id="app-1").status == "applied"


@pytest.mark.parametrize("mode", ["off", "plan"])
def test_other_senders_are_unaffected(setup, mode):
    _, emails, candidates, _ = setup

    outcome = process_message(
        "user-a", _gmail("m1", VAGUE, sender="Recruiting <jobs@acme.example>"),
        candidates, emails, mode=mode, ignored_senders=RULES,
    )

    expected = "review_required" if mode == "off" else "pending_ai"
    assert outcome.outcome == expected


def test_ignored_sender_never_reaches_the_ai_queue_or_review(setup):
    client, emails, candidates, _ = setup

    process_message(
        "user-a", _gmail("m1", VAGUE), candidates, emails, mode="plan",
        ignored_senders=RULES,
    )
    process_message(
        "user-a", _gmail("m2", VAGUE), candidates, emails, mode="off",
        ignored_senders=RULES,
    )

    for message_id in ("m1", "m2"):
        item = _item(client, message_id)
        assert item["outcome"] == {"S": "ignored"}
        assert item["reason"] == {"S": "filtered:sender_ignored"}


@pytest.mark.parametrize("mode", ["off", "on"])
def test_unparseable_mail_from_an_ignored_sender_is_filtered(setup, mode):
    client, emails, _, _ = setup

    outcome = process_message(
        "user-a", _unparseable("u1"), [], emails, mode=mode, ignored_senders=RULES,
    )
    other = process_message(
        "user-a", _unparseable("u2", sender="jobs@acme.example"), [], emails,
        mode=mode, ignored_senders=RULES,
    )

    assert (outcome.outcome, outcome.reason) == ("ignored", "filtered:sender_ignored")
    assert _item(client, "u1")["subject"] == {"S": "Interview availability"}
    assert (other.outcome, other.reason) == ("review_required", "unparseable_message")


def test_rules_do_not_reprocess_recorded_mail(setup):
    _, emails, candidates, _ = setup
    first = process_message("user-a", _gmail("m1", VAGUE), candidates, emails, mode="plan")

    replay = process_message(
        "user-a", _gmail("m1", VAGUE), candidates, emails, mode="plan",
        ignored_senders=RULES,
    )

    assert first.outcome == replay.outcome == "pending_ai"


def test_no_rules_keeps_existing_behaviour(setup):
    _, emails, candidates, _ = setup

    outcome = process_message("user-a", _gmail("m1", VAGUE), candidates, emails, mode="plan")

    assert outcome.outcome == "pending_ai"


# -- sync worker wiring --------------------------------------------------------


TOKEN = {"ciphertext": "c", "nonce": "n", "encrypted_data_key": "k"}


class FakeCipher:
    def decrypt_refresh_token(self, owner_id, encrypted):
        return "synthetic-refresh"


class FakeOAuth:
    def refresh_access_token(self, refresh_token):
        return "synthetic-access"


class FakeFetch:
    def profile_history_id(self, access_token):
        return "100"

    def list_import_page(self, access_token, boundary, page_token):
        return MessagePage(["w1", "w2"], None)

    def get_message(self, access_token, message_id):
        sender = IGNORED if message_id == "w1" else "Recruiting <jobs@acme.example>"
        return _gmail(message_id, VAGUE, sender=sender, thread=f"t-{message_id}")


class FakePublisher:
    def send_message(self, **kwargs):
        pass


def test_sync_worker_loads_the_owner_rules_and_filters():
    with mock_aws():
        client = boto3.client("dynamodb", region_name="us-east-1")
        create_tables(
            client, applications_table="Applications", events_table="Events",
            users_table="Users", sync_runs_table="SyncRuns",
        )
        connections = DynamoGmailRepository(
            client=client, users_table="Users", oauth_states_table="OAuthStates"
        )
        connections.save_connection("owner-a", 0, "a@example.test", TOKEN, NOW)
        syncs = DynamoSyncRepository(client=client, users_table="Users", sync_runs_table="SyncRuns")
        run = syncs.start("owner-a", "run-1", NOW)
        rules = DynamoSenderIgnoreRules(client=client, users_table="Users")
        rules.add("owner-a", kind="domain", value="noise.example", expected_version=0,
                  rule_id="rule-1", created_at=NOW)
        rules.add("owner-b", kind="domain", value="acme.example", expected_version=0,
                  rule_id="rule-2", created_at=NOW)
        emails = DynamoEmailRepository(
            client=client, applications_table="Applications", events_table="Events",
            users_table="Users", guard_generation=run.generation, guard_run_id=run.run_id,
        )

        process_sync_page(
            owner_id="owner-a", run_id="run-1", generation=run.generation,
            lease_id="lease-1", now=NOW, syncs=syncs, connections=connections,
            cipher=FakeCipher(), oauth=FakeOAuth(), fetch=FakeFetch(),
            applications=DynamoApplicationRepository(
                client=client, applications_table="Applications", events_table="Events"
            ),
            emails=emails, publisher=FakePublisher(), queue_url="q",
            sender_ignore=rules,
        )

        assert _item(client, "w1", "owner-a")["reason"] == {"S": "filtered:sender_ignored"}
        # owner-b's rule for acme.example does not apply to owner-a's mail.
        assert _item(client, "w2", "owner-a")["reason"] != {"S": "filtered:sender_ignored"}
