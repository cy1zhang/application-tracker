"""Finite round lattices, independent flow oracles, and authenticated owner checks.

5 current rounds x 6 proposed rounds x 3 sources x 9 current statuses.
Journey: 1,333 histories of length 0..2 over 36 status/round states x 5
current-round corrections, then seeded mixed populations (seeds below).
"""

import random
from collections import Counter
from dataclasses import replace
from datetime import date, timedelta
from itertools import product

import pytest
from fastapi.testclient import TestClient
from moto import mock_aws

from app.api.dependencies import get_application_repository, get_current_subject
from app.api.journey import get_now
from app.domain.applications import (
    ApplicationEvent,
    ApplicationPatch,
    ApplicationStatus,
    EventOrigin,
    EventType,
    FieldChange,
    automation_may_set_round,
)
from app.main import app
from app.repositories.applications import InvalidInterviewRound
from app.services.ai_extraction import build_prompt, validate_extraction
from app.services.ai_reconcile import reconcile_extraction
from app.services.auto_apply import MessageRef, decide
from app.services.email_rules import AiCall, RuleDecision, classify_message
from app.services.journey import JourneyFilters, build_journey
from tests.ai_support import Env
from tests.test_codex_outcomes_formal import (
    COMPANY,
    NOW,
    OUTCOMES,
    OWNER,
    ROLE,
    STATUSES,
    apply_plans,
    candidate,
    create_row,
    execute,
    extraction,
    message,
    raw_output,
    store_plan,
)

ROUNDS = (None, 1, 2, 3, 4)
PROPOSALS = (None, 1, 2, 3, 4, 5)
LATER = {"interviewing", "offer", "offer_accepted", "offer_declined", "rejected", "withdrawn"}
NON_INVITATIONS = (
    "second round of applications", "round-trip", "2nd of May",
    "after your second round", "final round", "next round",
)
SEEDS = (17, 613, 20261208)


@pytest.fixture
def env():
    with mock_aws():
        instance = Env()
        instance.connect(OWNER)
        yield instance


def invitation(proposed):
    words = "interview" if proposed is None else f"a round {proposed} interview"
    return f"{COMPANY} invites you to {words} for {ROLE}."


def test_round_guard_complete_lattice():
    for current, proposed, status in product(ROUNDS, PROPOSALS, STATUSES):
        allowed = proposed is None or (
            status == "interviewing" and (current is None or proposed >= current)
        )
        assert automation_may_set_round(proposed, current, status) == allowed


@pytest.mark.parametrize("status", STATUSES)
def test_evidenced_rules_ai_reconcile_and_decide_round_lattice(status):
    writes = Counter()
    for current, proposed in product(ROUNDS, PROPOSALS):
        item = candidate(status, current)
        mail = message(invitation(proposed))
        rule = classify_message(mail, [item])
        validated = validate_extraction(
            raw_output("interviewing", proposed, quote=mail.text), build_prompt(mail, [item]),
        )
        assert validated.interview_round == proposed
        assert validated.status == "interviewing"
        reconciled = reconcile_extraction(
            RuleDecision(outcome="review_required", reason="unknown_stage"),
            validated, mail, [item],
        )
        auto = decide(validated, message_ref=MessageRef("m", "synthetic-thread", NOW),
                      candidates=[item])
        for source, decision in (("rules", rule), ("ai", reconciled)):
            if decision.outcome == "applied":
                writes[source] += 1
                assert status not in OUTCOMES
                assert decision.status == "interviewing"
                assert proposed is None or current is None or proposed >= current
                assert decision.interview_round == proposed
            elif proposed is not None and current is not None and proposed < current:
                assert decision.outcome == "review_required"
        if "interview_round" in auto.fields:
            writes["decide"] += 1
            assert auto.fields["interview_round"] == proposed
            assert proposed is not None and (current is None or proposed > current)
            assert status not in OUTCOMES
    if status in (None, "applied", "oa_received", "interviewing"):
        assert all(writes[source] > 0 for source in ("rules", "ai", "decide"))


