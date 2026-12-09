from datetime import UTC, datetime, timedelta

import pytest
from boto3.dynamodb.types import TypeSerializer
from fastapi.testclient import TestClient

from app.api.applications import get_now
from app.api.dependencies import get_application_repository, get_current_subject
from app.domain.applications import ApplicationPatch, ApplicationStatus, MergeRequest
from app.main import app as fastapi_app
from app.services.recent_changes import recent_changes_for_owner
from tests.test_journey_api import counting_repository

NOW = datetime(2026, 12, 1, 12, tzinfo=UTC)
_SERIALIZER = TypeSerializer()


@pytest.fixture
def api_client(repository):
    fastapi_app.dependency_overrides[get_application_repository] = lambda: repository
    fastapi_app.dependency_overrides[get_now] = lambda: NOW
    with TestClient(fastapi_app) as client:
        yield client
    fastapi_app.dependency_overrides.clear()


@pytest.fixture
def authenticate_as():
    def set_subject(subject: str) -> None:
        fastapi_app.dependency_overrides[get_current_subject] = lambda: subject

    return set_subject


def automation_event(repository, owner_id, application_id, message_id, at, *,
                     origin="rules", **changes):
    """An applied processed-mail event, shaped as the email pipeline writes it.
    The row's current values are set by the test (the factory), not here."""
    item = {
        "owner_id": owner_id,
        "event_id": f"gmail#{message_id}",
        "source_message_id": message_id,
        "thread_id": f"thread-{message_id}",
        "received_at": at.isoformat(),
        "outcome": "applied",
        "reason": "status_update",
        "application_id": application_id,
        "owner_application_id": f"{owner_id}#{application_id}",
        "occurred_at_event_id": f"{at.isoformat()}#gmail#{message_id}",
        "event_type": "updated",
        "origin": origin,
        "occurred_at": at.isoformat(),
        "changes": {
            field: {"before": before, "after": after}
            for field, (before, after) in changes.items()
        },
    }
    repository._client.put_item(
        TableName="Events",
        Item={key: _SERIALIZER.serialize(value) for key, value in item.items()},
    )


def interviewing_row(repository, application_factory, owner_id, application_id, **extra):
    return application_factory(
        repository, owner_id=owner_id, application_id=application_id,
        status=ApplicationStatus.INTERVIEWING, **extra,
    )


def test_recent_changes_requires_authentication(api_client, monkeypatch) -> None:
    monkeypatch.delenv("LOCAL_DEV_SUBJECT", raising=False)

    assert api_client.get("/applications/recent-changes").status_code == 401


def test_lists_rules_and_ai_changes_still_holding(
    api_client, authenticate_as, repository, application_factory
) -> None:
    interviewing_row(repository, application_factory, "user-a", "a1", season="summer")
    automation_event(
        repository, "user-a", "a1", "m-rules", NOW - timedelta(days=2),
        status=("applied", "interviewing"),
    )
    automation_event(
        repository, "user-a", "a1", "m-ai", NOW - timedelta(days=1), origin="ai",
        season=(None, "summer"),
    )
    authenticate_as("user-a")

    response = api_client.get("/applications/recent-changes")

    assert response.status_code == 200
    assert response.json() == [
        {
            "application_id": "a1", "field": "season", "origin": "ai",
            "changed_at": "2026-11-30T12:00:00Z", "after": "summer",
            "source_message_id": "m-ai",
        },
        {
            "application_id": "a1", "field": "status", "origin": "rules",
            "changed_at": "2026-11-29T12:00:00Z", "after": "interviewing",
            "source_message_id": "m-rules",
        },
    ]


def test_recent_changes_are_owner_scoped(
    api_client, authenticate_as, repository, application_factory
) -> None:
    interviewing_row(repository, application_factory, "user-a", "a1")
    interviewing_row(repository, application_factory, "user-b", "b1")
    automation_event(
        repository, "user-b", "b1", "m-b", NOW - timedelta(days=1),
        status=("applied", "interviewing"),
    )
    authenticate_as("user-a")
    assert api_client.get("/applications/recent-changes").json() == []

    authenticate_as("user-b")
    assert [c["application_id"] for c in api_client.get(
        "/applications/recent-changes"
    ).json()] == ["b1"]


def test_window_defaults_to_seven_days_and_is_bounded(
    api_client, authenticate_as, repository, application_factory
) -> None:
    interviewing_row(repository, application_factory, "user-a", "edge")
    interviewing_row(repository, application_factory, "user-a", "old")
    automation_event(
        repository, "user-a", "edge", "m-edge", NOW - timedelta(days=7),
        status=("applied", "interviewing"),
    )
    automation_event(
        repository, "user-a", "old", "m-old", NOW - timedelta(days=7, seconds=1),
        status=("applied", "interviewing"),
    )
    authenticate_as("user-a")

    def ids(**params):
        return [c["application_id"] for c in api_client.get(
            "/applications/recent-changes", params=params
        ).json()]

    assert ids() == ["edge"]
    assert ids(days=1) == []
    assert ids(days=30) == ["edge", "old"]
    for days in (0, 31, "x"):
        assert api_client.get(
            "/applications/recent-changes", params={"days": days}
        ).status_code == 422


