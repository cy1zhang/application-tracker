from datetime import timedelta

import boto3
import pytest
from boto3.dynamodb.types import TypeSerializer
from fastapi.testclient import TestClient
from moto import mock_aws

from app.api.applications import get_now
from app.api.dependencies import (
    get_application_repository,
    get_current_subject,
    get_queue_email_repository,
)
from app.domain.applications import (
    ApplicationCreate,
    ApplicationPatch,
    ApplicationStatus,
    MergeRequest,
)
from app.main import app
from app.repositories.dynamodb import DynamoApplicationRepository
from app.repositories.dynamodb_auto_apply import DynamoAutoApplySettings
from app.repositories.dynamodb_email import DynamoEmailRepository, extraction_from_plan
from app.repositories.dynamodb_tables import create_tables
from app.services.auto_apply import MessageRef, decide
from app.services.plan_apply import apply_plan_page
from tests.plan_support import T0, put_plan
from tests.test_plan_apply import Publisher

NOW = T0.replace(year=2026, month=11)


class Env:
    def apply(self):
        return apply_plan_page(
            "user-a", emails=self.emails, applications=self.applications,
            settings=self.settings, publisher=Publisher(), queue_url="q",
        )

    def apps(self, owner="user-a"):
        return self.applications.list(owner_id=owner, limit=100, cursor=None).items

    def item(self, message_id, owner="user-a"):
        return self.emails.get_event_item(owner, message_id)

    def raw(self, owner, message_id, minutes, reason, outcome="ignored", **extra):
        item = {
            "owner_id": owner, "event_id": f"gmail#{message_id}",
            "source_message_id": message_id, "thread_id": f"thread-{message_id}",
            "received_at": T0.replace(minute=minutes).isoformat(),
            "outcome": outcome, "reason": reason, "subject": "Hi",
            "sender": "jobs@acme.test", **extra,
        }
        serializer = TypeSerializer()
        self.client.put_item(
            TableName="Events", Item={k: serializer.serialize(v) for k, v in item.items()}
        )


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
        e.settings = DynamoAutoApplySettings(client=client, users_table="Users")
        e.applications = DynamoApplicationRepository(
            client=client, applications_table="Applications", events_table="Events"
        )
        e.emails = DynamoEmailRepository(
            client=client, applications_table="Applications", events_table="Events",
            plan_users_table="Users",
        )
        e.settings.set_mode("user-a", "on")
        e.owner = "user-a"
        app.dependency_overrides[get_current_subject] = lambda: e.owner
        app.dependency_overrides[get_queue_email_repository] = lambda: e.emails
        app.dependency_overrides[get_application_repository] = lambda: e.applications
        with TestClient(app) as api:
            e.api = api
            yield e
        app.dependency_overrides.clear()


def created_and_updated(env):
    put_plan(env.client, "user-a", "m1", 0, status="applied")
    put_plan(env.client, "user-a", "m2", 5, status="interviewing")
    env.apply()
    return env.apps()[0]


def test_changes_lists_creates_updates_and_ignores_newest_first(env) -> None:
    created_and_updated(env)
    env.raw("user-a", "f1", 10, "filtered:newsletter")
    env.raw("user-a", "n1", 11, "no_status_no_match")
    env.raw("user-a", "x1", 12, "no_event")  # not an AI change
    env.raw("user-a", "p1", 13, "awaiting_local_ai", outcome="pending_ai")

    body = env.api.get("/ai-changes").json()

    assert [i["message_id"] for i in body["items"]] == ["n1", "f1", "m2", "m1"]
    assert [i["action"] for i in body["items"]] == [
        "ignored", "ignored", "updated", "created"
    ]
    updated = body["items"][2]
    assert updated["reason"] == "ai_update"
    assert updated["changes"]["status"] == {"before": "applied", "after": "interviewing"}
    assert updated["source_url"] == "https://mail.google.com/mail/u/0/#all/thread-m2"
    assert updated["undone_at"] is None
    assert updated["application_id"] == env.apps()[0].application_id

    page = env.api.get("/ai-changes?limit=3").json()
    assert [i["message_id"] for i in page["items"]] == ["n1", "f1", "m2"]
    rest = env.api.get(f"/ai-changes?limit=3&cursor={page['next_cursor']}").json()
    assert [i["message_id"] for i in rest["items"]] == ["m1"]
    assert rest["next_cursor"] is None
    assert env.api.get("/ai-changes?cursor=bad").status_code == 422


