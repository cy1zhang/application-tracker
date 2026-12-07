"""Independent owner-isolation, concurrency and filter-order tests; synthetic mail only."""

from base64 import urlsafe_b64encode
from datetime import UTC, datetime
from itertools import product
from random import Random
from unittest.mock import Mock

import boto3
import pytest
from fastapi.testclient import TestClient
from moto import mock_aws

from app.api.dependencies import (
    get_application_repository,
    get_current_subject,
    get_review_repository,
    get_sender_ignore_repository,
)
from app.domain.applications import ApplicationCreate, ApplicationStatus
from app.domain.sender_ignore import SenderIgnoreRule, SenderIgnoreRuleCreate
from app.main import app
from app.repositories.dynamodb import DynamoApplicationRepository
from app.repositories.dynamodb_email import DynamoEmailRepository
from app.repositories.dynamodb_reviews import DynamoReviewRepository
from app.repositories.dynamodb_sender_ignore import DynamoSenderIgnoreRules
from app.repositories.dynamodb_tables import create_tables
from app.services import email_processing
from app.services.email_filters import sender_ignored
from app.services.email_rules import RuleDecision
from app.services.gmail_message import ParsedGmailMessage

NOW = datetime(2026, 12, 1, 12, tzinfo=UTC)


@pytest.fixture
def codex_store():
    with mock_aws():
        client = boto3.client(
            "dynamodb", region_name="us-east-1",
            aws_access_key_id="testing", aws_secret_access_key="testing",
        )
        create_tables(
            client, applications_table="Applications", events_table="Events",
            users_table="Users",
        )
        common = {"client": client, "applications_table": "Applications", "events_table": "Events"}
        yield {
            "client": client,
            "rules": DynamoSenderIgnoreRules(client=client, users_table="Users"),
            "emails": DynamoEmailRepository(**common),
            "applications": DynamoApplicationRepository(**common),
            "reviews": DynamoReviewRepository(**common),
        }


def as_owner(owner):
    # Ownership comes exclusively from the injected verified subject, never a header or body field.
    app.dependency_overrides[get_current_subject] = lambda: owner


@pytest.fixture
def codex_api(codex_store):
    overrides = app.dependency_overrides.copy()
    app.dependency_overrides[get_sender_ignore_repository] = lambda: codex_store["rules"]
    app.dependency_overrides[get_review_repository] = lambda: codex_store["reviews"]
    app.dependency_overrides[get_application_repository] = lambda: codex_store["applications"]
    as_owner("fixture-owner-a")
    with TestClient(app) as api:
        try:
            yield api
        finally:
            app.dependency_overrides.clear()
            app.dependency_overrides.update(overrides)


def add(api, value="fixture-digest.example", kind="domain", version=0):
    return api.post("/sender-ignore-rules", json={
        "kind": kind, "value": value, "expected_version": version,
    })


def event(store, message_id, owner="fixture-owner-a"):
    return store["client"].get_item(
        TableName="Events",
        Key={"owner_id": {"S": owner}, "event_id": {"S": f"gmail#{message_id}"}},
        ConsistentRead=True,
    ).get("Item")


def seed_unreadable(store, message_id, owner="fixture-owner-a"):
    store["emails"].record_unparseable(
        owner_id=owner, message_id=message_id, received_at=NOW,
        subject="Weekly fixture digest", sender="news@fixture-digest.example",
    )


def dismiss(api, *pairs):
    return api.post("/reviews/dismiss", json={"items": [
        {"message_id": message_id, "expected_review_version": version}
        for message_id, version in pairs
    ]})


@pytest.mark.parametrize("kind,value", [
    ("address", "  NEWS@Fixture-Digest.Example  "),
    ("domain", "  Fixture-Digest.EXAMPLE  "),
])
def test_codex_rules_round_trip_normalize_and_repeat_without_writes(codex_api, codex_store, kind, value):
    api = codex_api
    assert api.get("/sender-ignore-rules").json() == {"version": 0, "items": []}
    created = add(api, value, kind)
    assert created.status_code == 201
    body = created.json()
    assert body["version"] == 1
    [rule] = body["items"]
    assert rule["value"] == value.strip().lower()
    assert rule["kind"] == kind
    assert api.get("/sender-ignore-rules").json() == body
    users_key = {"owner_id": {"S": "fixture-owner-a"}}
    before = codex_store["client"].get_item(TableName="Users", Key=users_key)["Item"]
    for version in (0, 1, 99):
        repeated = add(api, value, kind, version)
        assert repeated.status_code == 200
        assert repeated.json() == body
    assert codex_store["client"].get_item(TableName="Users", Key=users_key)["Item"] == before

    deleted = api.delete(f"/sender-ignore-rules/{rule['rule_id']}?expected_version=1")
    assert deleted.status_code == 200
    assert deleted.json() == {"version": 2, "items": []}
    after = codex_store["client"].get_item(TableName="Users", Key=users_key)["Item"]
    for version in (0, 1, 2):
        replay = api.delete(f"/sender-ignore-rules/{rule['rule_id']}?expected_version={version}")
        assert replay.status_code == 200
        assert replay.json() == deleted.json()
    assert codex_store["client"].get_item(TableName="Users", Key=users_key)["Item"] == after


