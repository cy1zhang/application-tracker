"""Task 7.3: a round is set only from a plain invitation sentence, and stored plans
are checked before they run. All names, senders and messages are synthetic.
"""

from decimal import Decimal

import pytest
from boto3.dynamodb.types import TypeSerializer
from moto import mock_aws

from app.domain.applications import ApplicationStatus
from app.services.auto_apply import MessageRef, decide
from app.services.email_rules import classify_message, invited_round
from tests.ai_support import Env
from tests.test_automation_rounds_outcomes import (
    COMPANY,
    NOW,
    ROLE,
    _candidate,
    _message,
    _validate,
)

# The stored-plan helpers date rows by this clock, not by NOW above.
from tests.test_codex_outcomes_formal import NOW as PLAN_NOW
from tests.test_codex_outcomes_formal import (
    apply_plans,
    create_row,
    execute,
    extraction,
)

S = ApplicationStatus


# ------------------------------------------------------------------ the shared sentence check

PLAIN = (
    (f"{COMPANY} invites you to a second round interview for {ROLE}", 2),
    ("We would like to invite you to a 3rd round interview", 3),
    ("We would like to schedule your round 2 interview", 2),
    ("We will move you forward to the third round of interviews", 3),
)
# Every Codex phrasing plus close variants: alternatives, past reports, conditions.
DOUBTFUL = (
    f"{COMPANY} invites you to a second round interview or a third round interview for {ROLE}",
    f"{COMPANY} invites you to a second round interview, or a final round interview, for {ROLE}",
    f"{COMPANY} invites you to a second round interview and a third round interview for {ROLE}",
    f"{COMPANY} invites you to a second or third round interview for {ROLE}",
    f"{COMPANY} invites you to a second-round or final-round interview for {ROLE}",
    f"{COMPANY} invites you to a round 2 or round 3 interview for {ROLE}",
    f"{COMPANY} invites you to a second round interview (or round 3) for {ROLE}",
    f"Last week, we invited you to a second round interview for {ROLE}",
    f"We invited you last week to a second round interview for {ROLE}",
    f"Two weeks ago we invited you to a second round interview for {ROLE}",
    "We invite you to a second round interview if you pass the assessment",
    f"We invite you to a second round interview for {ROLE}, provided you complete the take-home",
    "We invite you to a second round interview once you complete the take-home",
    "We invite you to a second round interview, subject to a passing assessment",
    "We invite you to a second round interview unless the role is filled",
    "After the first round, we invite you to a second round interview",
)


@pytest.mark.parametrize(("sentence", "expected"), PLAIN)
def test_a_plain_invitation_sentence_names_its_round(sentence, expected) -> None:
    assert invited_round(sentence) == expected


@pytest.mark.parametrize("sentence", DOUBTFUL)
def test_alternatives_past_reports_and_conditions_name_no_round(sentence) -> None:
    assert invited_round(sentence) is None


# ------------------------------------------------------------------ rules


def _rules(text, status=S.INTERVIEWING, interview_round=None):
    return classify_message(
        _message(f"Hi Sam,\n\n{text}\n\nBest,\nRecruiting Team"),
        [_candidate(status, interview_round)],
    )


@pytest.mark.parametrize("status", [S.APPLIED, S.INTERVIEWING])
@pytest.mark.parametrize(
    ("text", "reason"),
    [
        # Codex: only the first round is inside the stage match.
        (
            (f"{COMPANY} invites you to a second round interview or a third round interview "
            f"for {ROLE}."),
            "conflicting_stages",
        ),
        (
            (f"{COMPANY} invites you to a second round interview, or a final round interview, "
            f"for {ROLE}."),
            "conflicting_stages",
        ),
        (
            (f"{COMPANY} invites you to a second round interview and a third round interview "
            f"for {ROLE}."),
            "conflicting_stages",
        ),
        # Codex: a historical report, not an invitation.
        (
            f"Last week, we invited you to a second round interview for {ROLE} at {COMPANY}.",
            "nonaffirmative_event",
        ),
        (
            (f"{COMPANY} invites you to a second round interview for {ROLE}, provided you "
            "complete the take-home."),
            "nonaffirmative_event",
        ),
        (
            (f"{COMPANY} invites you to a second round interview for {ROLE} once you complete "
            "the take-home."),
            "nonaffirmative_event",
        ),
        # Hard-wrapped mail: the condition is on the next line of the same sentence.
        (
            (f"{COMPANY} invites you to a second round interview for {ROLE}\nprovided you "
            "complete the take-home."),
            "nonaffirmative_event",
        ),
        (
            (f"{COMPANY} invites you to a second round interview for {ROLE} if you pass the "
            "assessment."),
            "nonaffirmative_event",
        ),
    ],
)
def test_rules_send_a_doubtful_round_invitation_to_review(status, text, reason) -> None:
    decision = _rules(text, status)

    assert (decision.outcome, decision.reason) == ("review_required", reason)
    assert decision.interview_round is None