def test_undo_update_restores_before_values(env) -> None:
    row = created_and_updated(env)

    response = env.api.post("/ai-changes/m2/undo")

    assert response.status_code == 200
    restored = env.apps()[0]
    assert restored.status == ApplicationStatus.APPLIED
    assert restored.version == row.version + 1
    assert env.item("m2")["undone_at"]
    events = env.applications.list_events(
        owner_id="user-a", application_id=row.application_id
    )
    assert events[-1].origin.value == "user"
    assert events[-1].event_type.value == "updated"
    assert env.api.get("/ai-changes").json()["items"][0]["undone_at"] is not None


def test_undone_ai_change_is_no_longer_a_recent_change(env) -> None:
    row = created_and_updated(env)
    app.dependency_overrides[get_now] = lambda: T0 + timedelta(days=1)

    def recent():
        return {
            change["field"]: (change["origin"], change["source_message_id"], change["after"])
            for change in env.api.get("/applications/recent-changes").json()
            if change["application_id"] == row.application_id
        }

    before = recent()
    assert before["status"] == ("ai", "m2", "interviewing")
    assert before["year"] == ("ai", "m1", 2027)

    assert env.api.post("/ai-changes/m2/undo").status_code == 200

    after = recent()
    assert "status" not in after
    assert after["year"] == ("ai", "m1", 2027)


def test_undo_update_409_when_cell_changed_since(env) -> None:
    row = created_and_updated(env)
    env.applications.update(
        owner_id="user-a", application_id=row.application_id,
        patch=ApplicationPatch(expected_version=row.version, status="offer"),
        event_id="e1", occurred_at=NOW,
    )

    response = env.api.post("/ai-changes/m2/undo")

    assert response.status_code == 409
    assert response.json() == {"detail": "changed_since"}
    assert env.apps()[0].status == ApplicationStatus.OFFER
    assert "undone_at" not in env.item("m2")


def test_undo_update_409_after_duplicate_merged_into_retained_application(env) -> None:
    duplicate = created_and_updated(env)
    retained = env.applications.create(
        owner_id="user-a", application_id="retained", event_id="create-retained",
        occurred_at=T0,
        payload=ApplicationCreate(
            company="Acme", role="Software Engineer Intern", role_type="internship",
            season="summer", year=2027, status="interviewing",
        ),
    )
    merged = env.applications.merge(
        owner_id="user-a", keep_id=retained.application_id,
        payload=MergeRequest(
            duplicate_id=duplicate.application_id,
            expected_keep_version=retained.version,
            expected_duplicate_version=duplicate.version,
        ),
        event_id="merge", occurred_at=NOW,
    )
    events_before = env.client.scan(TableName="Events")["Items"]

    response = env.api.post("/ai-changes/m2/undo")

    assert response.status_code == 409
    assert response.json() == {"detail": "changed_since"}
    assert env.apps() == [merged]
    assert env.apps()[0].status == ApplicationStatus.INTERVIEWING
    assert "undone_at" not in env.item("m2")
    assert env.client.scan(TableName="Events")["Items"] == events_before