def test_codex_b_cannot_read_modify_or_delete_a_rules_even_with_the_same_value(codex_api):
    api = codex_api
    a = add(api).json()
    a_id = a["items"][0]["rule_id"]
    as_owner("fixture-owner-b")
    assert api.get("/sender-ignore-rules").json() == {"version": 0, "items": []}
    b_response = add(api)
    assert b_response.status_code == 201
    b = b_response.json()
    assert b["items"][0]["rule_id"] != a_id
    # Even a valid rule id and version from A cannot target A's partition.
    for version in (0, 1):
        deleted = api.delete(f"/sender-ignore-rules/{a_id}?expected_version={version}")
        assert deleted.status_code == 200
        assert deleted.json() == b
    assert add(api, "other-fixture.example", version=1).status_code == 201
    as_owner("fixture-owner-a")
    assert api.get("/sender-ignore-rules").json() == a


def test_codex_stale_new_rule_and_existing_rule_delete_return_409_without_mutation(codex_api):
    api = codex_api
    first = add(api).json()
    rule_id = first["items"][0]["rule_id"]
    second = add(api, "other-fixture.example", version=1).json()
    for stale in (0, 1):
        response = add(api, "third-fixture.example", version=stale)
        assert response.status_code == 409
        assert response.json() == {"detail": "Sender ignore rules changed"}
        response = api.delete(f"/sender-ignore-rules/{rule_id}?expected_version={stale}")
        assert response.status_code == 409
        assert api.get("/sender-ignore-rules").json() == second
    assert api.delete(f"/sender-ignore-rules/{rule_id}?expected_version=2").json()["version"] == 3


@pytest.mark.parametrize("operation", ["rule", "dismiss-body", "dismiss-item"])
def test_codex_body_owner_injection_is_rejected(codex_api, codex_store, operation):
    seed_unreadable(codex_store, "private", "fixture-owner-b")
    before = event(codex_store, "private", "fixture-owner-b")
    if operation == "rule":
        response = codex_api.post("/sender-ignore-rules", json={
            "kind": "domain", "value": "fixture-digest.example", "expected_version": 0,
            "owner_id": "fixture-owner-b",
        })
    else:
        body = {"items": [{"message_id": "private", "expected_review_version": 0}]}
        target = body if operation == "dismiss-body" else body["items"][0]
        target["owner_id"] = "fixture-owner-b"
        response = codex_api.post("/reviews/dismiss", json=body)
    assert response.status_code == 422
    assert codex_store["rules"].get("fixture-owner-b").items == []
    assert event(codex_store, "private", "fixture-owner-b") == before


def test_codex_b_cannot_read_or_dismiss_a_review_and_same_message_ids_stay_isolated(codex_api, codex_store):
    seed_unreadable(codex_store, "a-only")
    seed_unreadable(codex_store, "shared")
    seed_unreadable(codex_store, "shared", "fixture-owner-b")
    before = {key: event(codex_store, key) for key in ("a-only", "shared")}
    as_owner("fixture-owner-b")
    assert [item["message_id"] for item in codex_api.get("/reviews").json()["items"]] == ["shared"]
    response = dismiss(codex_api, ("a-only", 0), ("shared", 0))
    assert response.status_code == 200
    assert response.json() == {"results": [
        {"message_id": "a-only", "result": "not_found"},
        {"message_id": "shared", "result": "dismissed"},
    ]}
    assert event(codex_store, "shared", "fixture-owner-b")["resolution"] == {"S": "reject"}
    assert {key: event(codex_store, key) for key in before} == before
    as_owner("fixture-owner-a")
    assert {item["message_id"] for item in codex_api.get("/reviews").json()["items"]} == set(before)


