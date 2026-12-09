"""Rules and AI raise interview rounds only on evidence and never set offer outcomes.

All names, senders and messages are synthetic.
"""

from datetime import UTC, datetime, timedelta

import pytest

from app.domain.applications import (
    MANUAL_ONLY_STATUSES,
    Application,
    ApplicationStatus,
    automation_may_set_round,
    automation_may_set_status,
)
from app.services.email_rules import (
    ApplicationCandidate,
    classify_message,
    round_number,
)
from app.services.gmail_message import ParsedGmailMessage

NOW = datetime(2026, 11, 20, 12, tzinfo=UTC)
S = ApplicationStatus
ACCEPTED, DECLINED = S.OFFER_ACCEPTED, S.OFFER_DECLINED
CURRENTS = (None, *ApplicationStatus)
COMPANY, ROLE = "Northwind Robotics", "Perception Intern"


def _application(status=S.INTERVIEWING, interview_round=None, **fields) -> Application:
    values = {
        "application_id": "app-1", "company": COMPANY, "role": ROLE,
        "role_type": "internship", "season": None, "year": None, "status": status,
        "application_date": None, "interview_round": interview_round,
        "created_at": NOW - timedelta(days=30), "updated_at": NOW - timedelta(days=30),
        "version": 1,
    }
    values.update(fields)
    return Application(**values)


def _candidate(status=S.INTERVIEWING, interview_round=None, **fields):
    return ApplicationCandidate(
        application=_application(status, interview_round, **fields),
        thread_ids=frozenset({"thread-1"}),
    )


def _message(text: str, *, thread="thread-1", subject="Next steps") -> ParsedGmailMessage:
    return ParsedGmailMessage(
        message_id="msg-1", thread_id=thread, received_at=NOW, subject=subject,
        sender="Recruiting <recruiting@northwind.example>", text=text,
    )


def _invite(words: str) -> str:
    return f"Hi Sam,\n\n{COMPANY} invites you to {words} for {ROLE}. Please reply with your availability."


# ------------------------------------------------------------------ the guards


@pytest.mark.parametrize("current", CURRENTS)
@pytest.mark.parametrize("proposed", CURRENTS)
def test_status_guard_never_writes_or_leaves_an_offer_outcome(current, proposed) -> None:
    allowed = automation_may_set_status(proposed, current)

    if proposed is None:
        assert allowed
    elif proposed in MANUAL_ONLY_STATUSES or current in MANUAL_ONLY_STATUSES:
        assert not allowed
    else:
        assert allowed


@pytest.mark.parametrize(
    ("proposed", "current", "status", "allowed"),
    [
        (None, 3, S.APPLIED, True),
        (2, None, S.INTERVIEWING, True),
        (3, 2, S.INTERVIEWING, True),
        (2, 2, S.INTERVIEWING, True),
        (1, 2, S.INTERVIEWING, False),
        (2, None, S.OFFER, False),
        (2, None, S.REJECTED, False),
        (2, None, ACCEPTED, False),
        (2, None, None, False),
    ],
)
def test_round_guard_only_rises_and_only_with_interview_mail(
    proposed, current, status, allowed
) -> None:
    assert automation_may_set_round(proposed, current, status) is allowed


# ------------------------------------------------------------------ rules


@pytest.mark.parametrize(
    ("words", "expected"),
    [
        ("a second round interview", 2),
        ("the third round of interviews", 3),
        ("a 2nd round interview", 2),
        ("a round 3 interview", 3),
        ("round two interviews", 2),
        ("the first round of interviews", 1),
    ],
)
def test_rules_read_an_explicit_round_from_an_interview_invitation(words, expected) -> None:
    decision = classify_message(_message(_invite(words)), [_candidate(S.APPLIED)])

    assert (decision.outcome, decision.status, decision.interview_round) == (
        "applied", S.INTERVIEWING, expected,
    )


