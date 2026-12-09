"""Pure tests of the journey (Sankey) aggregation; no AWS involved."""

import random
from collections import defaultdict
from datetime import UTC, date, datetime, timedelta
from itertools import product

import pytest

from app.domain.applications import (
    Application,
    ApplicationEvent,
    ApplicationStatus,
    EventOrigin,
    EventType,
    FieldChange,
    RoleType,
    Season,
)
from app.services.journey import JourneyFilters, build_journey

NOW = datetime(2026, 12, 1, tzinfo=UTC)
START = datetime(2026, 9, 1, tzinfo=UTC)
S = ApplicationStatus


def make_app(
    application_id: str,
    status: ApplicationStatus | None,
    *,
    created_at: datetime = START,
    season: Season | None = Season.SUMMER,
    year: int | None = 2027,
    role_type: RoleType | None = RoleType.INTERNSHIP,
    application_date: date | None = date(2026, 9, 1),
    interview_round: int | None = None,
) -> Application:
    return Application(
        application_id=application_id,
        company="Acme",
        role="Software Engineer Intern",
        role_type=role_type,
        season=season,
        year=year,
        status=status,
        application_date=application_date,
        interview_round=interview_round,
        created_at=created_at,
        updated_at=created_at,
        version=1,
    )


def status_events(
    application_id: str,
    statuses: list[ApplicationStatus | None],
    *,
    start: datetime = START,
) -> list[ApplicationEvent]:
    events = []
    before = None
    for index, status in enumerate(statuses):
        after = status.value if status is not None else None
        events.append(
            ApplicationEvent(
                event_id=f"{application_id}-e{index}",
                application_id=application_id,
                event_type=EventType.CREATED if index == 0 else EventType.UPDATED,
                origin=EventOrigin.USER,
                occurred_at=start + timedelta(days=index),
                changes={"status": FieldChange(before=before, after=after)},
            )
        )
        before = after
    return events


def run(rows, filters=None, now=NOW):
    applications = [application for application, _ in rows]
    events = {application.application_id: history for application, history in rows}
    return build_journey(
        applications,
        lambda application_id: events[application_id],
        filters or JourneyFilters(),
        now,
    )


def row(application_id, statuses, current="last", **app_options):
    if current == "last":
        current = statuses[-1]
    start = app_options.pop("start", START)
    return (
        make_app(application_id, current, created_at=start, **app_options),
        status_events(application_id, statuses, start=start),
    )


def paths(journey) -> dict[str, list[str]]:
    """Reconstruct each application's node path from the links."""
    outgoing: dict[str, dict[str, str]] = defaultdict(dict)
    for link in journey.links:
        for application_id in link.application_ids:
            assert link.source not in outgoing[application_id], "branching path"
            outgoing[application_id][link.source] = link.target
    result = {}
    for application_id, steps in outgoing.items():
        node, path = "applied", ["applied"]
        while node in steps:
            node = steps[node]
            path.append(node)
        assert len(path) == len(steps) + 1, "disconnected path"
        result[application_id] = path
    return result


def assert_conserved(journey, row_count: int) -> None:
    nodes = {node.id: node for node in journey.nodes}
    inflow: dict[str, int] = defaultdict(int)
    outflow: dict[str, int] = defaultdict(int)
    for link in journey.links:
        assert link.value == len(link.application_ids) > 0
        assert link.source in nodes and link.target in nodes
        inflow[link.target] += link.value
        outflow[link.source] += link.value
    inflow["applied"] = journey.flow_total
    for node in journey.nodes:
        assert node.value == inflow[node.id]
        assert node.value == outflow[node.id] + node.remaining
    assert sum(node.remaining for node in journey.nodes) == journey.flow_total
    assert journey.total == journey.flow_total + sum(b.count for b in journey.excluded)
    assert journey.total == row_count
    for bucket in journey.excluded:
        assert bucket.count == len(bucket.application_ids)


def flows(journey) -> dict[tuple[str, str], int]:
    return {(link.source, link.target): link.value for link in journey.links}