def test_undo_create_soft_deletes_and_blocks_recreate_on_replay(env) -> None:
    put_plan(env.client, "user-a", "m1", 0)
    env.apply()
    assert len(env.apps()) == 1

    assert env.api.post("/ai-changes/m1/undo").status_code == 200

    assert env.apps() == []
    assert env.item("m1")["undone_at"]
    env.apply()
    ref = MessageRef("m1", "thread-m1", T0)
    extraction = extraction_from_plan(env.item("m1")["ai_plan"])
    stored = env.emails.execute(
        "user-a", message=ref, subject="Update", sender="s",
        decision=decide(extraction, message_ref=ref, candidates=[]),
        extraction=extraction, application_version=None,
        new_application_id="again", occurred_at=NOW,
    )
    assert stored.outcome == "applied"
    assert env.apps() == []


def test_undo_create_409_after_later_edit(env) -> None:
    put_plan(env.client, "user-a", "m1", 0)
    env.apply()
    row = env.apps()[0]
    env.applications.update(
        owner_id="user-a", application_id=row.application_id,
        patch=ApplicationPatch(expected_version=1, role="Other"),
        event_id="e1", occurred_at=NOW,
    )

    response = env.api.post("/ai-changes/m1/undo")

    assert response.status_code == 409
    assert response.json() == {"detail": "changed_since"}
    assert len(env.apps()) == 1
    assert "undone_at" not in env.item("m1")


def test_undo_twice_409_already_undone(env) -> None:
    created_and_updated(env)
    assert env.api.post("/ai-changes/m2/undo").status_code == 200

    response = env.api.post("/ai-changes/m2/undo")

    assert response.status_code == 409
    assert response.json() == {"detail": "already_undone"}


def test_undo_double_click_patches_once(env) -> None:
    row = created_and_updated(env)

    first = env.api.post("/ai-changes/m2/undo")
    second = env.api.post("/ai-changes/m2/undo")

    assert (first.status_code, second.status_code) == (200, 409)
    assert env.apps()[0].version == row.version + 1
    updates = [
        e for e in env.applications.list_events(
            owner_id="user-a", application_id=row.application_id
        ) if e.origin.value == "user"
    ]
    assert len(updates) == 1


def test_undo_is_atomic_when_application_write_fails(env, monkeypatch) -> None:
    row = created_and_updated(env)
    real = env.applications._write_mutation

    def stale(**kwargs):
        # Another writer bumps the version after our read, so the condition fails.
        env.applications._client.update_item(
            TableName="Applications",
            Key={"owner_id": {"S": "user-a"}, "application_id": {"S": row.application_id}},
            UpdateExpression="SET version = :v",
            ExpressionAttributeValues={":v": {"N": "99"}},
        )
        return real(**kwargs)

    monkeypatch.setattr(env.applications, "_write_mutation", stale)
    response = env.api.post("/ai-changes/m2/undo")

    assert response.status_code == 409
    assert response.json() == {"detail": "changed_since"}
    assert "undone_at" not in env.item("m2")
    assert env.apps()[0].status == ApplicationStatus.INTERVIEWING

    monkeypatch.setattr(env.applications, "_write_mutation", real)
    assert env.api.post("/ai-changes/m2/undo").status_code == 200
    assert env.apps()[0].status == ApplicationStatus.APPLIED
    assert env.item("m2")["undone_at"]


def test_older_applied_ai_event_is_labelled_by_event_type(env) -> None:
    env.raw(
        "user-a", "old1", 3, "ai_extraction", outcome="applied", origin="ai",
        event_type="updated", application_id="a1", changes={},
    )
    env.raw(
        "user-a", "old2", 4, "ai_extraction", outcome="applied", origin="ai",
        event_type="created", application_id="a2", changes={},
    )

    items = {i["message_id"]: i for i in env.api.get("/ai-changes").json()["items"]}

    assert items["old1"]["action"] == "updated"
    assert items["old2"]["action"] == "created"