def test_rules_raise_a_known_round() -> None:
    decision = classify_message(
        _message(_invite("a third round interview")), [_candidate(interview_round=2)]
    )

    assert (decision.outcome, decision.reason, decision.interview_round) == (
        "applied", "explicit_event", 3,
    )


def test_rules_never_lower_a_round() -> None:
    decision = classify_message(
        _message(_invite("a second round interview")), [_candidate(interview_round=3)]
    )

    assert (decision.outcome, decision.reason, decision.interview_round) == (
        "review_required", "round_regression", 2,
    )


def test_the_same_round_again_is_no_change() -> None:
    decision = classify_message(
        _message(_invite("a second round interview")), [_candidate(interview_round=2)]
    )

    assert (decision.outcome, decision.reason) == ("ignored", "no_change")


def test_an_invitation_without_a_round_number_leaves_the_round_alone() -> None:
    decision = classify_message(_message(_invite("interview")), [_candidate(S.APPLIED)])

    assert (decision.outcome, decision.status, decision.interview_round) == (
        "applied", S.INTERVIEWING, None,
    )


@pytest.mark.parametrize(
    "text",
    [
        _invite("the final round interview"),
        _invite("the next round of interviews"),
        f"Hi Sam,\n\nWe would like to talk about next steps for {ROLE} at {COMPANY}.",
    ],
)
def test_a_round_without_a_number_goes_to_review_and_is_never_inferred(text) -> None:
    decision = classify_message(_message(text), [_candidate(interview_round=2)])

    assert decision.outcome == "review_required"
    assert decision.interview_round is None


def test_a_hypothetical_round_is_ignored() -> None:
    text = (
        f"Hi Sam,\n\nIf you pass, we may invite you to a second round interview "
        f"for {ROLE} at {COMPANY}."
    )

    decision = classify_message(_message(text), [_candidate()])

    assert decision.outcome != "applied"
    assert decision.interview_round is None


def test_two_different_rounds_in_one_email_go_to_review() -> None:
    text = (
        f"Hi Sam,\n\n{COMPANY} invites you to a second round interview for {ROLE}. "
        f"{COMPANY} invites you to a third round interview for {ROLE}."
    )

    decision = classify_message(_message(text), [_candidate()])

    assert (decision.outcome, decision.reason) == ("review_required", "conflicting_stages")


@pytest.mark.parametrize("current", [S.OFFER, S.REJECTED, S.WITHDRAWN, ACCEPTED, DECLINED])
def test_a_round_invitation_after_interviews_ended_goes_to_review(current) -> None:
    decision = classify_message(
        _message(_invite("a second round interview")), [_candidate(current)]
    )

    assert (decision.outcome, decision.reason) == ("review_required", "status_regression")


# Every mail rules recognise, plus offer acceptance/decline confirmations.
RULE_MAIL = (
    f"Hi Sam,\n\nThank you for applying for {ROLE} at {COMPANY}.",
    f"Hi Sam,\n\n{COMPANY} invites you to complete an online assessment for {ROLE}.",
    _invite("interview"),
    _invite("a second round interview"),
    f"Hi Sam,\n\n{COMPANY} is pleased to offer you the {ROLE} position.",
    f"Hi Sam,\n\n{COMPANY} has decided not to move forward with your application for {ROLE}.",
    f"Hi Sam,\n\nThank you for accepting our offer for {ROLE} at {COMPANY}. Welcome aboard.",
    f"Hi Sam,\n\nWe have received your decision to decline our offer for {ROLE} at {COMPANY}.",
    f"Hi Sam,\n\nYou accepted the offer for {ROLE} at {COMPANY}; we look forward to it.",
)


@pytest.mark.parametrize("current", CURRENTS)
@pytest.mark.parametrize("text", RULE_MAIL)
def test_rules_never_set_or_leave_an_offer_outcome(current, text) -> None:
    decision = classify_message(_message(text), [_candidate(current)])

    assert decision.status not in MANUAL_ONLY_STATUSES
    if current in MANUAL_ONLY_STATUSES:
        assert decision.outcome != "applied"