def test_linear_progression_to_offer_ends_at_offer_open() -> None:
    # Task 7.3: an offer without an outcome is a band to "Offer open", like every
    # other stage's rows that are still there, so Offer's outflows add up.
    journey = run([row("a", [S.APPLIED, S.OA_RECEIVED, S.INTERVIEWING, S.OFFER])])

    assert flows(journey) == {
        ("applied", "oa_received"): 1,
        ("oa_received", "interviewing"): 1,
        ("interviewing", "offer"): 1,
        ("offer", "offer.waiting"): 1,
    }
    nodes = {node.id: node for node in journey.nodes}
    assert (nodes["offer"].remaining, nodes["offer.waiting"].remaining) == (0, 1)
    assert nodes["offer.waiting"].label == "Offer open"
    assert_conserved(journey, 1)


def test_manual_offer_outcomes_end_after_offer() -> None:
    journey = run([
        row("accepted", [S.APPLIED, S.INTERVIEWING, S.OFFER, S.OFFER_ACCEPTED]),
        row("declined", [S.APPLIED, S.INTERVIEWING, S.OFFER_DECLINED]),
        row("pending", [S.APPLIED, S.OFFER]),
    ])

    assert paths(journey) == {
        "accepted": ["applied", "interviewing", "offer", "offer.accepted"],
        "declined": ["applied", "interviewing", "offer", "offer.declined"],
        "pending": ["applied", "offer", "offer.waiting"],
    }
    nodes = {node.id: node for node in journey.nodes}
    assert (nodes["offer.accepted"].label, nodes["offer.declined"].label) == (
        "Accepted offer", "Declined offer",
    )
    assert (nodes["offer"].value, nodes["offer"].remaining) == (3, 0)
    assert nodes["offer.waiting"].remaining == 1
    assert_conserved(journey, 3)


def test_an_outcome_reopened_by_the_owner_follows_the_current_status() -> None:
    journey = run([row("a", [S.OFFER, S.OFFER_ACCEPTED], current=S.OFFER)])

    assert paths(journey) == {"a": ["applied", "offer", "offer.waiting"]}


def test_known_rounds_climb_interview_round_stages() -> None:
    journey = run([
        row("r2", [S.APPLIED, S.INTERVIEWING], interview_round=2, start=NOW),
        row("r3", [S.APPLIED, S.INTERVIEWING], interview_round=3, start=NOW),
        row("r7", [S.INTERVIEWING], interview_round=7, start=NOW),
        row("r1", [S.APPLIED, S.INTERVIEWING], interview_round=1, start=NOW),
    ])

    assert paths(journey) == {
        "r2": ["applied", "interviewing", "round_2", "round_2.waiting"],
        "r3": ["applied", "interviewing", "round_2", "round_3", "round_3.waiting"],
        "r7": ["applied", "interviewing", "round_2", "round_3", "round_3.waiting"],
        "r1": ["applied", "interviewing", "interviewing.waiting"],
    }
    labels = {node.id: node.label for node in journey.nodes}
    assert (labels["round_2"], labels["round_3"]) == ("2nd round", "3rd round+")
    assert_conserved(journey, 4)


def test_an_unknown_round_stays_at_interviewing_and_is_never_inferred() -> None:
    journey = run([row("a", [S.APPLIED, S.INTERVIEWING, S.REJECTED])])

    assert paths(journey) == {"a": ["applied", "interviewing", "interviewing.rejected"]}
    assert not {"round_2", "round_3"} & {node.id for node in journey.nodes}


def test_exits_and_offers_keep_the_rounds_reached() -> None:
    journey = run([
        row("rejected", [S.APPLIED, S.INTERVIEWING, S.REJECTED], interview_round=2),
        row("withdrew", [S.APPLIED, S.WITHDRAWN], interview_round=3),
        row("accepted", [S.APPLIED, S.OFFER_ACCEPTED], interview_round=2),
    ])

    assert paths(journey) == {
        "rejected": ["applied", "interviewing", "round_2", "round_2.rejected"],
        "withdrew": ["applied", "interviewing", "round_2", "round_3", "round_3.withdrawn"],
        "accepted": ["applied", "interviewing", "round_2", "offer", "offer.accepted"],
    }


def test_a_round_left_at_an_early_status_is_ignored() -> None:
    # A status correction interviewing -> applied keeps the round (never cleared).
    journey = run([
        row("a", [S.APPLIED, S.INTERVIEWING, S.APPLIED], interview_round=2, start=NOW)
    ])

    assert paths(journey) == {"a": ["applied", "applied.waiting"]}


