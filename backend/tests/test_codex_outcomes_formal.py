"""Independent finite-domain safety checks. All identities and mail are synthetic.

Nine current statuses (null included), nine proposals, five spelling variants,
and both matched/new-row paths. No provider, network, or owner credentials.
"""

from dataclasses import replace
from datetime import UTC, datetime, timedelta
from itertools import product

import pytest
from boto3.dynamodb.types import TypeSerializer
from moto import mock_aws

from app.domain.ai import ApplicationKind
from app.domain.applications import (
    Application,
    ApplicationCreate,
    ApplicationPatch,
    ApplicationStatus,
    automation_may_set_status,
)
from app.repositories.dynamodb_auto_apply import DynamoAutoApplySettings
from app.repositories.dynamodb_email import InvalidCreateDecision
from app.repositories.dynamodb_reviews import DynamoReviewRepository
from app.services.ai_extraction import (
    InvalidExtraction,
    ValidatedExtraction,
    build_prompt,
    validate_extraction,
)
from app.services.ai_queue import AiQueueService
from app.services.ai_reconcile import reconcile_extraction
from app.services.auto_apply import AutoDecision, MessageRef, decide
from app.services.email_rules import (
    AiCall,
    ApplicationCandidate,
    RuleDecision,
    classify_message,
)
from app.services.gmail_message import ParsedGmailMessage
from app.services.plan_apply import apply_plan_page
from app.services.plan_report import PlannedItem, simulate_items
from tests.ai_support import Env

NOW = datetime(2026, 12, 8, 12, tzinfo=UTC)
OWNER = "synthetic-owner-a"
STATUSES = (None, *ApplicationStatus)
OUTCOMES = {ApplicationStatus.OFFER_ACCEPTED, ApplicationStatus.OFFER_DECLINED}
COMPANY = "Synthetic Fixture Company"
ROLE = "Synthetic Systems Intern"
INVITE = f"{COMPANY} invites you to a second round interview for {ROLE}."
FIELDS = ("company", "role", "employment_type", "season", "year", "status",
          "requisition_id", "interview_round")
MAIL = (
    f"Thank you for applying for {ROLE} at {COMPANY}.",
    f"{COMPANY} invites you to complete an online assessment for {ROLE}.",
    f"{COMPANY} invites you to interview for {ROLE}.",
    INVITE,
    f"{COMPANY} is pleased to offer you the {ROLE} position.",
    f"{COMPANY} has decided not to move forward with your application for {ROLE}.",
    f"I accept the offer for {ROLE} at {COMPANY}.",
    f"We confirm your acceptance for {ROLE} at {COMPANY}.",
    f"You declined the offer for {ROLE} at {COMPANY}.",
    f"Thank you for accepting our offer for {ROLE} at {COMPANY}.",
)


def message(text=INVITE, identifier="synthetic-mail"):
    return ParsedGmailMessage(
        message_id=identifier, thread_id="synthetic-thread", received_at=NOW,
        subject=f"{COMPANY} application update", sender="jobs@fixture.example", text=text,
    )


def candidate(status, interview_round=None):
    return ApplicationCandidate(application=Application(
        application_id="synthetic-row", company=COMPANY, role=ROLE,
        role_type="unknown", season=None, year=None, status=status,
        application_date=None, interview_round=interview_round,
        created_at=NOW - timedelta(days=5), updated_at=NOW - timedelta(days=5), version=1,
    ), thread_ids=frozenset({"synthetic-thread"}))


def extraction(status, interview_round=None, **overrides):
    values = {
        "company": COMPANY, "role": ROLE, "employment_type": None, "season": None, "year": None,
        "status": status, "requisition_id": None, "evidence": {"status": INVITE},
        "status_in_subject_only": False, "kind": ApplicationKind.APPLICATION_UPDATE,
        "interview_round": interview_round,
    }
    return ValidatedExtraction(**(values | overrides))


def raw_output(status, interview_round=None, quote=INVITE):
    values = dict.fromkeys(FIELDS)
    values.update(status=status, interview_round=interview_round)
    evidence = dict.fromkeys(FIELDS)
    evidence.update(status=quote, interview_round=quote if interview_round else None)
    return values | {"kind": "application_update", "evidence": evidence}