# ------------------------------------------------------------------ AI extraction

ROUND_FIELDS = (
    "company", "role", "employment_type", "season", "year", "status", "requisition_id",
    "interview_round",
)


def _raw(**values) -> dict:
    """A full raw provider output; each value is (value, quote)."""
    out = {field: None for field in ROUND_FIELDS}
    evidence = {field: None for field in ROUND_FIELDS}
    for field, (value, quote) in values.items():
        out[field], evidence[field] = value, quote
    return {**out, "kind": "application_update", "evidence": evidence}


def _validate(text: str, **values):
    from app.services.ai_extraction import build_prompt, validate_extraction

    return validate_extraction(_raw(**values), build_prompt(_message(text), [_candidate()]))


def test_ai_keeps_a_round_the_email_names_for_an_interview() -> None:
    result = _validate(
        _invite("a second round interview"),
        status=("interviewing", "a second round interview"),
        interview_round=(2, "invites you to a second round interview"),
    )

    assert (result.status, result.interview_round) == (S.INTERVIEWING, 2)
    assert result.evidence["interview_round"] == "invites you to a second round interview"


@pytest.mark.parametrize(
    ("sentence", "quote"),
    [
        ("We would like to schedule your round 2 interview", "schedule your round 2 interview"),
        ("We will move you forward to the third round of interviews",
         "move you forward to the third round of interviews"),
    ],
)
def test_ai_keeps_other_invitation_shapes(sentence, quote) -> None:
    text = f"Hi Sam,\n\n{sentence} for {ROLE} at {COMPANY}. Please reply with your availability."

    result = _validate(
        text, status=("interviewing", "reply with your availability"),
        interview_round=(round_number(quote), quote),
    )

    assert result.interview_round == round_number(quote)


# Review finding (Fix round 1): a round quote must itself be an invitation.
@pytest.mark.parametrize(
    ("text", "quote"),
    [
        (
            (
                "We are now in the second round of applications. We would like to schedule "
                f"an interview for {ROLE} at {COMPANY}."
            ),
            "second round of applications",
        ),
        (
            (
                f"This is round 2 of hiring for another team. {COMPANY} invites you to "
                f"interview for {ROLE}."
            ),
            "round 2 of hiring",
        ),
        (
            (
                f"You completed the second round. {COMPANY} invites you to the final round "
                f"interview for {ROLE}."
            ),
            "completed the second round",
        ),
        (
            (
                f"Thanks for your second round interview last week. {COMPANY} invites you to "
                f"interview for {ROLE}."
            ),
            "second round interview",
        ),
        (
            (
                f"After your first interview, {COMPANY} invites you to a second round interview "
                f"for {ROLE}."
            ),
            "invites you to a second round interview",
        ),
    ],
)
def test_ai_round_from_a_quote_that_is_not_an_invitation_is_dropped(text, quote) -> None:
    result = _validate(
        f"Hi Sam,\n\n{text}",
        status=("interviewing", "interview for"),
        interview_round=(2, quote),
    )

    assert result.status == S.INTERVIEWING
    assert result.interview_round is None


@pytest.mark.parametrize(
    ("words", "expected"),
    [("1st", 1), ("2nd", 2), ("3rd", 3), ("4th", 4), ("11th", 11), ("12th", 12), ("13th", 13),
     ("21st", 21), ("22nd", 22), ("23rd", 23), ("20th", 20), ("2th", None), ("1nd", None),
     ("3st", None), ("11st", None), ("12nd", None)],
)
def test_ordinal_suffixes_must_match_their_number(words, expected) -> None:
    assert round_number(f"a {words} round interview") == expected