def test_skipped_stage_is_not_invented() -> None:
    journey = run([row("a", [S.APPLIED, S.INTERVIEWING, S.REJECTED])])

    assert flows(journey) == {
        ("applied", "interviewing"): 1,
        ("interviewing", "interviewing.rejected"): 1,
    }
    assert "oa_received" not in {node.id for node in journey.nodes}


def test_row_created_at_later_stage_enters_from_root_directly() -> None:
    journey = run([row("a", [S.INTERVIEWING])])

    assert flows(journey) == {
        ("applied", "interviewing"): 1,
        ("interviewing", "interviewing.waiting"): 1,
    }


def test_row_created_rejected_exits_from_applied() -> None:
    journey = run([row("a", [S.REJECTED])])

    assert flows(journey) == {("applied", "applied.rejected"): 1}


def test_regression_is_a_correction_and_drops_higher_stages() -> None:
    journey = run([row("a", [S.APPLIED, S.INTERVIEWING, S.APPLIED], start=NOW)])

    assert flows(journey) == {("applied", "applied.waiting"): 1}


def test_merged_duplicate_created_event_never_lowers_the_ladder() -> None:
    # Kept: applied d0 -> OA d9; duplicate created at applied d14 (merged in);
    # kept -> interviewing d19. The duplicate's creation is not a correction.
    def event(event_id, event_type, day, status):
        return ApplicationEvent(
            event_id=event_id,
            application_id="keep",
            event_type=event_type,
            origin=EventOrigin.RULES,
            occurred_at=START + timedelta(days=day),
            changes={"status": FieldChange(before=None, after=status.value)},
        )

    history = [
        event("k0", EventType.CREATED, 0, S.APPLIED),
        event("k9", EventType.UPDATED, 9, S.OA_RECEIVED),
        event("d14", EventType.CREATED, 14, S.APPLIED),
        event("k19", EventType.UPDATED, 19, S.INTERVIEWING),
    ]
    journey = run([(make_app("keep", S.INTERVIEWING), history)])

    assert flows(journey) == {
        ("applied", "oa_received"): 1,
        ("oa_received", "interviewing"): 1,
        ("interviewing", "interviewing.waiting"): 1,
    }


def test_reopened_after_rejection_follows_current_status() -> None:
    journey = run([row("a", [S.APPLIED, S.REJECTED, S.OA_RECEIVED])])

    assert flows(journey) == {
        ("applied", "oa_received"): 1,
        ("oa_received", "oa_received.waiting"): 1,
    }


def test_exit_comes_from_highest_stage_reached_before_it() -> None:
    journey = run([
        row("a", [S.APPLIED, S.OA_RECEIVED, S.REJECTED]),
        row("b", [S.APPLIED, S.OA_RECEIVED, S.INTERVIEWING, S.WITHDRAWN]),
        row("c", [S.APPLIED, S.WITHDRAWN]),
        row("d", [S.APPLIED, S.INTERVIEWING, S.OFFER, S.REJECTED]),
    ])

    assert flows(journey)[("oa_received", "oa_received.rejected")] == 1
    assert flows(journey)[("interviewing", "interviewing.withdrawn")] == 1
    assert flows(journey)[("applied", "applied.withdrawn")] == 1
    assert flows(journey)[("offer", "offer.rejected")] == 1
    assert_conserved(journey, 4)


def test_current_status_is_authoritative_over_last_event() -> None:
    # e.g. a merge kept the retained row's status while the duplicate's last
    # event said interviewing.
    journey = run([row("a", [S.APPLIED, S.INTERVIEWING], current=S.APPLIED, start=NOW)])

    assert flows(journey) == {("applied", "applied.waiting"): 1}


def test_no_response_uses_last_status_change_and_threshold() -> None:
    journey = run(
        [
            row("old", [S.APPLIED], start=NOW - timedelta(days=30)),
            row("fresh", [S.APPLIED], start=NOW - timedelta(days=29, hours=23)),
            row("legacy", [], current=S.APPLIED, start=NOW - timedelta(days=40)),
        ]
    )

    links = {(link.source, link.target): link.application_ids for link in journey.links}
    assert links[("applied", "applied.no_response")] == ["legacy", "old"]
    assert links[("applied", "applied.waiting")] == ["fresh"]