@pytest.fixture
def env():
    with mock_aws():
        instance = Env()
        instance.connect(OWNER)
        yield instance


def create_row(env, identifier, status, interview_round=None, owner=OWNER, company=COMPANY):
    # A status correction may legitimately leave a round on an early/null row.
    row = env.applications.create(
        owner_id=owner, application_id=identifier, event_id=f"create-{identifier}",
        occurred_at=NOW - timedelta(days=5),
        payload=ApplicationCreate(company=company, role=ROLE, status="interviewing",
                                  interview_round=interview_round),
    )
    if status != ApplicationStatus.INTERVIEWING:
        row = env.applications.update(
            owner_id=owner, application_id=identifier, event_id=f"correct-{identifier}",
            occurred_at=NOW - timedelta(days=4),
            patch=ApplicationPatch(expected_version=row.version, status=status),
        )
    return row


def reviews(env, owner=OWNER):
    return DynamoReviewRepository(client=env.client, applications_table="Applications",
                                 events_table="Events").list_pending(
        owner_id=owner, limit=100, cursor=None,
    ).items


def execute(env, row, proposal, identifier, fields=None, action="update", owner=OWNER):
    return env.emails(owner).execute(
        owner, message=MessageRef(identifier, "synthetic-thread", NOW),
        subject="Synthetic update", sender="jobs@fixture.example",
        decision=AutoDecision(action, "ai_update", row.application_id if row else None,
                              fields if fields is not None else {"status": proposal.status}),
        extraction=proposal, application_version=row.version if row else None,
        new_application_id=f"new-{identifier}" if action == "create" else None,
        occurred_at=NOW,
    )


def store_plan(env, identifier, status, *, company=COMPANY, interview_round=None):
    serializer = TypeSerializer()
    plan = {"company": company, "role": ROLE, "status": status, "kind": "application_update",
                "interview_round": interview_round, "evidence": {}, "status_in_subject_only": False}
    item = {"owner_id": OWNER, "event_id": f"gmail#{identifier}", "source_message_id": identifier,
                "thread_id": "synthetic-thread", "received_at": NOW.isoformat(),
                "subject": "Synthetic plan", "sender": "jobs@fixture.example",
                "outcome": "pending_ai", "reason": "awaiting_local_ai", "ai_plan": plan}
    env.client.put_item(TableName="Events", Item={
        key: serializer.serialize(value) for key, value in item.items()
    })


def apply_plans(env):
    settings = DynamoAutoApplySettings(client=env.client, users_table="Users")
    settings.set_mode(OWNER, "on")
    assert apply_plan_page(
        OWNER, emails=env.emails(OWNER), applications=env.applications, settings=settings,
        publisher=None, queue_url="", page_size=100, clock=lambda: NOW,
    )


def test_status_guard_cartesian_product():
    for current, proposed in product(STATUSES, repeat=2):
        expected = proposed is None or (current not in OUTCOMES and proposed not in OUTCOMES)
        assert automation_may_set_status(proposed, current) is expected, (current, proposed)


@pytest.mark.parametrize("current", STATUSES)
def test_ai_validation_all_status_spellings(current):
    values = [None] + [variant for status in ApplicationStatus for variant in (
        status.value, status.value.upper(), status.value.title(),
        f" {status.value} ", f"\t{status.value.upper()}\n",
    )]
    assert len(values) == 41
    for value in values:
        try:
            result = validate_extraction(raw_output(value), build_prompt(message(), [candidate(current)]))
        except InvalidExtraction:
            assert value is not None and value not in {
                status.value for status in ApplicationStatus if status not in OUTCOMES
            }
            continue
        assert result.status not in OUTCOMES, (current, value)
        decision = decide(result, message_ref=MessageRef("m", "synthetic-thread", NOW),
                          candidates=[candidate(current)])
        assert decision.fields.get("status") not in OUTCOMES
        if current in OUTCOMES:
            assert "status" not in decision.fields