@pytest.mark.parametrize(
    ("words", "claimed", "quote"),
    [
        ("the final round interview", 3, "final round interview"),
        ("the next round of interviews", 2, "next round of interviews"),
        ("a second round interview", 3, "second round interview"),
        ("a second round interview", 2, "invites you to"),
    ],
)
def test_ai_round_without_matching_explicit_wording_is_dropped(words, claimed, quote) -> None:
    result = _validate(
        _invite(words),
        status=("interviewing", "reply with your availability"),
        interview_round=(claimed, quote),
    )

    assert result.status == S.INTERVIEWING
    assert result.interview_round is None


def test_ai_round_from_non_interview_mail_is_dropped() -> None:
    text = (
        f"Hi Sam,\n\nAfter the second round, {COMPANY} has decided not to move forward "
        f"with your application for {ROLE}."
    )

    result = _validate(
        text,
        status=("rejected", "decided not to move forward with your application"),
        interview_round=(2, "After the second round"),
    )

    assert result.status == S.REJECTED
    assert result.interview_round is None


def test_ai_hedged_round_is_dropped() -> None:
    text = f"Hi Sam,\n\nWe may invite you to a second round interview for {ROLE} at {COMPANY}."

    result = _validate(
        text,
        status=("interviewing", "invite you to a second round interview"),
        interview_round=(2, "We may invite you to a second round interview"),
    )

    assert result.interview_round is None


@pytest.mark.parametrize("bad", [0, 100, "2", 2.5, True])
def test_ai_round_outside_1_to_99_is_invalid_output(bad) -> None:
    from app.services.ai_extraction import InvalidExtraction

    with pytest.raises(InvalidExtraction):
        _validate(_invite("a second round interview"), interview_round=(bad, "second round"))


def test_ai_output_without_a_round_key_still_validates() -> None:
    from app.services.ai_extraction import build_prompt, validate_extraction

    raw = _raw(status=("interviewing", "interview for Perception Intern"))
    del raw["interview_round"], raw["evidence"]["interview_round"]

    result = validate_extraction(raw, build_prompt(_message(_invite("interview")), []))

    assert (result.status, result.interview_round) == (S.INTERVIEWING, None)


@pytest.mark.parametrize("outcome", sorted(MANUAL_ONLY_STATUSES))
def test_ai_naming_an_offer_outcome_is_invalid_output(outcome) -> None:
    from app.domain.ai import EXTRACTION_JSON_SCHEMA
    from app.services.ai_extraction import InvalidExtraction

    assert outcome.value not in EXTRACTION_JSON_SCHEMA["properties"]["status"]["enum"]
    text = f"Hi Sam,\n\nThank you for accepting our offer for {ROLE} at {COMPANY}."
    with pytest.raises(InvalidExtraction):
        _validate(text, status=(outcome.value, "accepting our offer"))


def test_schema_offers_an_optional_round() -> None:
    from app.domain.ai import EXTRACTION_JSON_SCHEMA
    from app.services.ai_extraction import SYSTEM_PROMPT

    schema = EXTRACTION_JSON_SCHEMA["properties"]["interview_round"]
    assert schema == {"type": ["integer", "null"], "minimum": 1, "maximum": 99}
    assert "interview_round" in EXTRACTION_JSON_SCHEMA["properties"]["evidence"]["properties"]
    assert "final or next round without a number is null" in SYSTEM_PROMPT


# ------------------------------------------------------------------ reconcile and auto-apply


def _extraction(status=S.INTERVIEWING, interview_round=None, **overrides):
    from app.domain.ai import ApplicationKind
    from app.services.ai_extraction import ValidatedExtraction

    values = {
        "company": COMPANY, "role": ROLE, "employment_type": None, "season": None,
        "year": None, "status": status, "requisition_id": None,
        "evidence": {"status": "invites you to"}, "status_in_subject_only": False,
        "kind": ApplicationKind.APPLICATION_UPDATE, "interview_round": interview_round,
    }
    values.update(overrides)
    return ValidatedExtraction(**values)


def _reconcile(extraction, candidate, rule_round=None, reason="unknown_stage"):
    from app.services.ai_reconcile import reconcile_extraction
    from app.services.email_rules import RuleDecision

    rule = RuleDecision(
        outcome="review_required", reason=reason, interview_round=rule_round,
        status=S.INTERVIEWING if rule_round else None,
    )
    return reconcile_extraction(rule, extraction, _message(_invite("x")), [candidate])