def test_overlapping_undo_loser_gets_already_undone(env, monkeypatch) -> None:
    row = created_and_updated(env)
    real = env.applications.update

    def first_commits_first(**kwargs):
        # The other request's transaction commits between our read and our write.
        monkeypatch.setattr(env.applications, "update", real)
        real(**{
            **kwargs, "event_id": "other",
            "extra_items": [env.emails.undo_claim_item("user-a", "m2", NOW)],
        })
        return real(**kwargs)

    monkeypatch.setattr(env.applications, "update", first_commits_first)

    response = env.api.post("/ai-changes/m2/undo")

    assert response.status_code == 409
    assert response.json() == {"detail": "already_undone"}
    assert env.apps()[0].version == row.version + 1


def test_undo_ignored_409_not_undoable(env) -> None:
    env.raw("user-a", "f1", 1, "filtered:newsletter")

    response = env.api.post("/ai-changes/f1/undo")

    assert response.status_code == 409
    assert response.json() == {"detail": "not_undoable"}
    assert "undone_at" not in env.item("f1")


def test_reconsider_ignored_with_plan_creates_row(env) -> None:
    put_plan(env.client, "user-a", "m1", 0, kind="job_alert")
    env.apply()
    assert env.item("m1")["reason"] == "not_application:job_alert"
    assert env.apps() == []

    response = env.api.post("/ai-changes/m1/reconsider")

    assert response.status_code == 200
    assert response.json() == {"action": "created"}
    assert len(env.apps()) == 1
    item = env.item("m1")
    assert (item["outcome"], item["reason"], item["origin"]) == (
        "applied", "ai_create", "ai"
    )
    assert item["application_id"] == env.apps()[0].application_id
    # It is now an ordinary AI change the owner can undo.
    assert env.api.post("/ai-changes/m1/undo").status_code == 200
    assert env.apps() == []


def test_reconsider_filtered_queues(env) -> None:
    env.raw("user-a", "f1", 1, "filtered:newsletter")

    response = env.api.post("/ai-changes/f1/reconsider")

    assert response.status_code == 202
    assert response.json() == {"queued": True}
    assert env.item("f1")["ai_backfill"] is True
    assert [i["event_id"] for i in env.emails.list_ai_queue("user-a")] == ["gmail#f1"]


def test_reconsider_non_ignored_409(env) -> None:
    created_and_updated(env)
    env.raw("user-a", "r1", 20, "needs_look", outcome="review_required")

    for message_id in ("m1", "r1"):
        response = env.api.post(f"/ai-changes/{message_id}/reconsider")
        assert response.status_code == 409
        assert response.json() == {"detail": "not_reconsiderable"}
    assert env.api.post("/ai-changes/nope/reconsider").status_code == 404


def test_ai_changes_owner_scoped(env) -> None:
    put_plan(env.client, "user-b", "b1", 0)
    env.settings.set_mode("user-b", "on")
    apply_plan_page(
        "user-b", emails=env.emails, applications=env.applications,
        settings=env.settings, publisher=Publisher(), queue_url="q",
    )
    env.raw("user-b", "bf", 1, "filtered:newsletter")

    assert env.api.get("/ai-changes").json()["items"] == []
    assert env.api.post("/ai-changes/b1/undo").status_code == 404
    assert env.api.post("/ai-changes/bf/reconsider").status_code == 404
    assert len(env.apps("user-b")) == 1
    assert "undone_at" not in env.item("b1", "user-b")


# ------------------------------------------------------------------ Task 8.1: undo with a retained round

ROUND_QUOTE = "Acme invites you to a second round interview"


def applied_row_holding_round_1_then_ai_round_2(env):
    """An Applied row keeps round 1 after a status-only correction (Decision 2);
    the AI then writes Interviewing and round 2."""
    put_plan(env.client, "user-a", "m1", 0, status="applied")
    env.apply()
    row = env.apps()[0]
    row = env.applications.update(
        owner_id="user-a", application_id=row.application_id,
        patch=ApplicationPatch(
            expected_version=row.version, status="interviewing", interview_round=1
        ),
        event_id="e-round-1", occurred_at=T0 + timedelta(minutes=1),
    )
    row = env.applications.update(
        owner_id="user-a", application_id=row.application_id,
        patch=ApplicationPatch(expected_version=row.version, status="applied"),
        event_id="e-status-fix", occurred_at=T0 + timedelta(minutes=2),
    )
    assert (row.status, row.interview_round) == (ApplicationStatus.APPLIED, 1)
    put_plan(
        env.client, "user-a", "m2", 5, status="interviewing",
        plan_extra={"interview_round": 2, "evidence": {"interview_round": ROUND_QUOTE}},
    )
    env.apply()
    after = env.apps()[0]
    assert (after.status, after.interview_round) == (ApplicationStatus.INTERVIEWING, 2)
    assert set(env.item("m2")["changes"]) == {"status", "interview_round"}
    return after