def test_codex_mixed_dismiss_results_preserve_order_and_conflicts_are_per_item(codex_api, codex_store):
    for message_id in ("fresh", "stale", "elsewhere"):
        seed_unreadable(codex_store, message_id)
    client = codex_store["client"]
    client.update_item(
        TableName="Events", Key={"owner_id": {"S": "fixture-owner-a"}, "event_id": {"S": "gmail#stale"}},
        UpdateExpression="SET review_version = :v", ExpressionAttributeValues={":v": {"N": "2"}},
    )
    client.update_item(
        TableName="Events", Key={"owner_id": {"S": "fixture-owner-a"}, "event_id": {"S": "gmail#elsewhere"}},
        UpdateExpression="SET resolution = :r", ExpressionAttributeValues={":r": {"S": "create"}},
    )
    unchanged = {key: event(codex_store, key) for key in ("stale", "elsewhere")}
    response = dismiss(codex_api, ("fresh", 0), ("missing", 0), ("stale", 0), ("elsewhere", 0), ("fresh", 99))
    assert response.status_code == 200  # Bulk conflicts belong to individual results, not HTTP 409.
    assert response.json() == {"results": [
        {"message_id": key, "result": result} for key, result in [
            ("fresh", "dismissed"), ("missing", "not_found"), ("stale", "version_conflict"),
            ("elsewhere", "version_conflict"), ("fresh", "dismissed"),
        ]
    ]}
    assert {key: event(codex_store, key) for key in unchanged} == unchanged
    assert dismiss(codex_api, ("stale", 2)).json()["results"][0]["result"] == "dismissed"


def test_codex_repeated_dismiss_is_a_storage_noop(codex_api, codex_store):
    seed_unreadable(codex_store, "repeat")
    assert dismiss(codex_api, ("repeat", 0)).status_code == 200
    before = event(codex_store, "repeat")
    for version in (0, 1, 99):
        assert dismiss(codex_api, ("repeat", version), ("repeat", version)).json() == {"results": [
            {"message_id": "repeat", "result": "dismissed"},
            {"message_id": "repeat", "result": "dismissed"},
        ]}
        assert event(codex_store, "repeat") == before


@pytest.mark.parametrize("size", [0, 1, 99, 100, 101])
def test_codex_dismiss_cap_is_one_through_100_and_oversized_request_is_atomic(codex_api, codex_store, size):
    seed_unreadable(codex_store, "boundary")
    before = event(codex_store, "boundary")
    response = dismiss(codex_api, *[("boundary", 0)] * size)
    if 1 <= size <= 100:
        assert response.status_code == 200
        assert response.json()["results"] == [{"message_id": "boundary", "result": "dismissed"}] * size
    else:
        assert response.status_code == 422
        assert event(codex_store, "boundary") == before


@pytest.mark.parametrize("app_version,review_version", [(1, 4), (2, 3)])
def test_codex_stale_single_resolution_returns_409(codex_api, codex_store, app_version, review_version):
    codex_store["applications"].create(
        owner_id="fixture-owner-a", application_id="fixture-row", event_id="fixture-create", occurred_at=NOW,
        payload=ApplicationCreate(company="Fixture Company", role="Fixture Engineer", status="applied"),
    )
    updated = codex_api.patch("/applications/fixture-row", json={
        "expected_version": 1, "role": "Fixture Updated Engineer",
    })
    assert updated.status_code == 200
    assert updated.json()["version"] == 2
    codex_store["emails"].record(
        owner_id="fixture-owner-a",
        message=ParsedGmailMessage(
            message_id="linked", thread_id="fixture-thread", received_at=NOW,
            sender="jobs@fixture-company.example", subject="Fixture interview", text="We invite you to interview.",
        ),
        decision=RuleDecision(outcome="review_required", reason="nonaffirmative_event", application_id="fixture-row", status=ApplicationStatus.INTERVIEWING),
    )
    codex_store["client"].update_item(
        TableName="Events", Key={"owner_id": {"S": "fixture-owner-a"}, "event_id": {"S": "gmail#linked"}},
        UpdateExpression="SET review_version = :v", ExpressionAttributeValues={":v": {"N": "4"}},
    )
    before = event(codex_store, "linked")
    response = codex_api.post("/reviews/linked/resolve", json={
        "action": "accept", "expected_version": app_version, "expected_review_version": review_version,
    })
    assert response.status_code == 409
    assert event(codex_store, "linked") == before
    assert codex_store["applications"].get(owner_id="fixture-owner-a", application_id="fixture-row").version == 2


def gmail(message_id, sender, readable=True):
    payload = {"headers": [
        {"name": "From", "value": sender},
        {"name": "Subject", "value": "Fixture Company: your application interview"},
    ]}
    if readable:
        payload.update(mimeType="text/plain", body={"data": urlsafe_b64encode(
            b"Fixture Company invites you to interview for Fixture Engineer."
        ).decode().rstrip("=")})
    return {"id": message_id, "threadId": f"thread-{message_id}",
            "internalDate": str(int(NOW.timestamp() * 1000)), "payload": payload}