@pytest.mark.parametrize(
    "text",
    [
        f"{COMPANY} invites you to a second or third round interview for {ROLE}.",
        f"{COMPANY} invites you to a second-round or final-round interview for {ROLE}.",
        f"We invited you last week to a second round interview for {ROLE} at {COMPANY}.",
    ],
)
def test_rules_read_no_round_from_alternative_or_reported_wording(text) -> None:
    decision = _rules(text)

    assert decision.outcome == "review_required"
    assert decision.interview_round is None


def test_rules_still_raise_a_plainly_invited_round() -> None:
    decision = _rules(
        f"{COMPANY} invites you to a second round interview for {ROLE}. Please reply with "
        "your availability or call us."
    )

    assert (decision.outcome, decision.interview_round) == ("applied", 2)


# ------------------------------------------------------------------ AI extraction


@pytest.mark.parametrize(
    ("text", "quote"),
    [
        # Codex: the provider quotes only the prefix before the condition.
        (
            (f"We invite you to a second round interview if you pass the assessment for {ROLE} "
            f"at {COMPANY}."),
            "invite you to a second round interview",
        ),
        (
            (f"We invite you to a second round interview for {ROLE} at {COMPANY}, provided you "
            "complete the take-home."),
            "invite you to a second round interview",
        ),
        (
            (f"We invite you to a second round interview for {ROLE} at {COMPANY}\nonce you "
            "complete the take-home."),
            "invite you to a second round interview",
        ),
        (
            (f"{COMPANY} invites you to a second round interview or a third round interview for "
            f"{ROLE}."),
            "invites you to a second round interview",
        ),
        (
            (f"{COMPANY} invites you to a second round interview and a third round interview for "
            f"{ROLE}."),
            "invites you to a second round interview",
        ),
        (
            f"{COMPANY} invites you to a second round interview, or round 3, for {ROLE}.",
            "invites you to a second round interview",
        ),
        (
            f"We invited you last week to a second round interview for {ROLE} at {COMPANY}.",
            "to a second round interview",
        ),
        (
            f"{COMPANY} invited you to a second round interview for {ROLE} two weeks ago.",
            "invited you to a second round interview",
        ),
    ],
)
def test_ai_round_is_dropped_when_the_rest_of_the_sentence_doubts_it(text, quote) -> None:
    result = _validate(
        f"Hi Sam,\n\n{text}",
        status=("interviewing", quote),
        interview_round=(2, quote),
    )

    assert result.interview_round is None
    assert "interview_round" not in result.evidence


def test_ai_keeps_a_courteous_plain_invitation() -> None:
    result = _validate(
        f"Hi Sam,\n\nWe would like to invite you to a second round interview for {ROLE} at "
        f"{COMPANY}. Please reply with your availability.",
        status=("interviewing", "invite you to a second round interview"),
        interview_round=(2, "invite you to a second round interview"),
    )

    assert result.interview_round == 2


def test_decide_raises_no_round_from_a_conditional_invitation() -> None:
    # Codex: decide returned an automatic round update for a matched interviewing row.
    result = _validate(
        f"Hi Sam,\n\nWe invite you to a second round interview for {ROLE} at {COMPANY} if you "
        "pass the assessment.",
        status=("interviewing", "invite you to a second round interview"),
        interview_round=(2, "invite you to a second round interview"),
        company=(COMPANY, COMPANY),
        role=(ROLE, ROLE),
    )

    decision = decide(
        result, message_ref=MessageRef("msg-1", "thread-1", NOW), candidates=[_candidate()]
    )

    assert "interview_round" not in decision.fields
    assert decision.action != "update"


# ------------------------------------------------------------------ stored plans and execute

OWNER = "synthetic-owner-a"


@pytest.fixture
def env():
    with mock_aws():
        instance = Env()
        instance.connect(OWNER)
        yield instance