def test_a_later_hand_edit_wins_and_a_later_automation_change_wins_back(
    api_client, authenticate_as, repository, application_factory
) -> None:
    interviewing_row(repository, application_factory, "user-a", "edited")
    automation_event(
        repository, "user-a", "edited", "m1", NOW - timedelta(days=3),
        status=("applied", "interviewing"),
    )
    # The owner set it back to the same value by hand: theirs now, not automation's.
    repository.update(
        owner_id="user-a", application_id="edited",
        patch=ApplicationPatch(expected_version=1, status=ApplicationStatus.OFFER),
        event_id="edit-1", occurred_at=NOW - timedelta(days=2),
    )
    repository.update(
        owner_id="user-a", application_id="edited",
        patch=ApplicationPatch(expected_version=2, status=ApplicationStatus.INTERVIEWING),
        event_id="edit-2", occurred_at=NOW - timedelta(days=2, seconds=-1),
    )
    interviewing_row(repository, application_factory, "user-a", "again")
    repository.update(
        owner_id="user-a", application_id="again",
        patch=ApplicationPatch(expected_version=1, status=ApplicationStatus.OFFER),
        event_id="edit-3", occurred_at=NOW - timedelta(days=3),
    )
    repository.update(
        owner_id="user-a", application_id="again",
        patch=ApplicationPatch(expected_version=2, status=ApplicationStatus.INTERVIEWING),
        event_id="edit-4", occurred_at=NOW - timedelta(days=3, seconds=-1),
    )
    automation_event(
        repository, "user-a", "again", "m2", NOW - timedelta(days=1),
        status=("offer", "interviewing"),
    )
    automation_event(
        repository, "user-a", "again", "m0", NOW - timedelta(days=4),
        status=("applied", "offer"),
    )
    authenticate_as("user-a")

    body = api_client.get("/applications/recent-changes").json()

    assert [(c["application_id"], c["source_message_id"]) for c in body] == [
        ("again", "m2")
    ]


def test_value_changed_since_without_a_later_event_is_not_listed(
    api_client, authenticate_as, repository, application_factory
) -> None:
    # The row holds interviewing, but the latest automation change says offer.
    interviewing_row(repository, application_factory, "user-a", "a1")
    automation_event(
        repository, "user-a", "a1", "m1", NOW - timedelta(days=1),
        status=("interviewing", "offer"),
    )
    authenticate_as("user-a")

    assert api_client.get("/applications/recent-changes").json() == []


def test_deleted_rows_are_excluded(
    api_client, authenticate_as, repository, application_factory
) -> None:
    interviewing_row(repository, application_factory, "user-a", "gone")
    automation_event(
        repository, "user-a", "gone", "m1", NOW - timedelta(days=2),
        status=("applied", "interviewing"),
    )
    repository.delete(
        owner_id="user-a", application_id="gone", expected_version=1,
        event_id="gone-delete", occurred_at=NOW - timedelta(days=1),
    )
    authenticate_as("user-a")

    assert api_client.get("/applications/recent-changes").json() == []


def test_merged_duplicate_changes_belong_to_the_kept_row(
    api_client, authenticate_as, repository, application_factory
) -> None:
    application_factory(repository, owner_id="user-a", application_id="keep")
    interviewing_row(repository, application_factory, "user-a", "dup", year=2027)
    automation_event(
        repository, "user-a", "dup", "m-year", NOW - timedelta(days=3),
        year=(None, 2027),
    )
    automation_event(
        repository, "user-a", "dup", "m-status", NOW - timedelta(days=3),
        status=("applied", "interviewing"),
    )
    # Status conflicts and the owner picks the duplicate's: their decision, so no
    # tint. The year only the duplicate had comes along, still automation's.
    repository.merge(
        owner_id="user-a", keep_id="keep",
        payload=MergeRequest(
            duplicate_id="dup", expected_keep_version=1,
            expected_duplicate_version=1, resolutions={"status": "duplicate"},
        ),
        event_id="merge-1", occurred_at=NOW - timedelta(days=2),
    )
    authenticate_as("user-a")

    body = api_client.get("/applications/recent-changes").json()

    assert [(c["application_id"], c["field"], c["after"]) for c in body] == [
        ("keep", "year", 2027)
    ]


@pytest.mark.parametrize("rows", [3, 30])
def test_loads_in_constant_calls(repository, application_factory, rows) -> None:
    for index in range(rows):
        interviewing_row(repository, application_factory, "user-a", f"a{index}")
        automation_event(
            repository, "user-a", f"a{index}", f"m{index}", NOW - timedelta(days=1),
            status=("applied", "interviewing"),
        )
    client, counted = counting_repository(repository)

    changes = recent_changes_for_owner("user-a", counted, NOW, days=7)

    assert len(changes) == rows
    # One applications page plus one events page, whatever the row count.
    assert client.calls == 2
