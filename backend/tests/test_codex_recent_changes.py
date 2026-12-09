"""Independent latest-field oracle, boundary checks, and moto-backed isolation."""

import json
import random
from datetime import timedelta
from itertools import product

import pytest
from boto3.dynamodb.types import TypeSerializer
from fastapi.testclient import TestClient

from app.api.applications import get_now as applications_now
from app.api.dependencies import (
    get_application_repository,
    get_current_subject,
    get_sender_ignore_repository,
)
from app.api.journey import get_now as journey_now
from app.domain.applications import (
    ApplicationCreate,
    ApplicationEvent,
    ApplicationPatch,
    ApplicationStatus,
    EventOrigin,
    EventType,
    FieldChange,
)
from app.main import app
from app.repositories.dynamodb_email import DynamoEmailRepository
from app.repositories.dynamodb_sender_ignore import DynamoSenderIgnoreRules
from app.repositories.dynamodb_tables import create_tables
from app.services.ai_undo import AiUndoService
from app.services.recent_changes import _recent
from tests.test_codex_journey_formal import NOW, SEEDS, START, synthetic_row


@pytest.fixture
def api(repository):
    previous = app.dependency_overrides.copy()
    app.dependency_overrides[get_application_repository] = lambda: repository
    app.dependency_overrides[applications_now] = lambda: NOW
    app.dependency_overrides[journey_now] = lambda: NOW
    app.dependency_overrides[get_current_subject] = lambda: "synthetic-owner-a"
    try:
        with TestClient(app) as client:
            yield client
    finally:
        app.dependency_overrides.clear()
        app.dependency_overrides.update(previous)


def create_row(repository, identifier, *, owner="synthetic-owner-a", **fields):
    values = {"company": f"Synthetic {identifier}", "role": "Synthetic role",
              "status": ApplicationStatus.INTERVIEWING}
    values.update(fields)
    return repository.create(
        owner_id=owner, payload=ApplicationCreate(**values), application_id=identifier,
        event_id=f"created-{identifier}", occurred_at=START,
    )


def automation(repository, identifier, message_id, at, *, owner="synthetic-owner-a",
               origin="ai", **changes):
    """Persist the same audit/index shape used by the mail pipeline, without mail."""
    item = {
        "owner_id": owner, "application_id": identifier, "event_id": f"gmail#{message_id}",
        "source_message_id": message_id, "thread_id": f"synthetic-thread-{message_id}",
        "sender": "robot@synthetic.example", "subject": "Synthetic status update",
        "received_at": at.isoformat(), "occurred_at": at.isoformat(),
        "owner_application_id": f"{owner}#{identifier}",
        "occurred_at_event_id": f"{at.isoformat()}#gmail#{message_id}",
        "event_type": "updated", "origin": origin, "outcome": "applied", "reason": "ai_update",
        "changes": {field: {"before": before, "after": after}
                    for field, (before, after) in changes.items()},
    }
    serializer = TypeSerializer()
    repository._client.put_item(
        TableName="Events", Item={key: serializer.serialize(value) for key, value in item.items()},
    )


def response(client, endpoint, **params):
    result = client.get(endpoint, params=params)
    assert result.status_code == 200, result.text
    return result.json()


def test_exhaustive_latest_wins_per_application_and_field():
    # 1 + 12 + 144 + 1728 histories, each against four current-value assignments.
    operations = tuple(product(("status", "role"), EventOrigin, (0, 1)))
    values = {"status": ("applied", "offer"), "role": ("Synthetic role zero", "Synthetic role one")}
    count = 0
    for length in range(4):
        for history in product(operations, repeat=length):
            events, latest = [], {}
            for index, (field, origin, value_index) in enumerate(history):
                event = ApplicationEvent(
                    event_id=f"synthetic-event-{index}", application_id="synthetic-one",
                    event_type=EventType.UPDATED, origin=origin,
                    occurred_at=NOW - timedelta(hours=4 - index),
                    source_message_id=f"synthetic-message-{index}",
                    changes={field: FieldChange(before=None, after=values[field][value_index])},
                )
                events.append(event)
                latest[field] = event
            for status_index, role_index in product(range(2), repeat=2):
                current = {"status": values["status"][status_index], "role": values["role"][role_index]}
                row, _ = synthetic_row("synthetic-one", (), ApplicationStatus(current["status"]),
                                       role=current["role"])
                actual = {change.field: (change.origin, change.after, change.source_message_id,
                                         change.changed_at, change.application_id)
                          for change in _recent(row, events, NOW - timedelta(days=1))}
                expected = {
                    field: (event.origin, current[field], event.source_message_id,
                            event.occurred_at, row.application_id)
                    for field, event in latest.items()
                    if event.origin != EventOrigin.USER and event.changes[field].after == current[field]
                }
                assert actual == expected, (history, current)
                count += 1
    assert count == 7540