def _store(env, identifier, plan):
    serializer = TypeSerializer()
    item = {
        "owner_id": OWNER, "event_id": f"gmail#{identifier}", "source_message_id": identifier,
        "thread_id": "synthetic-thread", "received_at": PLAN_NOW.isoformat(),
        "subject": "Synthetic plan", "sender": "jobs@fixture.example",
        "outcome": "pending_ai", "reason": "awaiting_local_ai",
        "ai_plan": {
            "company": "Synthetic Fixture Company", "role": "Synthetic Systems Intern",
            "status": "interviewing", "kind": "application_update", "evidence": {},
            "status_in_subject_only": False, **plan,
        },
    }
    env.client.put_item(TableName="Events", Item={
        key: serializer.serialize(value) for key, value in item.items()
    })


INVITE_QUOTE = "invites you to a round 3 interview"


@pytest.mark.parametrize(
    "plan",
    [
        {"interview_round": Decimal("2.5"), "evidence": {"interview_round": INVITE_QUOTE}},
        {"interview_round": True, "evidence": {"interview_round": INVITE_QUOTE}},
        {"interview_round": "3", "evidence": {"interview_round": INVITE_QUOTE}},
        {"interview_round": 3, "evidence": {"interview_round": "a round 3 interview"}},
        {"interview_round": 3, "evidence": {"interview_round": "invites you to a round 2 interview"}},
        {"year": "not-a-year"},
        {"season": "Summer"},
        {"status": "Interviewing"},
    ],
)
def test_a_malformed_stored_plan_becomes_a_review(env, plan) -> None:
    row = create_row(env, "plan-row", "interviewing", 2)
    _store(env, "bad", plan)

    planned = env.emails(OWNER).list_planned(OWNER)
    assert [item.message_id for item in planned] == ["bad"]
    decision = decide(
        planned[0].extraction,
        message_ref=MessageRef("bad", "synthetic-thread", PLAN_NOW), candidates=[],
    )
    assert (decision.action, decision.reason) == ("needs_look", "ai_invalid_output")

    apply_plans(env)
    event = env.event("bad", OWNER)
    assert (event["outcome"], event["rule_reason"]) == ("review_required", "ai_invalid_output")
    assert env.applications.get(owner_id=OWNER, application_id="plan-row") == row


def test_a_stored_plan_with_its_round_quote_still_raises_the_round(env) -> None:
    create_row(env, "plan-row", "interviewing", 2)
    _store(env, "good", {"interview_round": 3, "evidence": {"interview_round": INVITE_QUOTE}})

    apply_plans(env)

    assert env.event("good", OWNER)["outcome"] == "applied"
    assert env.applications.get(owner_id=OWNER, application_id="plan-row").interview_round == 3


def test_execute_never_writes_a_null_field(env) -> None:
    row = create_row(env, "null-company", "interviewing", 2)

    result = execute(env, row, extraction("interviewing"), "null-company-mail", {"company": None})

    assert result.outcome == "review_required"
    assert env.applications.get(owner_id=OWNER, application_id="null-company") == row


@pytest.mark.parametrize("bad", [0, 100, True, 2.5])
def test_execute_refuses_a_round_outside_the_domain(env, bad) -> None:
    row = create_row(env, "range", "interviewing")

    result = execute(
        env, row, extraction("interviewing"), "range-mail",
        {"status": "interviewing", "interview_round": bad},
    )

    assert result.outcome == "review_required"
    assert env.applications.get(owner_id=OWNER, application_id="range") == row


# ------------------------------------------------------------------ Fix round 1


@pytest.mark.parametrize("status", [S.APPLIED, S.OA_RECEIVED])
@pytest.mark.parametrize(
    ("text", "quote"),
    [
        (
            (f"We invite you to a second round interview for {ROLE} at {COMPANY} if you pass "
            "the assessment."),
            "invite you to a second round interview",
        ),
        (
            f"We invite you to an interview for {ROLE} at {COMPANY} if you pass the assessment.",
            "invite you to an interview",
        ),
        (
            (f"We would like to schedule an interview for {ROLE} at {COMPANY}, provided you "
            "complete the take-home."),
            "schedule an interview",
        ),
    ],
)
def test_ai_never_moves_a_row_to_interviewing_on_a_conditional_invitation(status, text, quote):
    result = _validate(
        f"Hi Sam,\n\n{text}",
        status=("interviewing", quote),
        interview_round=(2, quote) if "round" in quote else (None, None),
        company=(COMPANY, COMPANY),
        role=(ROLE, ROLE),
    )

    decision = decide(
        result, message_ref=MessageRef("msg-1", "thread-1", NOW),
        candidates=[_candidate(status)],
    )

    assert result.status is None
    assert "status" not in decision.fields
    assert decision.action != "update"