def generated_cases():
    """Exhaustive small shape/case enumeration over deterministic random synthetic domains."""
    rng = Random(8353)
    domains = ["acme.example"] + [
        "fixture-" + "".join(rng.choices("abcdefghijklmnop", k=8)) + ".example"
        for _ in range(3)
    ]
    for domain, kind in product(domains, ("address", "domain")):
        local = "fixture-" + "".join(rng.choices("abcdefgh", k=5))
        raw_value = f"{local}@{domain}" if kind == "address" else domain
        normalized = SenderIgnoreRuleCreate(kind=kind, value=f" {raw_value.upper()} ", expected_version=0)
        rule = SenderIgnoreRule(rule_id="fixture-rule", kind=kind, value=normalized.value, created_at=NOW)
        shapes = [
            (local, domain, True),
            ("other", domain, kind == "domain"),
            (local, f"mail.{domain}", kind == "domain"),
            (local, f"a.b.{domain}", kind == "domain"),
            (local, f"not{domain}", False),
            (local, domain.replace(".example", "-extra.example"), False),
            (local, f"{domain}.other.example", False),
            (f"{local}+tag", domain, kind == "domain"),
        ]
        for user, host, expected in shapes:
            address = f"{user}@{host}"
            for sender in (address, f"Fixture Sender <{address.upper()}>"):
                yield sender, [rule], expected
            # A matching display name must never cause an unrelated actual address to match.
            yield f"{raw_value} <{user}@unrelated-fixture.example>", [rule], False


def test_codex_generated_sender_matching_obeys_address_and_domain_boundaries():
    cases = list(generated_cases())
    assert {expected for _, _, expected in cases} == {True, False}
    for sender, rules, expected in cases:
        assert sender_ignored(sender, rules) is expected, (sender, rules)
        assert not sender_ignored(sender, [])
        # Adding an unrelated rule cannot change the reference decision.
        unrelated = SenderIgnoreRule(rule_id="other", kind="domain", value="unused-fixture.example", created_at=NOW)
        assert sender_ignored(sender, [unrelated, *rules]) is expected


@pytest.mark.parametrize("mode,readable", product(("off", "plan", "on"), (True, False)))
def test_codex_generated_senders_are_persisted_before_rules_or_ai(codex_store, monkeypatch, mode, readable):
    classify = Mock(wraps=email_processing.classify_message)
    hard_filter = Mock(wraps=email_processing.filter_reason)
    monkeypatch.setattr(email_processing, "classify_message", classify)
    monkeypatch.setattr(email_processing, "filter_reason", hard_filter)
    escalator = Mock()
    escalator.escalate.return_value = RuleDecision(outcome="review_required", reason="unknown_stage")
    for index, (sender, rules, expected) in enumerate(generated_cases()):
        message_id = f"fixture-{index}"
        classify.reset_mock()
        hard_filter.reset_mock()
        escalator.reset_mock()
        result = email_processing.process_message(
            "fixture-owner-a", gmail(message_id, sender, readable), [], codex_store["emails"],
            mode=mode, ignored_senders=rules, escalator=escalator,
        )
        stored = event(codex_store, message_id)
        assert stored is not None
        if expected:
            assert (result.outcome, result.reason) == ("ignored", "filtered:sender_ignored"), sender
            assert stored["outcome"] == {"S": "ignored"}
            assert stored["reason"] == {"S": "filtered:sender_ignored"}
            assert "evidence" not in stored and "text" not in stored
            classify.assert_not_called()
            hard_filter.assert_not_called()
            escalator.escalate.assert_not_called()
        else:
            assert result.reason != "filtered:sender_ignored", sender
            assert stored.get("reason") != {"S": "filtered:sender_ignored"}, sender
            if readable:
                classify.assert_called_once()
            else:
                assert result.reason == "unparseable_message"
        # Fresh message IDs exercise the filter placement, rather than replay short-circuiting.
        assert stored["sender"] == {"S": sender}


def test_codex_ignored_sender_short_circuits_even_when_classification_would_call_ai(codex_store, monkeypatch):
    classify = Mock(return_value=RuleDecision(outcome="review_required", reason="ambiguous_application"))
    monkeypatch.setattr(email_processing, "classify_message", classify)
    escalator = Mock()
    escalator.escalate.return_value = RuleDecision(outcome="review_required", reason="ambiguous_application")
    rule = SenderIgnoreRule(rule_id="fixture", kind="domain", value="fixture-company.example", created_at=NOW)
    ignored = email_processing.process_message(
        "fixture-owner-a", gmail("ignored", "jobs@fixture-company.example"), [], codex_store["emails"],
        mode="off", ignored_senders=[rule], escalator=escalator,
    )
    assert ignored.reason == "filtered:sender_ignored"
    classify.assert_not_called()
    escalator.escalate.assert_not_called()
    allowed = email_processing.process_message(
        "fixture-owner-a", gmail("allowed", "jobs@notfixture-company.example"), [], codex_store["emails"],
        mode="off", ignored_senders=[rule], escalator=escalator,
    )
    assert allowed.outcome == "review_required"
    classify.assert_called_once()
    escalator.escalate.assert_called_once()