@pytest.mark.parametrize("days", range(1, 31))
def test_window_includes_exactly_n_days_but_excludes_one_second_older(api, repository, days):
    for identifier, age in [("synthetic-edge", timedelta(days=days)),
                            ("synthetic-old", timedelta(days=days, seconds=1))]:
        create_row(repository, identifier)
        automation(repository, identifier, identifier, NOW - age,
                   status=("applied", "interviewing"))
    changes = response(api, "/applications/recent-changes", days=days)
    assert [(change["application_id"], change["field"]) for change in changes] == [
        ("synthetic-edge", "status")
    ]


@pytest.mark.parametrize("days", [-100, -1, 0, 31, 32, 100, "1.5", "invalid"])
def test_days_outside_supported_range_are_422(api, days):
    assert api.get("/applications/recent-changes", params={"days": days}).status_code == 422


def test_latest_is_independent_per_application_and_field_through_endpoint(api, repository):
    for identifier in ("synthetic-first", "synthetic-second"):
        create_row(repository, identifier)
        # Insert newest before oldest: Dynamo event-id order also opposes time order.
        automation(repository, identifier, f"a-new-{identifier}", NOW - timedelta(days=1),
                   status=("offer", "interviewing"))
        automation(repository, identifier, f"z-old-{identifier}", NOW - timedelta(days=2),
                   origin="rules", status=("applied", "offer"), role=(None, "Synthetic role"))
    changes = response(api, "/applications/recent-changes")
    assert len(changes) == 4
    for change in changes:
        prefix = "a-new-" if change["field"] == "status" else "z-old-"
        assert change["source_message_id"] == prefix + change["application_id"]
    repository.update(
        owner_id="synthetic-owner-a", application_id="synthetic-first",
        patch=ApplicationPatch(expected_version=1, status="offer"),
        event_id="synthetic-user-edit-away", occurred_at=NOW - timedelta(seconds=1),
    )
    repository.update(
        owner_id="synthetic-owner-a", application_id="synthetic-first",
        patch=ApplicationPatch(expected_version=2, status="interviewing"),
        event_id="synthetic-user-edit", occurred_at=NOW,
    )
    remaining = response(api, "/applications/recent-changes")
    assert {(change["application_id"], change["field"]) for change in remaining} == {
        ("synthetic-first", "role"), ("synthetic-second", "role"), ("synthetic-second", "status"),
    }


def test_real_ai_undo_removes_only_the_undone_field(api, repository):
    create_row(repository, "synthetic-undo", season="summer")
    automation(repository, "synthetic-undo", "synthetic-cycle", NOW - timedelta(days=2),
               season=(None, "summer"))
    automation(repository, "synthetic-undo", "synthetic-status", NOW - timedelta(days=1),
               status=("applied", "interviewing"))
    assert {change["field"] for change in response(api, "/applications/recent-changes")} == {
        "season", "status",
    }
    emails = DynamoEmailRepository(client=repository._client, applications_table="Applications",
                                  events_table="Events")
    AiUndoService(emails=emails, applications=repository, clock=lambda: NOW).undo(
        "synthetic-owner-a", "synthetic-status"
    )
    remaining = response(api, "/applications/recent-changes")
    assert [(change["field"], change["source_message_id"]) for change in remaining] == [
        ("season", "synthetic-cycle")
    ]
    assert repository.get(owner_id="synthetic-owner-a", application_id="synthetic-undo").status == "applied"