@pytest.mark.parametrize("status", STATUSES)
@pytest.mark.parametrize("source", ("rules", "ai", "user"))
def test_persisted_round_lattice_for_every_source(env, status, source):
    for index, (current, proposed) in enumerate(product(ROUNDS, PROPOSALS)):
        identifier = f"round-{index}"
        row = create_row(env, identifier, status, current)
        if source == "user":
            patch = ApplicationPatch(expected_version=row.version, interview_round=proposed)
            assert patch.round_allowed_at(status) == (proposed is None or status in LATER)
            if proposed is not None and status not in LATER:
                with pytest.raises(InvalidInterviewRound):
                    env.applications.update(owner_id=OWNER, application_id=identifier,
                                            patch=patch, event_id=f"edit-{index}", occurred_at=NOW)
                assert env.applications.get(owner_id=OWNER, application_id=identifier) == row
                continue
            after = env.applications.update(
                owner_id=OWNER, application_id=identifier, patch=patch,
                event_id=f"edit-{index}", occurred_at=NOW,
            )
            assert after.interview_round == proposed
            assert after.status == status
            continue
        decision = RuleDecision(
            outcome="applied", reason="explicit_event", application_id=identifier,
            status=ApplicationStatus.INTERVIEWING, interview_round=proposed, origin=source,
            evidence=invitation(proposed),
        )
        if source == "ai":
            decision = replace(decision, ai_proposal=extraction("interviewing", proposed),
                               ai_call=AiCall("openai", "synthetic-model", 1, decision))
        stored = env.emails(OWNER).record(
            owner_id=OWNER, message=message(invitation(proposed), identifier),
            decision=decision, application_version=row.version,
        )
        after = env.applications.get(owner_id=OWNER, application_id=identifier)
        blocked = status in OUTCOMES or (
            proposed is not None and current is not None and proposed < current
        )
        if blocked:
            assert stored.outcome == "review_required"
            assert after == row
            assert env.event(identifier, OWNER)["outcome"] == "review_required"
        else:
            assert after.interview_round == (current if proposed is None else proposed)
        for event in env.applications.list_events(owner_id=OWNER, application_id=identifier):
            if event.origin.value == source and "interview_round" in event.changes:
                change = event.changes["interview_round"]
                assert change.after is not None
                assert change.before is None or change.after > change.before


@pytest.mark.parametrize("status", STATUSES)
def test_execute_round_lattice_preserves_unknown_and_monotonicity(env, status):
    for index, (current, proposed) in enumerate(product(ROUNDS, PROPOSALS)):
        row = create_row(env, f"execute-{index}", status, current)
        fields = {"status": "interviewing"}
        if proposed is not None:
            fields["interview_round"] = proposed
        result = execute(env, row, extraction("interviewing", proposed), f"exec-{index}", fields)
        after = env.applications.get(owner_id=OWNER, application_id=row.application_id)
        blocked = status in OUTCOMES or (
            current is not None and proposed is not None and proposed < current
        )
        if blocked:
            assert result.outcome == "review_required"
            assert after == row
        else:
            assert after.interview_round == (current if proposed is None else proposed)


def test_non_invitation_text_never_supplies_rules_or_ai_round():
    for status, sentence, proposed, with_invite in product(
        STATUSES, NON_INVITATIONS, range(1, 6), (False, True),
    ):
        # A separate generic invitation must not turn a non-invitation quote into evidence.
        text = f"For {ROLE} at {COMPANY}: {sentence}."
        if with_invite:
            text += f" {COMPANY} invites you to interview for {ROLE}."
        item = candidate(status)
        mail = message(text)
        assert classify_message(mail, [item]).interview_round is None
        raw = raw_output("interviewing", proposed, quote=sentence)
        if with_invite:
            raw["evidence"]["status"] = "invites you to interview"
        assert validate_extraction(raw, build_prompt(mail, [item])).interview_round is None


@pytest.mark.parametrize("status", STATUSES)
def test_status_corrections_never_clear_stored_round(env, status):
    for current in range(1, 5):
        row = create_row(env, f"retained-{current}", status, current)
        assert row.interview_round == current
        for index, target in enumerate(STATUSES):
            row = env.applications.update(
                owner_id=OWNER, application_id=row.application_id,
                patch=ApplicationPatch(expected_version=row.version, status=target),
                event_id=f"change-{current}-{index}", occurred_at=NOW + timedelta(minutes=index),
            )
            assert row.interview_round == current


def test_tampered_execute_cannot_clear_round(env):
    row = create_row(env, "clear", "interviewing", 3)
    result = execute(env, row, extraction("interviewing"), "clear-mail", {"interview_round": None})
    after = env.applications.get(owner_id=OWNER, application_id="clear")
    assert after.interview_round == 3
    assert result.outcome in {"review_required", "ignored"}