@pytest.mark.parametrize(
    ("current_round", "proposed", "outcome", "expected_round"),
    [
        (None, 2, "applied", 2),
        (2, 3, "applied", 3),
        (3, 2, "review_required", 2),
        (2, 2, "review_required", 2),
        (None, None, "review_required", None),
    ],
)
def test_reconcile_raises_rounds_only_upward(current_round, proposed, outcome, expected_round):
    result = _reconcile(_extraction(interview_round=proposed), _candidate(interview_round=current_round))

    assert (result.outcome, result.interview_round) == (outcome, expected_round)


def test_reconcile_sends_a_round_disagreement_to_review() -> None:
    result = _reconcile(
        _extraction(interview_round=3), _candidate(), rule_round=2,
        reason="ambiguous_application",
    )

    assert result.outcome == "review_required"


def _decide(extraction, candidate):
    from app.services.auto_apply import MessageRef, decide

    return decide(
        extraction, message_ref=MessageRef("msg-1", "thread-1", NOW), candidates=[candidate]
    )


@pytest.mark.parametrize(
    ("current_round", "proposed", "action", "reason", "fields"),
    [
        (None, 2, "update", "ai_update", {"interview_round": 2}),
        (2, 3, "update", "ai_update", {"interview_round": 3}),
        (2, 2, "ignore", "no_change", {}),
        (3, 2, "needs_look", "round_regression", {}),
    ],
)
def test_auto_apply_raises_rounds_only_upward(current_round, proposed, action, reason, fields):
    decision = _decide(_extraction(interview_round=proposed), _candidate(interview_round=current_round))

    assert (decision.action, decision.reason, decision.fields) == (action, reason, fields)


@pytest.mark.parametrize("status", [None, S.APPLIED, S.OFFER, S.REJECTED])
def test_auto_apply_refuses_a_stored_round_without_interview_mail(status) -> None:
    decision = _decide(_extraction(status, interview_round=2), _candidate())

    assert (decision.action, decision.reason) == ("needs_look", "round_regression")


def test_auto_apply_creates_a_row_with_the_round_the_email_names() -> None:
    other = _candidate()
    other = ApplicationCandidate(
        application=other.application.model_copy(update={"company": "Halcyon Bio"}),
    )

    decision = _decide(_extraction(interview_round=2), other)

    assert decision.action == "create"
    assert decision.fields["interview_round"] == 2
    assert decision.fields["status"] is S.INTERVIEWING


# ------------------------------------------------------------------ the writes

OWNER = "owner-a"


@pytest.fixture
def env():
    from moto import mock_aws

    from tests.ai_support import Env

    with mock_aws():
        environment = Env()
        environment.connect(OWNER, ai=False)
        yield environment


def _row(env, status=S.INTERVIEWING, interview_round=None, owner=OWNER, application_id="app-1"):
    from app.domain.applications import ApplicationCreate

    return env.applications.create(
        owner_id=owner,
        payload=ApplicationCreate(
            company=COMPANY, role=ROLE, status=status, interview_round=interview_round
        ),
        application_id=application_id, event_id=f"create-{owner}-{application_id}",
        occurred_at=NOW - timedelta(days=5),
    )


def _rule_decision(status=S.INTERVIEWING, interview_round=None, origin="rules"):
    from app.services.email_rules import AiCall, RuleDecision

    decision = RuleDecision(
        outcome="applied", reason="explicit_event", application_id="app-1",
        status=status, interview_round=interview_round,
        evidence="invites you to a second round interview",
    )
    if origin == "ai":
        from dataclasses import replace

        decision = replace(
            decision, origin="ai", reason="ai_extraction", rule_reason="unknown_stage",
            ai_proposal=_extraction(interview_round=interview_round),
            ai_call=AiCall("openai", "synthetic-model", 1, decision),
        )
    return decision