@pytest.mark.parametrize("current", STATUSES)
def test_rules_mail_matrix_preserves_outcomes_and_review(current):
    for text, linked in product(MAIL, (True, False)):
        item = candidate(current)
        if not linked:
            item = replace(item, thread_ids=frozenset())
        decision = classify_message(message(text), [item])
        assert decision.status not in OUTCOMES, (current, text, linked)
        if current in OUTCOMES:
            assert decision.outcome == "review_required", (text, linked, decision)
        if text in MAIL[6:]:
            assert decision.outcome == "review_required", (current, text, decision)


@pytest.mark.parametrize("current", STATUSES)
def test_reconcile_and_decide_all_statuses(current):
    for proposed, reason in product(STATUSES, ("unknown_stage", "ambiguous_application")):
        result = reconcile_extraction(
            RuleDecision(outcome="review_required", reason=reason),
            extraction(proposed), message(), [candidate(current)],
        )
        assert result.status not in OUTCOMES
        decision = decide(extraction(proposed),
                          message_ref=MessageRef("m", "synthetic-thread", NOW),
                          candidates=[candidate(current)])
        assert decision.fields.get("status") not in OUTCOMES
        if proposed in OUTCOMES or (current in OUTCOMES and proposed is not None):
            assert result.outcome == "review_required"
            assert decision.action == "needs_look", (current, proposed, decision)
        new = decide(extraction(proposed), message_ref=MessageRef("m", None, NOW), candidates=[])
        assert new.fields.get("status") not in OUTCOMES
        if proposed in OUTCOMES:
            assert new.action == "needs_look"


@pytest.mark.parametrize("current", STATUSES)
def test_plan_simulation_does_not_write_outcomes_or_mutate_input(current):
    original = candidate(current)
    for proposed, matched in product(STATUSES, (True, False)):
        item = PlannedItem(
            "synthetic-plan", NOW, extraction(proposed), "Synthetic update",
            "jobs@fixture.example", "synthetic-thread" if matched else None,
        )
        decisions = simulate_items([item], [original] if matched else [])
        assert len(decisions) == 1
        decision = decisions[0][1]
        assert decision.fields.get("status") not in OUTCOMES
        if proposed in OUTCOMES or (matched and current in OUTCOMES and proposed is not None):
            assert decision.action == "needs_look"
        assert original == candidate(current)


@pytest.mark.parametrize("current", STATUSES)
def test_invalid_ai_outcome_retries_end_in_visible_review(env, monkeypatch, current):
    row = create_row(env, "queued-row", current)
    settings = DynamoAutoApplySettings(client=env.client, users_table="Users")
    settings.set_mode(OWNER, "on")
    service = AiQueueService(
        emails=env.emails(OWNER), settings=settings, applications=env.applications,
        connections=None, cipher=None, oauth=None, fetch=None, clock=lambda: NOW,
    )
    monkeypatch.setattr(service, "_fetch_queued", lambda owner, identifier, generation: (
        message(MAIL[6], identifier), generation,
    ))
    for index, (outcome, spelling) in enumerate(product(sorted(OUTCOMES), range(5))):
        identifier = f"invalid-ai-{index}"
        value = (outcome.value, outcome.value.upper(), outcome.value.title(),
                 f" {outcome.value} ", f"\t{outcome.value.upper()}\n")[spelling]
        env.emails(OWNER).record_pending_ai(OWNER, message(MAIL[6], identifier))
        for attempt in range(3):
            with pytest.raises(InvalidExtraction):
                service.submit(OWNER, identifier, generation=1, model="synthetic-model",
                               raw=raw_output(value, quote=MAIL[6]))
            event = env.event(identifier, OWNER)
            assert event["ai_attempts"] == attempt + 1
            assert event["outcome"] == ("review_required" if attempt == 2 else "pending_ai")
        assert identifier in {review.message_id for review in reviews(env)}
        assert env.applications.get(owner_id=OWNER, application_id="queued-row") == row


