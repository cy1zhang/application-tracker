"""Manual offer outcomes (offer_accepted / offer_declined) and the nullable interview_round."""

from datetime import UTC, datetime, timedelta

import pytest
from fastapi.testclient import TestClient
from pydantic import ValidationError

from app.api.dependencies import get_application_repository, get_current_subject
from app.domain.ai import EXTRACTION_JSON_SCHEMA, ExtractionOutput
from app.domain.applications import (
    AUTOMATION_STATUSES,
    INTERVIEW_ROUND_STATUSES,
    MANUAL_ONLY_STATUSES,
    Application,
    ApplicationCreate,
    ApplicationPatch,
    ApplicationStatus,
    MergeRequest,
)
from app.main import app as fastapi_app
from app.repositories.applications import (
    ApplicationNotFound,
    InvalidInterviewRound,
    InvalidMerge,
    VersionConflict,
)
from app.services.email_rules import would_regress

NOW = datetime(2026, 11, 2, 12, 0, tzinfo=UTC)
ACCEPTED = ApplicationStatus.OFFER_ACCEPTED
DECLINED = ApplicationStatus.OFFER_DECLINED
EARLY = (ApplicationStatus.APPLIED, ApplicationStatus.OA_RECEIVED)
LATER = (
    ApplicationStatus.INTERVIEWING, ApplicationStatus.OFFER, ACCEPTED, DECLINED,
    ApplicationStatus.REJECTED, ApplicationStatus.WITHDRAWN,
)


def _create(repository, application_id="app-1", owner="user-a", **values):
    payload = {"company": "Northwind Robotics", "role": "Robotics Intern", "status": "applied"}
    payload.update(values)
    return repository.create(
        owner_id=owner,
        payload=ApplicationCreate(**payload),
        application_id=application_id,
        event_id=f"create-{application_id}",
        occurred_at=NOW,
    )


def _patch(repository, application_id="app-1", owner="user-a", event="patch-1", **values):
    return repository.update(
        owner_id=owner,
        application_id=application_id,
        patch=ApplicationPatch(**values),
        event_id=event,
        occurred_at=NOW + timedelta(minutes=1),
    )


# ------------------------------------------------------------------ domain


def test_offer_outcomes_are_statuses_only_the_owner_sets() -> None:
    assert ACCEPTED.value == "offer_accepted"
    assert DECLINED.value == "offer_declined"
    assert MANUAL_ONLY_STATUSES == {ACCEPTED, DECLINED}
    assert set(AUTOMATION_STATUSES) == set(ApplicationStatus) - MANUAL_ONLY_STATUSES
    assert set(INTERVIEW_ROUND_STATUSES) == set(LATER)


def test_create_accepts_offer_outcomes_and_never_defaults_the_round() -> None:
    created = ApplicationCreate(company="Acme", role="Engineer", status=ACCEPTED)

    assert created.status is ACCEPTED
    assert created.interview_round is None
    assert "interview_round" not in ApplicationPatch(expected_version=1, status=DECLINED).updates()


@pytest.mark.parametrize("status", LATER)
def test_a_round_can_be_recorded_from_interviewing_on(status) -> None:
    created = ApplicationCreate(company="Acme", role="Engineer", status=status, interview_round=2)

    assert created.interview_round == 2


@pytest.mark.parametrize("status", EARLY)
def test_a_round_is_rejected_before_interviewing(status) -> None:
    with pytest.raises(ValidationError):
        ApplicationCreate(company="Acme", role="Engineer", status=status, interview_round=1)
    with pytest.raises(ValidationError):
        ApplicationPatch(expected_version=1, status=status, interview_round=1)


@pytest.mark.parametrize("value", [0, -1, 100, "2", 2.5, True])
def test_a_round_must_be_a_whole_number_from_1_to_99(value) -> None:
    with pytest.raises(ValidationError):
        ApplicationCreate(
            company="Acme", role="Engineer", status="interviewing", interview_round=value
        )
    with pytest.raises(ValidationError):
        ApplicationPatch(expected_version=1, interview_round=value)


def test_patch_can_clear_the_round_and_a_null_status_rejects_a_round() -> None:
    assert ApplicationPatch(expected_version=1, interview_round=None).updates() == {
        "interview_round": None
    }
    with pytest.raises(ValidationError):
        ApplicationPatch(expected_version=1, status=None, interview_round=2)


def test_rows_stored_before_rounds_existed_read_as_unknown() -> None:
    application = Application.model_validate({
        "application_id": "legacy", "company": "Acme", "role": "Engineer",
        "role_type": "unknown", "season": None, "year": None, "status": "interviewing",
        "application_date": None, "created_at": NOW, "updated_at": NOW, "version": 1,
    })

    assert application.interview_round is None


# ------------------------------------------------------------------ automation stays closed