def _record(env, decision):
    return env.emails(OWNER).record(
        owner_id=OWNER, message=_message(_invite("a second round interview")),
        decision=decision, application_version=1,
    )


def _events(env, owner=OWNER):
    return env.applications.list_events(owner_id=owner, application_id="app-1")


def test_rules_round_change_is_an_audit_event_with_origin_rules(env) -> None:
    _row(env)

    stored = _record(env, _rule_decision(interview_round=2))

    assert stored.outcome == "applied"
    application = env.applications.get(owner_id=OWNER, application_id="app-1")
    assert (application.status, application.interview_round) == (S.INTERVIEWING, 2)
    event = _events(env)[-1]
    assert event.origin.value == "rules"
    assert event.changes["interview_round"].model_dump() == {"before": None, "after": 2}


def test_ai_round_change_is_an_audit_event_with_origin_ai(env) -> None:
    from app.domain.ai import AiProvider
    from tests.ai_support import TOKEN

    env.ai.save(OWNER, AiProvider.OPENAI, TOKEN, "1234", True, NOW)
    _row(env, interview_round=1)

    stored = _record(env, _rule_decision(interview_round=3, origin="ai"))

    assert stored.outcome == "applied"
    event = _events(env)[-1]
    assert event.origin.value == "ai"
    assert event.changes["interview_round"].model_dump() == {"before": 1, "after": 3}


def test_record_refuses_a_lower_round(env) -> None:
    _row(env, interview_round=3)

    stored = _record(env, _rule_decision(interview_round=2))

    assert (stored.outcome, stored.reason) == ("review_required", "round_regression")
    assert env.applications.get(owner_id=OWNER, application_id="app-1").interview_round == 3
    assert env.event("msg-1")["proposed_interview_round"] == 2


def _execute(env, decision, extraction=None, version=1):
    from app.services.auto_apply import MessageRef

    return env.emails(OWNER).execute(
        OWNER, message=MessageRef("msg-1", "thread-1", NOW), subject="Next steps",
        sender="recruiting@northwind.example", decision=decision,
        extraction=extraction or _extraction(interview_round=decision.fields.get("interview_round")),
        application_version=version,
        new_application_id="app-new" if decision.action == "create" else None,
        occurred_at=NOW,
    )


def test_auto_apply_round_change_is_an_audit_event_with_origin_ai(env) -> None:
    from app.services.auto_apply import AutoDecision

    _row(env, interview_round=2)

    stored = _execute(env, AutoDecision("update", "ai_update", "app-1", {"interview_round": 3}))

    assert stored.outcome == "applied"
    assert env.applications.get(owner_id=OWNER, application_id="app-1").interview_round == 3
    event = _events(env)[-1]
    assert event.origin.value == "ai"
    assert event.changes["interview_round"].model_dump() == {"before": 2, "after": 3}


def test_execute_refuses_a_lower_round(env) -> None:
    from app.services.auto_apply import AutoDecision

    _row(env, interview_round=3)

    stored = _execute(env, AutoDecision("update", "ai_update", "app-1", {"interview_round": 2}))

    assert (stored.outcome, stored.reason) == ("review_required", "needs_look")
    assert env.event("msg-1")["rule_reason"] == "round_regression"
    assert env.applications.get(owner_id=OWNER, application_id="app-1").interview_round == 3


def test_a_legacy_row_without_the_round_attribute_takes_a_round(env) -> None:
    from app.services.auto_apply import AutoDecision

    _row(env)
    env.client.update_item(
        TableName="Applications", UpdateExpression="REMOVE interview_round",
        Key={"owner_id": {"S": OWNER}, "application_id": {"S": "app-1"}},
    )

    stored = _execute(env, AutoDecision("update", "ai_update", "app-1", {"interview_round": 2}))

    assert stored.outcome == "applied"
    assert env.applications.get(owner_id=OWNER, application_id="app-1").interview_round == 2