@pytest.mark.parametrize("bad", [0, 100])
def test_tampered_plan_round_outside_domain_goes_to_review(env, bad):
    row = create_row(env, "range", "interviewing")
    store_plan(env, "range-mail", "interviewing", interview_round=bad)
    apply_plans(env)
    assert env.applications.get(owner_id=OWNER, application_id="range") == row
    assert env.event("range-mail", OWNER)["outcome"] == "review_required"


def test_tampered_plan_without_round_evidence_cannot_raise_round(env):
    row = create_row(env, "no-evidence", "interviewing", 2)
    store_plan(env, "no-evidence-mail", "interviewing", interview_round=3)
    apply_plans(env)
    assert env.applications.get(owner_id=OWNER, application_id="no-evidence") == row
    assert env.event("no-evidence-mail", OWNER)["outcome"] == "review_required"


def history_row(identifier, history, current_round, **overrides):
    status = history[-1][0] if history else None
    row = candidate(status, current_round).application.model_copy(update={
        "application_id": identifier, "season": "summer", "year": 2027,
        "role_type": "internship", "application_date": date(2026, 12, 1), **overrides,
    })
    events, previous_status, previous_round = [], None, None
    for index, (status, round_value) in enumerate(history):
        changes = {"interview_round": FieldChange(before=previous_round, after=round_value)}
        if index == 0 or status != previous_status:
            changes["status"] = FieldChange(before=previous_status, after=status)
        events.append(ApplicationEvent(
            event_id=f"{identifier}-{index}", application_id=identifier,
            event_type=EventType.CREATED if index == 0 else EventType.UPDATED,
            origin=EventOrigin.USER, occurred_at=NOW - timedelta(days=3-index), changes=changes,
        ))
        previous_status, previous_round = status, round_value
    return row, events


def assert_flow(rows, filters=None, expected_total=None):
    filters = filters or JourneyFilters()
    events = {row.application_id: events for row, events in rows}
    journey = build_journey([row for row, _ in rows], events.__getitem__, filters, NOW)
    incoming, outgoing = Counter(), Counter()
    nodes = {node.id: node for node in journey.nodes}
    for link in journey.links:
        assert link.value == len(set(link.application_ids)) == len(link.application_ids)
        incoming[link.target] += link.value
        outgoing[link.source] += link.value
        assert nodes[link.source].column < nodes[link.target].column
    for node in journey.nodes:
        assert node.value == (journey.flow_total if node.id == "applied" else incoming[node.id])
        assert node.value == outgoing[node.id] + node.remaining
    assert sum(node.remaining for node in journey.nodes) == journey.flow_total
    assert journey.total == journey.flow_total + sum(bucket.count for bucket in journey.excluded)
    if expected_total is not None:
        assert journey.total == expected_total
    bucket_ids = [identifier for bucket in journey.excluded for identifier in bucket.application_ids]
    assert len(bucket_ids) == len(set(bucket_ids))
    flow_ids = {identifier for link in journey.links for identifier in link.application_ids}
    assert flow_ids.isdisjoint(bucket_ids)
    for row, _ in rows:
        reached = {nodes[link.target].stage for link in journey.links
                   if row.application_id in link.application_ids}
        if row.interview_round is None:
            assert not reached & {"round_2", "round_3"}
        if row.status in OUTCOMES and row.application_id in flow_ids:
            suffix = "accepted" if row.status == "offer_accepted" else "declined"
            assert any(link.target == f"offer.{suffix}" and row.application_id in link.application_ids
                       for link in journey.links)
    return journey


def test_enumerated_histories_include_round_only_events_and_outcomes():
    states = tuple(product(STATUSES, (None, 1, 2, 3)))
    histories = [history for length in range(3) for history in product(states, repeat=length)]
    assert len(histories) == 1333
    for history, current_round in product(histories, ROUNDS):
        assert_flow([history_row("synthetic-history", history, current_round)], expected_total=1)