def test_undo_restores_applied_with_its_retained_round(env) -> None:
    row = applied_row_holding_round_1_then_ai_round_2(env)

    response = env.api.post("/ai-changes/m2/undo")

    assert response.status_code == 200
    restored = env.apps()[0]
    assert (restored.status, restored.interview_round) == (ApplicationStatus.APPLIED, 1)
    assert restored.version == row.version + 1
    assert env.item("m2")["undone_at"]
    event = env.applications.list_events(
        owner_id="user-a", application_id=row.application_id
    )[-1]
    assert (event.origin.value, event.event_type.value) == ("user", "updated")
    assert {field: (c.before, c.after) for field, c in event.changes.items()} == {
        "status": ("interviewing", "applied"), "interview_round": (2, 1),
    }
    assert env.api.post("/ai-changes/m2/undo").json() == {"detail": "already_undone"}


def test_undo_with_a_retained_round_keeps_the_version_guard(env, monkeypatch) -> None:
    row = applied_row_holding_round_1_then_ai_round_2(env)
    real = env.applications._write_mutation

    def stale(**kwargs):
        env.applications._client.update_item(
            TableName="Applications",
            Key={"owner_id": {"S": "user-a"}, "application_id": {"S": row.application_id}},
            UpdateExpression="SET version = :v",
            ExpressionAttributeValues={":v": {"N": "99"}},
        )
        return real(**kwargs)

    monkeypatch.setattr(env.applications, "_write_mutation", stale)
    response = env.api.post("/ai-changes/m2/undo")

    assert response.json() == {"detail": "changed_since"}
    assert "undone_at" not in env.item("m2")
    assert env.apps()[0].interview_round == 2


def test_undo_with_a_retained_round_is_409_after_the_round_changed(env) -> None:
    row = applied_row_holding_round_1_then_ai_round_2(env)
    env.applications.update(
        owner_id="user-a", application_id=row.application_id,
        patch=ApplicationPatch(expected_version=row.version, interview_round=3),
        event_id="e-round-3", occurred_at=NOW + timedelta(minutes=10),
    )

    response = env.api.post("/ai-changes/m2/undo")

    assert (response.status_code, response.json()) == (409, {"detail": "changed_since"})
    assert env.apps()[0].interview_round == 3


def test_another_owner_cannot_undo_a_retained_round_change(env) -> None:
    applied_row_holding_round_1_then_ai_round_2(env)
    env.owner = "user-b"

    response = env.api.post("/ai-changes/m2/undo")

    assert response.status_code == 404
    env.owner = "user-a"
    assert env.apps()[0].interview_round == 2
    assert "undone_at" not in env.item("m2")


def test_undo_of_an_unrestorable_record_is_409_not_500(env) -> None:
    row = created_and_updated(env)
    # A stored before-value the patch model rejects (legacy or damaged record).
    env.raw(
        "user-a", "bad", 30, "ai_update", outcome="applied", origin="ai",
        event_type="updated", application_id=row.application_id,
        changes={"year": {"before": "not-a-year", "after": 2027}},
    )

    response = env.api.post("/ai-changes/bad/undo")

    assert (response.status_code, response.json()) == (409, {"detail": "not_undoable"})
    assert "undone_at" not in env.item("bad")
    assert env.apps()[0].version == row.version