# ------------------------------------------------------------------ review accept


def _review_repository(env):
    from app.repositories.dynamodb_reviews import DynamoReviewRepository

    return DynamoReviewRepository(
        client=env.client, applications_table="Applications", events_table="Events",
    )


def _accept(env, version=1):
    from app.domain.reviews import ReviewResolution

    return _review_repository(env).resolve(
        owner_id=OWNER, message_id="msg-1",
        resolution=ReviewResolution(
            action="accept", expected_version=version, expected_review_version=0
        ),
        occurred_at=NOW + timedelta(hours=1),
    )


def test_accepting_a_round_review_sets_the_round_as_the_owner(env) -> None:
    _row(env, interview_round=3)
    _record(env, _rule_decision(interview_round=2))

    review = _review_repository(env).list_pending(owner_id=OWNER, limit=10, cursor=None).items[0]
    assert review.proposed_interview_round == 2
    _accept(env)

    application = env.applications.get(owner_id=OWNER, application_id="app-1")
    assert application.interview_round == 2
    event = _events(env)[-1]
    assert event.origin.value == "user"
    assert event.changes["interview_round"].model_dump() == {"before": 3, "after": 2}


@pytest.mark.parametrize("outcome", sorted(MANUAL_ONLY_STATUSES))
def test_accept_refuses_a_stored_proposal_naming_an_offer_outcome(env, outcome) -> None:
    from app.repositories.dynamodb_reviews import InvalidReviewResolution

    _row(env, S.OFFER)
    _record(env, _rule_decision(S.OFFER, None))  # no change -> nothing pending
    env.client.put_item(TableName="Events", Item={
        "owner_id": {"S": OWNER}, "event_id": {"S": "gmail#msg-1"},
        "source_message_id": {"S": "msg-1"}, "outcome": {"S": "review_required"},
        "reason": {"S": "status_regression"}, "application_id": {"S": "app-1"},
        "proposed_status": {"S": outcome.value},
    })

    with pytest.raises(InvalidReviewResolution):
        _accept(env)
    assert env.applications.get(owner_id=OWNER, application_id="app-1").status is S.OFFER


@pytest.mark.parametrize("outcome", sorted(MANUAL_ONLY_STATUSES))
def test_owner_can_still_accept_a_proposal_that_moves_a_row_off_an_outcome(env, outcome) -> None:
    """Automation sends mail after an outcome to review; the owner decides there."""
    _row(env, outcome)
    stored = _record(env, _rule_decision(S.REJECTED))
    assert (stored.outcome, stored.reason) == ("review_required", "status_regression")

    _accept(env)

    assert env.applications.get(owner_id=OWNER, application_id="app-1").status is S.REJECTED


# ------------------------------------------------------------------ every source x status x proposal
# Proposals are fed past validation (as a tampered stored plan or review item
# would be) so each later guard is exercised on its own.


@pytest.mark.parametrize("current", CURRENTS)
def test_reconcile_never_proposes_or_leaves_an_offer_outcome(current) -> None:
    for proposed in CURRENTS:
        for reason in ("unknown_stage", "ambiguous_application"):
            result = _reconcile(
                _extraction(proposed), _candidate(current), reason=reason
            )
            assert result.status not in MANUAL_ONLY_STATUSES, (current, proposed)
            if current in MANUAL_ONLY_STATUSES or proposed in MANUAL_ONLY_STATUSES:
                assert result.outcome != "applied", (current, proposed)


@pytest.mark.parametrize("current", CURRENTS)
def test_auto_apply_never_writes_or_leaves_an_offer_outcome(current) -> None:
    for proposed in CURRENTS:
        matched = _decide(_extraction(proposed), _candidate(current))
        unmatched = _decide(
            _extraction(proposed, company="Halcyon Bio"), _candidate(current)
        )
        for decision in (matched, unmatched):
            assert decision.fields.get("status") not in MANUAL_ONLY_STATUSES, (
                current, proposed, decision,
            )
        if current in MANUAL_ONLY_STATUSES:
            assert "status" not in matched.fields, (current, proposed, matched)