@pytest.mark.parametrize("seed", SEEDS)
def test_seeded_aggregation_conserves_population_and_unknown_buckets(seed):
    rng = random.Random(seed)
    filters = JourneyFilters(season="summer", year=2027, role_type="internship",
                             date_from=date(2026, 12, 1))
    for size in range(1, 61):
        rows, buckets = [], Counter()
        for index in range(size):
            history = tuple((rng.choice(STATUSES), rng.choice(ROUNDS))
                            for _ in range(rng.randrange(4)))
            bucket = rng.choice((None, "season", "year", "role_type", "application_date", "status"))
            row = history_row(f"synthetic-{index}", history, rng.choice(ROUNDS),
                              **({bucket: None} if bucket else {}))
            rows.append(row)
            status = row[0].status
            expected = {"season": "unknown_cycle", "year": "unknown_cycle",
                        "role_type": "unknown_role_type", "application_date": "unknown_date"}.get(bucket)
            buckets[expected or ("unknown_status" if status is None else "flow")] += 1
        journey = assert_flow(rows, filters, expected_total=size)
        assert journey.flow_total == buckets["flow"]
        assert {bucket.key: bucket.count for bucket in journey.excluded} == {
            key: buckets[key] for key in ("unknown_cycle", "unknown_role_type", "unknown_date", "unknown_status")
        }


def test_verified_subject_isolates_outcome_round_writes_and_journey(env):
    other = "synthetic-owner-b"
    a = create_row(env, "shared", "interviewing", 2)
    b = create_row(env, "shared", "offer_declined", 4, owner=other)
    create_row(env, "b-only", "offer_accepted", 3, owner=other)
    other_events = env.applications.list_owner_events_by_application(owner_id=other)
    overrides = app.dependency_overrides.copy()
    app.dependency_overrides[get_application_repository] = lambda: env.applications
    app.dependency_overrides[get_current_subject] = lambda: OWNER
    app.dependency_overrides[get_now] = lambda: NOW
    try:
        with TestClient(app) as client:
            for outcome in sorted(OUTCOMES):
                response = client.patch("/applications/shared", json={
                    "expected_version": a.version, "status": outcome, "interview_round": 3,
                })
                assert response.status_code == 200, response.text
                a = env.applications.get(owner_id=OWNER, application_id="shared")
                assert a.status == outcome and a.interview_round == 3
                stale = client.patch("/applications/shared", json={
                    "expected_version": a.version - 1, "interview_round": 4,
                })
                assert stale.status_code == 409
                assert client.patch("/applications/b-only", json={
                    "expected_version": 1, "interview_round": 1,
                }).status_code == 404
                body = client.get("/journey").json()
                assert body["total"] == 1
                assert {h["application_id"] for h in body["status_history"]} == {"shared"}
                assert all(link["application_ids"] == ["shared"] for link in body["links"])
                assert [(change["from"], change["to"]) for change in body["status_history"][0]["changes"]] == [
                    (event.changes["status"].before, event.changes["status"].after)
                    for event in env.applications.list_events(owner_id=OWNER, application_id="shared")
                    if "status" in event.changes
                ]
                suffix = "accepted" if outcome == "offer_accepted" else "declined"
                assert any(link["target"] == f"offer.{suffix}" for link in body["links"])
                assert env.applications.get(owner_id=other, application_id="shared") == b
            # Tampered automation targeting an id owned only by B must be visible to A as review.
            result = execute(env, b.model_copy(update={"application_id": "b-only"}),
                             extraction("interviewing", 5), "cross-owner",
                             {"status": "interviewing", "interview_round": 5})
            assert result.outcome == "review_required"
            assert env.event("cross-owner", OWNER)["outcome"] == "review_required"
            assert env.event("cross-owner", other) is None
            result = env.emails(OWNER).record(
                owner_id=OWNER, message=message(identifier="cross-owner-rules"),
                decision=RuleDecision(outcome="applied", reason="explicit_event",
                                      application_id="b-only", status=ApplicationStatus.INTERVIEWING,
                                      interview_round=5), application_version=1,
            )
            assert result.outcome == "review_required"
            assert env.applications.list_owner_events_by_application(owner_id=other) == other_events
            assert env.applications.get(owner_id=other, application_id="b-only").interview_round == 3
            app.dependency_overrides[get_current_subject] = lambda: other
            body_b = client.get("/journey").json()
            assert body_b["total"] == 2
            assert {h["application_id"] for h in body_b["status_history"]} == {"shared", "b-only"}
            assert env.applications.get(owner_id=OWNER, application_id="shared") == a
    finally:
        app.dependency_overrides.clear()
        app.dependency_overrides.update(overrides)