@pytest.mark.parametrize("current", STATUSES)
def test_record_execute_and_review_creation_matrix(env, current):
    for index, (proposed, source) in enumerate(product(STATUSES, ("rules", "ai", "execute"))):
        identifier = f"matrix-{index}"
        row = create_row(env, identifier, current)
        proposal = extraction(proposed)
        if source == "execute":
            stored = execute(env, row, proposal, identifier,
                             fields={} if proposed is None else {"status": proposed})
        else:
            decision = RuleDecision(
                outcome="applied" if proposed is not None else "review_required",
                reason="explicit_event" if proposed is not None else "unknown_stage",
                application_id=identifier, status=proposed, origin=source,
            )
            if source == "ai":
                decision = replace(decision, ai_proposal=proposal,
                                   ai_call=AiCall("openai", "synthetic-model", 1, decision))
            stored = env.emails(OWNER).record(
                owner_id=OWNER, message=message(identifier=identifier), decision=decision,
                application_version=row.version,
            )
        after = env.applications.get(owner_id=OWNER, application_id=identifier)
        blocked = proposed in OUTCOMES or (current in OUTCOMES and proposed is not None)
        if blocked:
            assert after == row
            assert stored.outcome == "review_required", (current, proposed, source, stored)
            event = env.event(identifier, OWNER)
            assert event["outcome"] == "review_required"
            assert event.get("proposed_status") not in {value.value for value in OUTCOMES}
            assert identifier in {review.message_id for review in reviews(env)}
        else:
            assert after.status not in OUTCOMES or after.status == current
        events = env.applications.list_events(owner_id=OWNER, application_id=identifier)
        assert all(event.changes.get("status") is None
                   or event.changes["status"].after not in OUTCOMES
                   for event in events if event.origin.value != "user")


@pytest.mark.parametrize("current", STATUSES)
def test_stored_plans_all_statuses_matched_and_new(env, current):
    for index, (proposed, matched) in enumerate(product(STATUSES, (True, False))):
        identifier = f"plan-{index}"
        company = f"Synthetic Plan Company {index}"
        row = create_row(env, identifier, current, company=company)
        existing_outcomes = {
            application.application_id: application.status
            for application in env.applications.list(owner_id=OWNER, limit=100, cursor=None).items
            if application.status in OUTCOMES
        }
        store_plan(env, identifier, proposed, company=company if matched else f"New {company}")
        apply_plans(env)
        after = env.applications.get(owner_id=OWNER, application_id=identifier)
        event = env.event(identifier, OWNER)
        blocked = proposed in OUTCOMES or (matched and current in OUTCOMES and proposed is not None)
        if blocked:
            assert event["outcome"] == "review_required", (current, proposed, matched, event)
            assert identifier in {review.message_id for review in reviews(env)}
            assert after == row
        assert {
            application.application_id: application.status
            for application in env.applications.list(owner_id=OWNER, limit=100, cursor=None).items
            if application.status in OUTCOMES
        } == existing_outcomes
        assert event.get("proposed_status") not in OUTCOMES


@pytest.mark.parametrize("outcome", sorted(OUTCOMES))
def test_execute_create_refuses_outcome_without_writing(env, outcome):
    with pytest.raises(InvalidCreateDecision):
        execute(env, None, extraction(outcome), "bad-create",
                fields={"company": COMPANY, "status": outcome}, action="create")
    assert env.applications.list(owner_id=OWNER, limit=100, cursor=None).items == []


@pytest.mark.parametrize("outcome", sorted(OUTCOMES))
def test_tampered_execute_null_status_cannot_move_off_outcome(env, outcome):
    row = create_row(env, "null-status", outcome)
    result = execute(env, row, extraction(None), "null-status-mail", {"status": None})
    assert env.applications.get(owner_id=OWNER, application_id="null-status") == row
    assert result.outcome == "review_required"


@pytest.mark.parametrize("bad", ["OFFER_ACCEPTED", " offer_declined "])
def test_tampered_status_spelling_is_reviewed_and_does_not_starve_queue(env, bad):
    store_plan(env, "bad-plan", bad)
    store_plan(env, "later-plan", "interviewing", company="Synthetic Later Company")
    apply_plans(env)
    assert env.event("bad-plan", OWNER)["outcome"] == "review_required"
    assert env.event("later-plan", OWNER)["outcome"] != "pending_ai"