def test_no_response_days_is_configurable() -> None:
    rows = [row("a", [S.APPLIED], start=NOW - timedelta(days=10))]

    assert ("applied", "applied.waiting") in flows(run(rows))
    assert ("applied", "applied.no_response") in flows(
        run(rows, JourneyFilters(no_response_days=7))
    )


def test_unknown_status_is_counted_separately_never_folded() -> None:
    journey = run([
        row("known", [S.APPLIED], start=NOW),
        row("unknown", [S.APPLIED, S.INTERVIEWING, None], current=None),
    ])

    assert journey.flow_total == 1
    bucket = {b.key: b for b in journey.excluded}["unknown_status"]
    assert bucket.application_ids == ["unknown"]
    assert bucket.label == "Unknown status"
    assert all("unknown" not in link.application_ids for link in journey.links)
    assert_conserved(journey, 2)


def test_cycle_filter_counts_incomplete_cycle_separately() -> None:
    journey = run(
        [
            row("in", [S.APPLIED]),
            row("other-year", [S.APPLIED], year=2026),
            row("other-year-no-season", [S.APPLIED], year=2026, season=None),
            row("no-season", [S.APPLIED], season=None),
            row("no-year", [S.APPLIED], year=None),
        ],
        JourneyFilters(season=Season.SUMMER, year=2027),
    )

    buckets = {b.key: b.application_ids for b in journey.excluded}
    assert buckets["unknown_cycle"] == ["no-season", "no-year"]
    assert journey.flow_total == 1
    assert_conserved(journey, 3)


def test_unknown_cycle_is_in_flow_without_a_cycle_filter() -> None:
    journey = run([row("a", [S.APPLIED], season=None, year=None)])

    assert journey.flow_total == 1
    assert {b.key: b.count for b in journey.excluded}["unknown_cycle"] == 0


def test_role_type_filter_and_unknown_role_type() -> None:
    rows = [
        row("intern", [S.APPLIED]),
        row("full-time", [S.APPLIED], role_type=RoleType.FULL_TIME_NEW_GRAD),
        row("unknown-enum", [S.APPLIED], role_type=RoleType.UNKNOWN),
        row("unknown-null", [S.APPLIED], role_type=None),
    ]

    journey = run(rows, JourneyFilters(role_type=RoleType.INTERNSHIP))
    assert journey.flow_total == 1
    buckets = {b.key: b.application_ids for b in journey.excluded}
    assert buckets["unknown_role_type"] == ["unknown-enum", "unknown-null"]
    assert_conserved(journey, 3)

    unknown_only = run(rows, JourneyFilters(role_type=RoleType.UNKNOWN))
    assert unknown_only.flow_total == 2
    assert unknown_only.total == 2


def test_date_filter_uses_application_date_inclusive_and_buckets_unknown() -> None:
    journey = run(
        [
            row("first-day", [S.APPLIED], application_date=date(2026, 10, 1)),
            row("last-day", [S.APPLIED], application_date=date(2026, 10, 31)),
            row("before", [S.APPLIED], application_date=date(2026, 9, 30)),
            row("after", [S.APPLIED], application_date=date(2026, 11, 1)),
            row("no-date", [S.APPLIED], application_date=None),
        ],
        JourneyFilters(date_from=date(2026, 10, 1), date_to=date(2026, 10, 31)),
    )

    assert journey.flow_total == 2
    buckets = {b.key: b.application_ids for b in journey.excluded}
    assert buckets["unknown_date"] == ["no-date"]
    assert_conserved(journey, 3)


def test_each_row_lands_in_one_bucket_by_precedence() -> None:
    journey = run(
        [row("x", [], current=None, season=None, role_type=None, application_date=None)],
        JourneyFilters(
            season=Season.SUMMER,
            role_type=RoleType.INTERNSHIP,
            date_from=date(2026, 1, 1),
        ),
    )

    counts = {b.key: b.count for b in journey.excluded}
    assert counts == {
        "unknown_cycle": 1,
        "unknown_role_type": 0,
        "unknown_date": 0,
        "unknown_status": 0,
    }
    assert_conserved(journey, 1)


def test_known_mismatch_wins_over_unknown_dimension() -> None:
    journey = run(
        [row("x", [S.APPLIED], season=None, role_type=RoleType.CO_OP)],
        JourneyFilters(season=Season.SUMMER, role_type=RoleType.INTERNSHIP),
    )

    assert journey.total == 0