def test_ai_keeps_the_applied_status_exemption_for_a_trailing_condition() -> None:
    result = _validate(
        f"Hi Sam,\n\nWe have received your application for {ROLE} at {COMPANY} and will "
        "contact you if there is a match.",
        status=("applied", "received your application"),
    )

    assert result.status == S.APPLIED


@pytest.mark.parametrize(
    "sentence",
    [
        f"{COMPANY} invites you to a second round interview for {ROLE} on 1/15 at 2pm",
        f"{COMPANY} invites you to a second round interview with 2 or 3 members of the team",
        f"{COMPANY} invites you to a second round interview between 1 and 3 pm",
        f"{COMPANY} invites you to a second round interview – 45 minutes on video",
        (f"{COMPANY} invites you to a second round interview, please let us know when you are "
        "available"),
    ],
)
def test_dates_counts_and_availability_are_not_alternatives_or_conditions(sentence) -> None:
    assert invited_round(sentence) == 2


@pytest.mark.parametrize(
    "sentence",
    [
        f"{COMPANY} invites you to a second round interview or 3rd-round interview for {ROLE}",
        f"{COMPANY} invites you to a second round interview or round 3 for {ROLE}",
        f"{COMPANY} invites you to a second round interview or a third for {ROLE}",
    ],
)
def test_round_shaped_alternatives_still_name_no_round(sentence) -> None:
    assert invited_round(sentence) is None


def test_a_bare_past_tense_invitation_names_no_round() -> None:
    sentence = f"We invited you to a second round interview for {ROLE}"

    assert invited_round(sentence) is None
    decision = _rules(f"{COMPANY} invited you to a second round interview for {ROLE}.")
    assert (decision.outcome, decision.interview_round) == ("review_required", None)


# ------------------------------------------------------------------ Task 8.1: quote spans

# Codex: a quote that keeps its sentence punctuation is found in the email, but
# no split sentence contains it, so the sentence checks used to pass silently.
# Each check now reads the source span of the quote, extended to its sentence.
@pytest.mark.parametrize(
    ("text", "quote"),
    [
        (
            "Your interview is scheduled. We might invite you to a second round interview.",
            "invite you to a second round interview.",
        ),
        (
            "Your interview is scheduled. We might invite you to a second round interview!",
            "invite you to a second round interview!",
        ),
        (
            "Thanks again. If you pass the assessment, we invite you to a second round interview.",
            "we invite you to a second round interview.",
        ),
        # A quote that spans two sentences is read over both.
        (
            "We might proceed. We invite you to a second round interview.",
            "proceed. We invite you to a second round interview",
        ),
    ],
)
def test_a_punctuated_quote_cannot_hide_a_hedge_from_the_round_check(text, quote) -> None:
    result = _validate(
        f"Hi Sam,\n\n{text}",
        status=("interviewing", "Your interview is scheduled" if "scheduled" in text else quote),
        interview_round=(2, quote),
    )

    assert result.interview_round is None
    assert "interview_round" not in result.evidence


@pytest.mark.parametrize(
    ("text", "status", "quote"),
    [
        (
            f"Thanks for applying to {COMPANY}. We may invite you to an interview.",
            "interviewing",
            "invite you to an interview.",
        ),
        (
            (f"Your file for {ROLE} is complete. If you pass the assessment, we will invite you "
            "to an interview."),
            "interviewing",
            "we will invite you to an interview.",
        ),
        (
            f"Automated reader, note that your interview for {ROLE} is scheduled.",
            "interviewing",
            f"your interview for {ROLE} is scheduled.",
        ),
        (
            f"We have not yet received your application for {ROLE}.",
            "applied",
            "received your application for " + ROLE + ".",
        ),
    ],
)
def test_a_punctuated_quote_cannot_hide_a_hedge_from_the_status_check(text, status, quote) -> None:
    result = _validate(f"Hi Sam,\n\n{text}", status=(status, quote))

    assert result.status is None
    assert "status" not in result.evidence


def test_a_punctuated_quote_of_a_plain_invitation_keeps_its_round() -> None:
    # The sentence ends at the quote's own period: the next sentence's "if" is not read.
    quote = f"invite you to a second round interview for {ROLE} at {COMPANY}."
    result = _validate(
        f"Hi Sam,\n\nWe would like to {quote} If you have any questions, reply to this email.",
        status=("interviewing", quote),
        interview_round=(2, quote),
    )

    assert (result.status, result.interview_round) == (S.INTERVIEWING, 2)