@pytest.mark.parametrize("current", list(ApplicationStatus))
def test_email_writes_never_write_or_leave_an_offer_outcome(env, current) -> None:
    from app.services.auto_apply import AutoDecision

    for index, proposed in enumerate(ApplicationStatus):
        rules_id, auto_id = f"rules-{index}", f"auto-{index}"
        _row(env, current, application_id=rules_id)
        _row(env, current, application_id=auto_id)
        decision = _rule_decision(proposed)
        env.emails(OWNER).record(
            owner_id=OWNER,
            message=ParsedGmailMessage(
                message_id=f"m-{rules_id}", thread_id="thread-1", received_at=NOW,
                subject="Next steps", sender="recruiting@northwind.example", text="x",
            ),
            decision=type(decision)(**{**decision.__dict__, "application_id": rules_id}),
            application_version=1,
        )
        from app.services.auto_apply import MessageRef

        env.emails(OWNER).execute(
            OWNER, message=MessageRef(f"m-{auto_id}", "thread-1", NOW), subject="s",
            sender="recruiting@northwind.example",
            decision=AutoDecision("update", "ai_update", auto_id, {"status": proposed}),
            extraction=_extraction(proposed), application_version=1,
            new_application_id=None, occurred_at=NOW,
        )
        for application_id in (rules_id, auto_id):
            after = env.applications.get(owner_id=OWNER, application_id=application_id)
            if current in MANUAL_ONLY_STATUSES or proposed in MANUAL_ONLY_STATUSES:
                assert after.status is current, (application_id, current, proposed)
            else:
                assert after.status is proposed, (application_id, current, proposed)
    pending = _review_repository(env).list_pending(owner_id=OWNER, limit=100, cursor=None)
    assert all(item.proposed_status not in MANUAL_ONLY_STATUSES for item in pending.items)


@pytest.mark.parametrize("outcome", sorted(MANUAL_ONLY_STATUSES))
def test_execute_refuses_to_create_a_row_at_an_offer_outcome(env, outcome) -> None:
    from app.repositories.dynamodb_email import InvalidCreateDecision
    from app.services.auto_apply import AutoDecision

    with pytest.raises(InvalidCreateDecision):
        _execute(
            env,
            AutoDecision("create", "ai_create", None, {"company": COMPANY, "status": outcome}),
            extraction=_extraction(outcome),
        )
    assert env.applications.list(owner_id=OWNER, limit=10, cursor=None).items == []


@pytest.mark.parametrize("outcome", sorted(MANUAL_ONLY_STATUSES))
def test_plan_apply_never_writes_an_offer_outcome_from_a_stored_plan(env, outcome) -> None:
    from app.repositories.dynamodb_auto_apply import DynamoAutoApplySettings
    from app.services.plan_apply import apply_plan_page
    from tests.plan_support import put_plan

    _row(env, S.OFFER)
    put_plan(env.client, OWNER, "plan-1", 1, company=COMPANY, role=ROLE, status=outcome.value,
             thread="thread-1")
    put_plan(env.client, OWNER, "plan-2", 2, company="Halcyon Bio", status=outcome.value)

    settings = DynamoAutoApplySettings(client=env.client, users_table="Users")
    settings.set_mode(OWNER, "on")

    apply_plan_page(
        OWNER, emails=env.emails(OWNER), applications=env.applications, settings=settings,
        publisher=None, queue_url="", clock=lambda: NOW,
    )

    rows = env.applications.list(owner_id=OWNER, limit=10, cursor=None).items
    assert [(row.application_id, row.status) for row in rows] == [("app-1", S.OFFER)]
    for message_id in ("plan-1", "plan-2"):
        item = env.event(message_id)
        assert (item["outcome"], item.get("rule_reason")) == ("review_required", "status_regression")
        assert "proposed_status" not in item
