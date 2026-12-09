from datetime import UTC, datetime, timedelta

import pytest
from fastapi.testclient import TestClient

from app.api.dependencies import get_application_repository, get_current_subject
from app.api.journey import get_now
from app.domain.applications import ApplicationPatch, ApplicationStatus, MergeRequest
from app.main import app as fastapi_app
from app.repositories.dynamodb import DynamoApplicationRepository
from app.services.journey import JourneyFilters, journey_for_owner

NOW = datetime(2026, 12, 1, tzinfo=UTC)
LATER = datetime(2026, 11, 20, tzinfo=UTC)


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


def set_status(repository, owner_id, application_id, version, status, at):
    return repository.update(
        owner_id=owner_id,
        application_id=application_id,
        patch=ApplicationPatch(expected_version=version, status=status),
        event_id=f"{application_id}-{status.value}",
        occurred_at=at,
    )


def flows(body) -> dict[tuple[str, str], list[str]]:
    return {(link["source"], link["target"]): link["application_ids"] for link in body["links"]}


def test_journey_requires_authentication(api_client, monkeypatch) -> None:
    monkeypatch.delenv("LOCAL_DEV_SUBJECT", raising=False)

    assert api_client.get("/journey").status_code == 401


def test_journey_is_owner_scoped(
    api_client, authenticate_as, repository, application_factory
) -> None:
    application_factory(repository, owner_id="user-a", application_id="a1")
    application_factory(
        repository, owner_id="user-b", application_id="b1",
        status=ApplicationStatus.INTERVIEWING,
    )

    authenticate_as("user-a")
    body_a = api_client.get("/journey").json()
    authenticate_as("user-c")
    body_c = api_client.get("/journey").json()

    assert body_a["total"] == 1
    assert flows(body_a) == {("applied", "applied.no_response"): ["a1"]}
    assert body_c["total"] == 0
    assert body_c["links"] == []


def test_journey_follows_status_history(
    api_client, authenticate_as, repository, application_factory
) -> None:
    application_factory(repository, owner_id="user-a", application_id="a1")
    set_status(repository, "user-a", "a1", 1, ApplicationStatus.OA_RECEIVED, LATER)
    set_status(
        repository, "user-a", "a1", 2, ApplicationStatus.REJECTED,
        LATER + timedelta(days=1),
    )
    authenticate_as("user-a")

    body = api_client.get("/journey").json()

    assert flows(body) == {
        ("applied", "oa_received"): ["a1"],
        ("oa_received", "oa_received.rejected"): ["a1"],
    }
    assert body["status_event_count"] == 3
    assert body["as_of"] == NOW.isoformat().replace("+00:00", "Z")
    assert body["no_response_days"] == 30


def test_deleted_rows_are_excluded(
    api_client, authenticate_as, repository, application_factory
) -> None:
    application_factory(repository, owner_id="user-a", application_id="kept")
    application_factory(repository, owner_id="user-a", application_id="gone")
    repository.delete(
        owner_id="user-a", application_id="gone", expected_version=1,
        event_id="gone-delete", occurred_at=LATER,
    )
    authenticate_as("user-a")

    body = api_client.get("/journey").json()

    assert body["total"] == 1
    assert all("gone" not in link["application_ids"] for link in body["links"])


def test_merged_duplicate_is_not_a_separate_application(
    api_client, authenticate_as, repository, application_factory
) -> None:
    application_factory(repository, owner_id="user-a", application_id="keep")
    application_factory(repository, owner_id="user-a", application_id="dup")
    set_status(repository, "user-a", "dup", 1, ApplicationStatus.INTERVIEWING, LATER)
    repository.merge(
        owner_id="user-a",
        keep_id="keep",
        payload=MergeRequest(
            duplicate_id="dup",
            expected_keep_version=1,
            expected_duplicate_version=2,
            resolutions={"status": "duplicate"},
        ),
        event_id="merge-1",
        occurred_at=LATER + timedelta(days=1),
    )
    authenticate_as("user-a")

    body = api_client.get("/journey").json()

    assert body["total"] == 1
    assert flows(body) == {
        ("applied", "interviewing"): ["keep"],
        ("interviewing", "interviewing.waiting"): ["keep"],
    }