@pytest.mark.parametrize("seed", SEEDS)
def test_journey_and_recent_changes_are_unchanged_by_another_owners_random_data(api, repository, seed):
    rng = random.Random(seed)
    identifiers = {}

    def populate(owner):
        identifiers[owner] = []
        for index in range(rng.randint(1, 30)):
            identifier = f"{owner}-{seed}-{index}"
            identifiers[owner].append(identifier)
            status = rng.choice(tuple(ApplicationStatus))
            company = f"Synthetic {identifier}"
            create_row(repository, identifier, owner=owner, status=status, company=company,
                       season=rng.choice((None, "summer", "winter")),
                       year=rng.choice((None, 2027, 2028)))
            automation(repository, identifier, f"message-{identifier}",
                       NOW - timedelta(hours=rng.randint(1, 48)), owner=owner,
                       origin=rng.choice(("rules", "ai")),
                       status=(None, status.value), company=(None, company))
            if index % 4 == 0:
                repository.update(
                    owner_id=owner, application_id=identifier,
                    patch=ApplicationPatch(expected_version=1, status=None),
                    event_id=f"null-{identifier}", occurred_at=NOW,
                )

    endpoints = ("/journey", "/applications/recent-changes")
    populate("synthetic-owner-a")
    before = {endpoint: response(api, endpoint) for endpoint in endpoints}
    populate("synthetic-owner-b")
    assert {endpoint: response(api, endpoint) for endpoint in endpoints} == before
    for endpoint, body in before.items():
        encoded = json.dumps(body)
        assert all(identifier not in encoded for identifier in identifiers["synthetic-owner-b"])
        assert "synthetic-owner-b" not in encoded
        if endpoint == "/journey":
            actual_ids = {identifier for collection in (body["links"], body["excluded"])
                          for entry in collection for identifier in entry["application_ids"]}
        else:
            actual_ids = {change["application_id"] for change in body}
        assert actual_ids == set(identifiers["synthetic-owner-a"])
    app.dependency_overrides[get_current_subject] = lambda: "synthetic-owner-b"
    for endpoint in endpoints:
        body = response(api, endpoint)
        assert body  # A vacuous empty response would not establish isolation.
        assert "synthetic-owner-a" not in json.dumps(body)
    app.dependency_overrides[get_current_subject] = lambda: "synthetic-owner-empty"
    assert response(api, "/journey")["total"] == 0
    assert response(api, "/applications/recent-changes") == []


def test_sender_ignore_rules_are_unchanged_by_other_owner_and_cross_owner_delete(api, repository):
    create_tables(repository._client, applications_table="IgnoreApplications",
                  events_table="IgnoreEvents", users_table="Users")
    rules = DynamoSenderIgnoreRules(client=repository._client, users_table="Users")
    app.dependency_overrides[get_sender_ignore_repository] = lambda: rules
    added = api.post("/sender-ignore-rules", json={
        "kind": "address", "value": "jobs@synthetic-a.example", "expected_version": 0,
    })
    assert added.status_code == 201
    before = response(api, "/sender-ignore-rules")
    app.dependency_overrides[get_current_subject] = lambda: "synthetic-owner-b"
    assert response(api, "/sender-ignore-rules") == {"version": 0, "items": []}
    added_b = api.post("/sender-ignore-rules", json={
        "kind": "domain", "value": "synthetic-b.example", "expected_version": 0,
    })
    assert added_b.status_code == 201
    rule_id = before["items"][0]["rule_id"]
    assert api.delete(f"/sender-ignore-rules/{rule_id}", params={"expected_version": 1}).status_code == 200
    app.dependency_overrides[get_current_subject] = lambda: "synthetic-owner-a"
    assert response(api, "/sender-ignore-rules") == before


def test_colliding_application_ids_do_not_join_different_owners_histories(api, repository):
    identifier = "synthetic-shared-id"
    create_row(repository, identifier, status="offer", company="Synthetic private A")
    automation(repository, identifier, "synthetic-message-a", NOW - timedelta(hours=1),
               status=("applied", "offer"), company=(None, "Synthetic private A"))
    baseline = {endpoint: response(api, endpoint)
                for endpoint in ("/journey", "/applications/recent-changes")}
    create_row(repository, identifier, owner="synthetic-owner-b", status="interviewing",
               company="Synthetic private B")
    automation(repository, identifier, "synthetic-message-b", NOW, owner="synthetic-owner-b",
               status=("applied", "interviewing"), company=(None, "Synthetic private B"))
    for endpoint, before in baseline.items():
        assert response(api, endpoint) == before
    app.dependency_overrides[get_current_subject] = lambda: "synthetic-owner-b"
    changes = response(api, "/applications/recent-changes")
    assert {change["source_message_id"] for change in changes} == {"synthetic-message-b"}
    assert "Synthetic private A" not in json.dumps(changes)