def test_the_ai_schema_and_output_model_never_allow_offer_outcomes() -> None:
    allowed = EXTRACTION_JSON_SCHEMA["properties"]["status"]["enum"]

    assert "offer_accepted" not in allowed and "offer_declined" not in allowed
    assert "offer" in allowed
    for status in ("offer_accepted", "offer_declined"):
        with pytest.raises(ValidationError):
            ExtractionOutput.model_validate({
                "company": None, "role": None, "employment_type": None, "season": None,
                "year": None, "status": status, "requisition_id": None,
                "kind": "application_update",
                "evidence": {
                    "company": None, "role": None, "employment_type": None, "season": None,
                    "year": None, "status": "We are delighted you accepted", "requisition_id": None,
                },
            })


@pytest.mark.parametrize("current", [ACCEPTED, DECLINED])
@pytest.mark.parametrize("proposed", list(AUTOMATION_STATUSES))
def test_automation_never_moves_a_row_off_a_manual_offer_outcome(current, proposed) -> None:
    assert would_regress(current, proposed)


# ------------------------------------------------------------------ repository


def test_create_round_trips_outcome_and_round_with_an_audit_event(repository) -> None:
    created = _create(repository, status="offer_declined", interview_round=3)

    stored = repository.get(owner_id="user-a", application_id="app-1")
    [event] = repository.list_events(owner_id="user-a", application_id="app-1")
    assert created.status is DECLINED and created.interview_round == 3
    assert stored.status is DECLINED and stored.interview_round == 3
    assert event.changes["interview_round"].after == 3
    assert event.changes["status"].after == "offer_declined"


def test_create_without_a_round_stores_unknown(repository) -> None:
    _create(repository, status="interviewing")

    assert repository.get(owner_id="user-a", application_id="app-1").interview_round is None


def test_patch_records_round_before_and_after(repository) -> None:
    _create(repository, status="interviewing")

    updated = _patch(repository, expected_version=1, interview_round=2)
    cleared = _patch(repository, expected_version=2, interview_round=None, event="patch-2")

    events = repository.list_events(owner_id="user-a", application_id="app-1")
    assert updated.interview_round == 2 and updated.version == 2
    assert cleared.interview_round is None and cleared.version == 3
    assert [
        (e.changes["interview_round"].before, e.changes["interview_round"].after)
        for e in events[1:]
    ] == [(None, 2), (2, None)]


def test_patch_validates_the_round_against_the_resulting_status(repository) -> None:
    _create(repository)

    with pytest.raises(InvalidInterviewRound):
        _patch(repository, expected_version=1, interview_round=2)
    assert repository.get(owner_id="user-a", application_id="app-1").version == 1
    assert len(repository.list_events(owner_id="user-a", application_id="app-1")) == 1

    moved = _patch(repository, expected_version=1, status="interviewing", interview_round=2)
    assert (moved.status, moved.interview_round) == (ApplicationStatus.INTERVIEWING, 2)


def test_a_status_change_never_clears_the_round(repository) -> None:
    _create(repository, status="interviewing", interview_round=2)

    accepted = _patch(repository, expected_version=1, status="offer_accepted")
    corrected = _patch(repository, expected_version=2, status="applied", event="patch-2")

    assert accepted.interview_round == 2
    assert corrected.interview_round == 2
    last = repository.list_events(owner_id="user-a", application_id="app-1")[-1]
    assert set(last.changes) == {"status"}


def test_round_patch_with_a_stale_version_conflicts(repository) -> None:
    _create(repository, status="interviewing")
    _patch(repository, expected_version=1, interview_round=1)

    with pytest.raises(VersionConflict):
        _patch(repository, expected_version=1, interview_round=2, event="patch-2")
    assert repository.get(owner_id="user-a", application_id="app-1").interview_round == 1


def test_another_owner_cannot_read_or_set_the_round(repository) -> None:
    _create(repository, status="interviewing", interview_round=1)

    assert repository.get(owner_id="user-b", application_id="app-1") is None
    with pytest.raises(ApplicationNotFound):
        _patch(repository, owner="user-b", expected_version=1, interview_round=3)
    assert repository.get(owner_id="user-a", application_id="app-1").interview_round == 1


def _put_legacy_item(repository, application_id="legacy", status="interviewing"):
    """An application stored before interview_round existed: no attribute at all."""
    repository._client.put_item(TableName="Applications", Item={
        "owner_id": {"S": "user-a"},
        "application_id": {"S": application_id},
        "company": {"S": "Quarry Labs"},
        "role": {"S": "Data Intern"},
        "role_type": {"S": "internship"},
        "season": {"NULL": True},
        "year": {"NULL": True},
        "status": {"S": status},
        "application_date": {"NULL": True},
        "created_at": {"S": NOW.isoformat()},
        "updated_at": {"S": NOW.isoformat()},
        "version": {"N": "1"},
    })


def test_legacy_rows_without_the_attribute_stay_unknown_and_editable(repository) -> None:
    _put_legacy_item(repository)

    assert repository.get(owner_id="user-a", application_id="legacy").interview_round is None
    renamed = _patch(repository, "legacy", expected_version=1, role="Data Science Intern")
    assert renamed.interview_round is None
    rounded = _patch(
        repository, "legacy", expected_version=2, interview_round=2, event="patch-2"
    )
    assert rounded.interview_round == 2
    event = repository.list_events(owner_id="user-a", application_id="legacy")[-1]
    assert (event.changes["interview_round"].before, event.changes["interview_round"].after) == (
        None, 2,
    )

    _put_legacy_item(repository, "legacy-2")
    repository.delete(
        owner_id="user-a", application_id="legacy-2", expected_version=1,
        event_id="delete-legacy-2", occurred_at=NOW,
    )
    assert repository.get(owner_id="user-a", application_id="legacy-2") is None