def test_merge_keeping_retained_status_uses_current_status(
    api_client, authenticate_as, repository, application_factory
) -> None:
    application_factory(repository, owner_id="user-a", application_id="keep")
    application_factory(repository, owner_id="user-a", application_id="dup")
    set_status(repository, "user-a", "dup", 1, ApplicationStatus.INTERVIEWING, LATER)
    repository.merge(
        owner_id="user-a",
        keep_id="keep",
        payload=MergeRequest(
            duplicate_id="dup",
            expected_keep_version=1,
            expected_duplicate_version=2,
            resolutions={"status": "keep"},
        ),
        event_id="merge-1",
        occurred_at=LATER + timedelta(days=1),
    )
    authenticate_as("user-a")

    body = api_client.get("/journey").json()

    assert flows(body) == {("applied", "applied.waiting"): ["keep"]}


def history(body) -> dict[str, list[dict]]:
    return {item["application_id"]: item["changes"] for item in body["status_history"]}


def test_status_history_is_dated_and_in_order(
    api_client, authenticate_as, repository, application_factory
) -> None:
    application_factory(repository, owner_id="user-a", application_id="a1")
    set_status(repository, "user-a", "a1", 1, ApplicationStatus.OA_RECEIVED, LATER)
    set_status(
        repository, "user-a", "a1", 2, ApplicationStatus.REJECTED,
        LATER + timedelta(days=1),
    )
    authenticate_as("user-a")

    changes = history(api_client.get("/journey").json())["a1"]

    assert [(c["from"], c["to"], c["origin"]) for c in changes] == [
        (None, "applied", "user"),
        ("applied", "oa_received", "user"),
        ("oa_received", "rejected", "user"),
    ]
    assert changes[1]["at"] == "2026-11-20T00:00:00Z"
    assert [c["at"] for c in changes] == sorted(c["at"] for c in changes)


def test_status_history_is_owner_scoped(
    api_client, authenticate_as, repository, application_factory
) -> None:
    application_factory(repository, owner_id="user-a", application_id="a1")
    application_factory(
        repository, owner_id="user-b", application_id="b1",
        status=ApplicationStatus.INTERVIEWING,
    )

    authenticate_as("user-a")
    body_a = api_client.get("/journey").json()
    authenticate_as("user-c")
    body_c = api_client.get("/journey").json()

    assert set(history(body_a)) == {"a1"}
    assert body_c["status_history"] == []


def test_status_history_files_a_merged_duplicate_under_the_kept_row(
    api_client, authenticate_as, repository, application_factory
) -> None:
    application_factory(repository, owner_id="user-a", application_id="keep")
    application_factory(repository, owner_id="user-a", application_id="dup")
    set_status(repository, "user-a", "dup", 1, ApplicationStatus.INTERVIEWING, LATER)
    repository.merge(
        owner_id="user-a",
        keep_id="keep",
        payload=MergeRequest(
            duplicate_id="dup",
            expected_keep_version=1,
            expected_duplicate_version=2,
            resolutions={"status": "duplicate"},
        ),
        event_id="merge-1",
        occurred_at=LATER + timedelta(days=1),
    )
    authenticate_as("user-a")

    by_row = history(api_client.get("/journey").json())

    assert set(by_row) == {"keep"}
    # keep's and dup's creation, dup's own update, then the merge event that
    # carries dup's status onto the kept row.
    assert [(c["at"][:10], c["from"], c["to"]) for c in by_row["keep"]] == [
        ("2026-09-24", None, "applied"),
        ("2026-09-24", None, "applied"),
        ("2026-11-20", "applied", "interviewing"),
        ("2026-11-21", "applied", "interviewing"),
    ]