def test_labels_are_unique_for_sankeymatic_export() -> None:
    every_end = [
        row(f"{index}", statuses, start=start)
        for index, (statuses, start) in enumerate(
            [
                ([S.APPLIED], NOW),
                ([S.APPLIED], START),
                ([S.REJECTED], NOW),
                ([S.WITHDRAWN], NOW),
                ([S.OA_RECEIVED], NOW),
                ([S.OA_RECEIVED, S.REJECTED], NOW),
                ([S.OA_RECEIVED, S.WITHDRAWN], NOW),
                ([S.INTERVIEWING], NOW),
                ([S.INTERVIEWING, S.REJECTED], NOW),
                ([S.INTERVIEWING, S.WITHDRAWN], NOW),
                ([S.OFFER], NOW),
                ([S.OFFER, S.REJECTED], NOW),
                ([S.OFFER, S.WITHDRAWN], NOW),
                ([S.OFFER_ACCEPTED], NOW),
                ([S.OFFER_DECLINED], NOW),
            ]
        )
    ] + [
        row(f"round-{interview_round}-{status.value}", [status], start=NOW,
            interview_round=interview_round)
        for interview_round in (2, 3)
        for status in (S.INTERVIEWING, S.REJECTED, S.WITHDRAWN)
    ]
    journey = run(every_end)

    labels = [node.label for node in journey.nodes]
    assert len(labels) == len(set(labels)) == 27
    assert_conserved(journey, len(every_end))


def test_status_event_count_covers_flow_rows_only() -> None:
    journey = run([
        row("a", [S.APPLIED, S.OA_RECEIVED]),
        row("b", [S.APPLIED, S.INTERVIEWING, None], current=None),
    ])

    assert journey.status_event_count == 2


def test_empty_scope() -> None:
    journey = run([])

    assert journey.total == journey.flow_total == 0
    assert journey.links == []
    assert [node.id for node in journey.nodes] == ["applied"]
    assert_conserved(journey, 0)


VALUES = [*ApplicationStatus, None]
ROUNDS = (None, 1, 2, 3, 4)


def enumerated_rows():
    """Every history of length 0..3 over all statuses and null, crossed with
    every current status, both sides of the no-response threshold and each
    current round (unknown, 1, 2, 3, 4)."""
    rows = []
    for length in range(4):
        for history in product(VALUES, repeat=length):
            for current in VALUES:
                for age in (1, 45):
                    for interview_round in ROUNDS:
                        application_id = f"r{len(rows)}"
                        rows.append(
                            row(
                                application_id,
                                list(history),
                                current=current,
                                start=NOW - timedelta(days=age),
                                interview_round=interview_round,
                            )
                        )
    return rows


ENUMERATED = enumerated_rows()
STAGE_RANK = {
    "applied": 0, "oa_received": 1, "interviewing": 2, "round_2": 3, "round_3": 4,
    "offer": 5,
}
ROUND_LATER = {S.INTERVIEWING, S.OFFER, S.OFFER_ACCEPTED, S.OFFER_DECLINED, S.REJECTED,
               S.WITHDRAWN}


def round_stages(application) -> set[str]:
    """Stages a known round at an interviewing-or-later status shows were reached."""
    known = application.interview_round
    if known is None or application.status not in ROUND_LATER:
        return set()
    stages = {"interviewing"}
    if known >= 2:
        stages.add("round_2")
    if known >= 3:
        stages.add("round_3")
    return stages