def test_merge_resolves_conflicting_rounds_and_fills_a_missing_one(repository) -> None:
    _create(repository, "keep", status="interviewing", interview_round=2)
    _create(repository, "dupe", status="interviewing", interview_round=3)

    with pytest.raises(InvalidMerge):
        repository.merge(
            owner_id="user-a", keep_id="keep", event_id="merge-0", occurred_at=NOW,
            payload=MergeRequest(
                duplicate_id="dupe", expected_keep_version=1, expected_duplicate_version=1,
            ),
        )
    merged = repository.merge(
        owner_id="user-a", keep_id="keep", event_id="merge-1", occurred_at=NOW,
        payload=MergeRequest(
            duplicate_id="dupe", expected_keep_version=1, expected_duplicate_version=1,
            resolutions={"interview_round": "duplicate"},
        ),
    )
    assert merged.interview_round == 3

    _put_legacy_item(repository, "legacy-keep")
    _create(
        repository, "dupe-2", company="Quarry Labs", role="Data Intern",
        role_type="internship", status="interviewing", interview_round=2,
    )
    filled = repository.merge(
        owner_id="user-a", keep_id="legacy-keep", event_id="merge-2", occurred_at=NOW,
        payload=MergeRequest(
            duplicate_id="dupe-2", expected_keep_version=1, expected_duplicate_version=1,
        ),
    )
    assert filled.interview_round == 2


# ------------------------------------------------------------------ API


@pytest.fixture
def api(repository):
    subject = {"value": "user-a"}
    fastapi_app.dependency_overrides[get_application_repository] = lambda: repository
    fastapi_app.dependency_overrides[get_current_subject] = lambda: subject["value"]
    with TestClient(fastapi_app) as client:
        client.subject = subject
        yield client
    fastapi_app.dependency_overrides.clear()


def _post(api, **values):
    body = {"company": "Larkspur Capital", "role": "Quant Intern", "status": "interviewing"}
    body.update(values)
    return api.post("/applications", json=body)


def test_api_creates_lists_and_reads_outcomes_and_rounds(api) -> None:
    created = _post(api, status="offer_accepted", interview_round=2)
    plain = _post(api, role="Quant Developer Intern", status="applied")

    assert created.status_code == 201 and plain.status_code == 201
    assert created.json()["status"] == "offer_accepted"
    assert created.json()["interview_round"] == 2
    assert plain.json()["interview_round"] is None
    fetched = api.get(f"/applications/{created.json()['application_id']}").json()
    assert (fetched["status"], fetched["interview_round"]) == ("offer_accepted", 2)
    listed = {item["application_id"]: item for item in api.get("/applications").json()["items"]}
    assert listed[created.json()["application_id"]]["interview_round"] == 2
    assert listed[plain.json()["application_id"]]["interview_round"] is None


@pytest.mark.parametrize("body", [
    {"status": "applied", "interview_round": 1},
    {"interview_round": 0},
    {"interview_round": "2"},
    {"interview_round": 1.5},
])
def test_api_create_rejects_invalid_rounds(api, body) -> None:
    assert _post(api, **body).status_code == 422


def test_api_patch_sets_round_and_rejects_invalid_or_stale_writes(api) -> None:
    interviewing = _post(api).json()
    applied = _post(api, role="Other Intern", status="applied").json()
    url = f"/applications/{interviewing['application_id']}"

    ok = api.patch(url, json={"expected_version": 1, "interview_round": 2})
    stale = api.patch(url, json={"expected_version": 1, "interview_round": 3})
    early = api.patch(
        f"/applications/{applied['application_id']}",
        json={"expected_version": 1, "interview_round": 1},
    )
    unknown_status = api.patch(
        url, json={"expected_version": 2, "status": None, "interview_round": 2}
    )
    declined = api.patch(url, json={"expected_version": 2, "status": "offer_declined"})

    assert ok.status_code == 200 and ok.json()["interview_round"] == 2
    assert stale.status_code == 409
    assert early.status_code == 422
    assert early.json() == {"detail": "Interview round needs status Interviewing or later"}
    assert unknown_status.status_code == 422
    assert declined.status_code == 200
    assert (declined.json()["status"], declined.json()["interview_round"]) == ("offer_declined", 2)


def test_api_cross_owner_cannot_set_a_round(api) -> None:
    created = _post(api).json()
    api.subject["value"] = "user-b"

    response = api.patch(
        f"/applications/{created['application_id']}",
        json={"expected_version": 1, "interview_round": 4},
    )

    assert response.status_code == 404
    api.subject["value"] = "user-a"
    assert api.get(f"/applications/{created['application_id']}").json()["interview_round"] is None