def test_filters_and_unknown_buckets(
    api_client, authenticate_as, repository, application_factory
) -> None:
    application_factory(
        repository, owner_id="user-a", application_id="match",
        season="summer", year=2027, role_type="internship",
        application_date="2026-10-05",
    )
    application_factory(
        repository, owner_id="user-a", application_id="no-cycle",
        role_type="internship", application_date="2026-10-05",
    )
    application_factory(
        repository, owner_id="user-a", application_id="other-role",
        season="summer", year=2027, role_type="co_op",
        application_date="2026-10-05",
    )
    application_factory(
        repository, owner_id="user-a", application_id="no-date",
        season="summer", year=2027, role_type="internship",
    )
    authenticate_as("user-a")

    body = api_client.get(
        "/journey",
        params={
            "cycle_season": "summer",
            "cycle_year": 2027,
            "role_type": "internship",
            "from": "2026-10-01",
            "to": "2026-10-31",
            "no_response_days": 365,
        },
    ).json()

    assert body["total"] == 3
    assert body["flow_total"] == 1
    assert flows(body) == {("applied", "applied.waiting"): ["match"]}
    assert {b["key"]: b["application_ids"] for b in body["excluded"]} == {
        "unknown_cycle": ["no-cycle"],
        "unknown_role_type": [],
        "unknown_date": ["no-date"],
        "unknown_status": [],
    }


@pytest.mark.parametrize(
    "params",
    [
        {"no_response_days": 0},
        {"no_response_days": 366},
        {"cycle_season": "autumn"},
        {"role_type": "contract"},
        {"from": "2026-11-01", "to": "2026-10-01"},
        {"from": "not-a-date"},
    ],
)
def test_invalid_filters_are_rejected(api_client, authenticate_as, params) -> None:
    authenticate_as("user-a")

    assert api_client.get("/journey", params=params).status_code == 422


class CountingClient:
    """Delegates to the moto client and counts every DynamoDB call."""

    def __init__(self, client) -> None:
        self._client = client
        self.calls = 0

    def __getattr__(self, name):
        attribute = getattr(self._client, name)
        if not callable(attribute):
            return attribute

        def counted(*args, **kwargs):
            self.calls += 1
            return attribute(*args, **kwargs)

        return counted


def counting_repository(repository):
    client = CountingClient(repository._client)
    return client, DynamoApplicationRepository(
        client=client, applications_table="Applications", events_table="Events"
    )


@pytest.mark.parametrize("rows", [3, 30])
def test_journey_loads_events_in_constant_calls(
    repository, application_factory, rows
) -> None:
    for index in range(rows):
        application_factory(repository, owner_id="user-a", application_id=f"a{index}")
        set_status(
            repository, "user-a", f"a{index}", 1, ApplicationStatus.OA_RECEIVED, LATER
        )
    client, counted = counting_repository(repository)

    journey = journey_for_owner("user-a", counted, JourneyFilters(), NOW)

    assert journey.flow_total == rows
    # One applications page plus one events page, whatever the row count; the
    # status history comes from those same events.
    assert client.calls == 2
    assert len(journey.status_history) == rows


def test_owner_events_are_owner_scoped_and_follow_merges(
    repository, application_factory
) -> None:
    for application_id in ("keep", "mid", "dup"):
        application_factory(repository, owner_id="user-a", application_id=application_id)
    application_factory(repository, owner_id="user-b", application_id="b1")
    set_status(repository, "user-b", "b1", 1, ApplicationStatus.OFFER, LATER)
    set_status(repository, "user-a", "dup", 1, ApplicationStatus.INTERVIEWING, LATER)
    # dup -> mid, then mid -> keep: a merge chain.
    repository.merge(
        owner_id="user-a", keep_id="mid",
        payload=MergeRequest(
            duplicate_id="dup", expected_keep_version=1,
            expected_duplicate_version=2, resolutions={"status": "duplicate"},
        ),
        event_id="merge-1", occurred_at=LATER + timedelta(days=1),
    )
    repository.merge(
        owner_id="user-a", keep_id="keep",
        payload=MergeRequest(
            duplicate_id="mid", expected_keep_version=1,
            expected_duplicate_version=2, resolutions={"status": "duplicate"},
        ),
        event_id="merge-2", occurred_at=LATER + timedelta(days=2),
    )

    grouped = repository.list_owner_events_by_application(owner_id="user-a")

    assert set(grouped) == {"keep"}
    assert grouped["keep"] == repository.list_events(
        owner_id="user-a", application_id="keep"
    )
    assert all(
        event.application_id != "b1" for events in grouped.values() for event in events
    )
    assert set(repository.list_owner_events_by_application(owner_id="user-b")) == {"b1"}