def test_exhaustive_paths_are_valid_and_never_invent_stages() -> None:
    journey = run(ENUMERATED)
    assert_conserved(journey, len(ENUMERATED))
    all_paths = paths(journey)
    known = [(a, h) for a, h in ENUMERATED if a.status is not None]
    assert set(all_paths) == {a.application_id for a, _ in known}

    for application, history in known:
        path = all_paths[application.application_id]
        stages, end = path[:-1], path[-1]
        observed = {
            event.changes["status"].after for event in history
        } | {application.status.value}
        # A manual offer outcome records that the row reached Offer.
        if observed & {"offer_accepted", "offer_declined"}:
            observed.add("offer")
        rounds = round_stages(application)
        # Stages strictly ascend and come only from recorded statuses and rounds;
        # every stage a known round shows is on the path, and none without one.
        assert [STAGE_RANK[s] for s in stages] == sorted({STAGE_RANK[s] for s in stages})
        assert set(stages[1:]) <= observed | rounds
        assert rounds <= set(stages)
        current = application.status
        if current in (S.REJECTED, S.WITHDRAWN):
            assert end == f"{stages[-1]}.{current.value}"
        elif current == S.OFFER:
            assert end == "offer.waiting"
        elif current == S.OFFER_ACCEPTED:
            assert end == "offer.accepted"
        elif current == S.OFFER_DECLINED:
            assert end == "offer.declined"
        elif current == S.INTERVIEWING:
            assert stages[-1] == max(rounds | {"interviewing"}, key=STAGE_RANK.get)
            assert end == f"{stages[-1]}.waiting"
        else:
            assert stages[-1] == current.value
            assert end.startswith(f"{current.value}.")


@pytest.mark.parametrize("seed", range(20))
def test_conservation_holds_for_random_populations(seed: int) -> None:
    rng = random.Random(seed)
    sample = rng.sample(ENUMERATED, rng.randint(0, 200))
    filters = JourneyFilters(no_response_days=rng.randint(1, 60))

    assert_conserved(run(sample, filters), len(sample))


def history_of(journey) -> dict[str, list[tuple]]:
    return {
        item.application_id: [
            (change.at, change.from_status, change.to_status, change.origin)
            for change in item.changes
        ]
        for item in journey.status_history
    }


def test_status_history_is_chronological_with_origins() -> None:
    application, events = row("a", [S.APPLIED, S.OA_RECEIVED, S.INTERVIEWING])
    events[1] = events[1].model_copy(update={"origin": EventOrigin.AI})
    events[2] = events[2].model_copy(update={"origin": EventOrigin.RULES})

    journey = run([(application, list(reversed(events)))])

    assert history_of(journey) == {
        "a": [
            (START, None, S.APPLIED, EventOrigin.USER),
            (START + timedelta(days=1), S.APPLIED, S.OA_RECEIVED, EventOrigin.AI),
            (START + timedelta(days=2), S.OA_RECEIVED, S.INTERVIEWING, EventOrigin.RULES),
        ]
    }


def test_status_history_ties_break_by_event_id() -> None:
    application, events = row("a", [S.APPLIED, S.OA_RECEIVED])
    same_time = [event.model_copy(update={"occurred_at": START}) for event in events]

    journey = run([(application, list(reversed(same_time)))])

    assert [change.to_status for change in journey.status_history[0].changes] == [
        S.APPLIED, S.OA_RECEIVED,
    ]


def test_status_history_keeps_unknown_statuses_null() -> None:
    journey = run([row("a", [S.APPLIED, None, S.OA_RECEIVED], current=S.OA_RECEIVED)])

    assert [(c.from_status, c.to_status) for c in journey.status_history[0].changes] == [
        (None, S.APPLIED), (S.APPLIED, None), (None, S.OA_RECEIVED),
    ]


def test_status_history_covers_rows_in_scope_only_and_skips_other_events() -> None:
    no_cycle = row("no-cycle", [S.APPLIED], season=None)
    unknown_status = row("unknown", [None], current=None)
    out_of_scope = row("other-year", [S.APPLIED], year=2026)
    quiet = (make_app("quiet", S.APPLIED), [
        ApplicationEvent(
            event_id="quiet-e0", application_id="quiet", event_type=EventType.UPDATED,
            origin=EventOrigin.USER, occurred_at=START,
            changes={"role": FieldChange(before="a", after="b")},
        ),
    ])

    journey = run(
        [no_cycle, unknown_status, out_of_scope, quiet, row("flow", [S.APPLIED])],
        JourneyFilters(season=Season.SUMMER, year=2027),
    )

    assert set(history_of(journey)) == {"no-cycle", "unknown", "flow"}
    assert [item.application_id for item in journey.status_history] == [
        "flow", "no-cycle", "unknown",
    ]


def test_status_history_serialises_from_and_to() -> None:
    journey = run([row("a", [S.APPLIED])])

    change = journey.model_dump(mode="json", by_alias=True)["status_history"][0]["changes"][0]

    assert change == {
        "at": "2026-09-01T00:00:00Z", "from": None, "to": "applied", "origin": "user",
    }
