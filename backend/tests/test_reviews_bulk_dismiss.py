from datetime import UTC, datetime, timedelta

import pytest
from fastapi.testclient import TestClient

from app.api.dependencies import get_current_subject, get_review_repository
from app.domain.applications import ApplicationStatus
from app.main import app
from app.repositories.dynamodb_email import DynamoEmailRepository
from app.repositories.dynamodb_reviews import DynamoReviewRepository
from app.services.email_rules import RuleDecision
from app.services.gmail_message import ParsedGmailMessage

NOW = datetime(2026, 12, 6, tzinfo=UTC)


@pytest.fixture
def dismiss_api(repository):
    client = repository._client
    reviews = DynamoReviewRepository(
        client=client, applications_table="Applications", events_table="Events",
    )
    emails = DynamoEmailRepository(
        client=client, applications_table="Applications", events_table="Events",
    )
    for owner, message_id in (
        ("user-a", "u1"), ("user-a", "u2"), ("user-a", "u3"), ("user-b", "b1"),
    ):
        emails.record_unparseable(
            owner_id=owner, message_id=message_id, received_at=NOW - timedelta(hours=1),
            subject="Weekly roundup", sender="news@digest.example",
        )
    emails.record(
        owner_id="user-a",
        message=ParsedGmailMessage(
            message_id="decision-1", thread_id="thread-1",
            received_at=NOW - timedelta(days=1), subject="Synthetic",
            sender="jobs@acme.example", text="synthetic fixture",
        ),
        decision=RuleDecision(
            outcome="review_required", reason="ambiguous_application",
            status=ApplicationStatus.INTERVIEWING, evidence="interview invitation",
        ),
    )
    app.dependency_overrides[get_review_repository] = lambda: reviews
    app.dependency_overrides[get_current_subject] = lambda: "user-a"
    with TestClient(app) as api:
        yield api, client
    app.dependency_overrides.clear()


def _dismiss(api, *pairs):
    return api.post("/reviews/dismiss", json={"items": [
        {"message_id": message_id, "expected_review_version": version}
        for message_id, version in pairs
    ]})


def _pending(api):
    return {item["message_id"] for item in api.get("/reviews").json()["items"]}


def _results(response):
    assert response.status_code == 200
    return [(r["message_id"], r["result"]) for r in response.json()["results"]]


def test_bulk_dismiss_resolves_unparseable_reviews(dismiss_api):
    api, client = dismiss_api

    response = _dismiss(api, ("u1", 0), ("u2", 0))

    assert _results(response) == [("u1", "dismissed"), ("u2", "dismissed")]
    assert _pending(api) == {"u3", "decision-1"}
    item = client.get_item(
        TableName="Events",
        Key={"owner_id": {"S": "user-a"}, "event_id": {"S": "gmail#u1"}},
    )["Item"]
    assert item["resolution"] == {"S": "reject"}
    assert item["resolved_at"]["S"].startswith("20")


def test_bulk_dismiss_is_idempotent(dismiss_api):
    api, _ = dismiss_api
    _dismiss(api, ("u1", 0))

    again = _dismiss(api, ("u1", 0), ("u1", 0))

    assert _results(again) == [("u1", "dismissed"), ("u1", "dismissed")]
    assert _pending(api) == {"u2", "u3", "decision-1"}


def test_partial_success_reports_each_item(dismiss_api):
    api, _ = dismiss_api

    response = _dismiss(
        api, ("u1", 0), ("missing", 0), ("u2", 3), ("decision-1", 0), ("b1", 0),
    )

    assert _results(response) == [
        ("u1", "dismissed"),
        ("missing", "not_found"),
        ("u2", "version_conflict"),
        ("decision-1", "not_found"),
        ("b1", "not_found"),
    ]
    assert _pending(api) == {"u2", "u3", "decision-1"}


def test_owner_cannot_dismiss_another_owners_reviews(dismiss_api):
    api, _ = dismiss_api
    app.dependency_overrides[get_current_subject] = lambda: "user-b"

    response = _dismiss(api, ("u1", 0), ("u2", 0))

    assert _results(response) == [("u1", "not_found"), ("u2", "not_found")]
    assert _pending(api) == {"b1"}
    app.dependency_overrides[get_current_subject] = lambda: "user-a"
    assert _pending(api) == {"u1", "u2", "u3", "decision-1"}


def test_stale_review_version_is_a_conflict(dismiss_api):
    api, client = dismiss_api
    # Another writer bumped the review (as a local AI suggestion would).
    client.update_item(
        TableName="Events",
        Key={"owner_id": {"S": "user-a"}, "event_id": {"S": "gmail#u1"}},
        UpdateExpression="SET review_version = :v",
        ExpressionAttributeValues={":v": {"N": "1"}},
    )

    stale = _dismiss(api, ("u1", 0))
    current = _dismiss(api, ("u1", 1))

    assert _results(stale) == [("u1", "version_conflict")]
    assert _results(current) == [("u1", "dismissed")]


def test_review_resolved_another_way_is_a_conflict(dismiss_api):
    api, client = dismiss_api
    client.update_item(
        TableName="Events",
        Key={"owner_id": {"S": "user-a"}, "event_id": {"S": "gmail#u1"}},
        UpdateExpression="SET resolution = :r",
        ExpressionAttributeValues={":r": {"S": "create"}},
    )

    assert _results(_dismiss(api, ("u1", 0))) == [("u1", "version_conflict")]


def test_write_race_reports_conflict(dismiss_api, monkeypatch):
    api, client = dismiss_api
    reviews = app.dependency_overrides[get_review_repository]()
    original = reviews._get_review

    def bump_after_read(owner_id, message_id):
        review = original(owner_id, message_id)
        client.update_item(
            TableName="Events",
            Key={"owner_id": {"S": owner_id}, "event_id": {"S": f"gmail#{message_id}"}},
            UpdateExpression="SET review_version = :v",
            ExpressionAttributeValues={":v": {"N": "1"}},
        )
        return review

    monkeypatch.setattr(reviews, "_get_review", bump_after_read)

    assert _results(_dismiss(api, ("u1", 0))) == [("u1", "version_conflict")]


@pytest.mark.parametrize("body", [
    {"items": []},
    {"items": [{"message_id": "u1"}]},
    {"items": [{"message_id": "u1", "expected_review_version": -1}]},
    {"items": [{"message_id": "", "expected_review_version": 0}]},
    {"items": [{"message_id": "u1", "expected_review_version": 0, "owner_id": "user-b"}]},
    {"items": [{"message_id": f"m{n}", "expected_review_version": 0} for n in range(101)]},
    {"items": [], "owner_id": "user-b"},
])
def test_invalid_requests_are_rejected(dismiss_api, body):
    api, _ = dismiss_api

    assert api.post("/reviews/dismiss", json=body).status_code == 422
    assert _pending(api) == {"u1", "u2", "u3", "decision-1"}
