"""Independent conservation/membership oracles; all names and rows are synthetic.

820 histories over eight real statuses plus null; 29,520 history/current/round
combinations for each of two event kinds; every unordered pair of the 91
histories up to length 2 (4,186) plus 20,000 seeded pairs of any history with
random rounds; and four seeds x 30 population sizes.

The pair oracle used to be exhaustive over all 336,610 pairs of length-3
histories (~24 s); rows are aggregated independently, so pairs only exercise
shared nodes and links, which the short-history pairs and the seeded sample
cover at a fraction of the cost.
"""

import random
from collections import Counter
from datetime import UTC, date, datetime, timedelta
from itertools import combinations_with_replacement, product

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

NOW = datetime(2026, 12, 8, 12, tzinfo=UTC)
START = NOW - timedelta(days=60)
STATUSES = (None, *ApplicationStatus)
HISTORIES = tuple(h for length in range(4) for h in product(STATUSES, repeat=length))
SHORT_HISTORIES = tuple(h for h in HISTORIES if len(h) <= 2)
ROUNDS = (None, 1, 2, 3)
SEEDS = (17, 101, 613, 20261208)
OFFER_OUTCOMES = {"offer_accepted", "offer_declined"}
ROUND_STATUSES = {"interviewing", "offer", "offer_accepted", "offer_declined", "rejected",
                  "withdrawn"}


def synthetic_row(identifier, history, current, *, first_created=False, **fields):
    application = Application(
        application_id=identifier, company=f"Synthetic {identifier}", role="Synthetic role",
        role_type=RoleType.INTERNSHIP, season=Season.SUMMER, year=2027,
        application_date=date(2026, 10, 1), status=current,
        created_at=START, updated_at=START, version=1,
    ).model_copy(update=fields)
    events = []
    before = None
    for index, status in enumerate(history):
        after = status.value if status is not None else None
        events.append(ApplicationEvent(
            event_id=f"{identifier}-event-{index}", application_id=identifier,
            event_type=EventType.CREATED if first_created and index == 0 else EventType.UPDATED,
            origin=EventOrigin.USER,
            occurred_at=START + timedelta(days=index),
            changes={"status": FieldChange(before=before, after=after)},
        ))
        before = after
    return application, events


def placement(application, filters):
    """Independent scope oracle: contradictions exclude; unknowns have precedence."""
    dimensions = [
        (filters.season, application.season, "unknown_cycle"),
        (filters.year, application.year, "unknown_cycle"),
        (filters.role_type, application.role_type, "unknown_role_type"),
    ]
    missing = []
    for wanted, actual, bucket in dimensions:
        if wanted is None:
            continue
        if bucket == "unknown_role_type" and actual in (None, RoleType.UNKNOWN):
            if wanted != RoleType.UNKNOWN:
                missing.append(bucket)
        elif actual is None:
            missing.append(bucket)
        elif actual != wanted:
            return None
    if filters.date_from is not None or filters.date_to is not None:
        if application.application_date is None:
            missing.append("unknown_date")
        elif (filters.date_from and application.application_date < filters.date_from) or (
            filters.date_to and application.application_date > filters.date_to
        ):
            return None
    return missing[0] if missing else "unknown_status" if application.status is None else "flow"


def assert_invariants(rows, filters=None):
    filters = filters or JourneyFilters()
    applications = [row for row, _ in rows]
    events = {row.application_id: history for row, history in rows}
    journey = build_journey(applications, events.__getitem__, filters, NOW)
    expected = {row.application_id: placement(row, filters) for row in applications}
    flow_ids = {identifier for identifier, scope in expected.items() if scope == "flow"}
    assert journey.flow_total == len(flow_ids)
    assert journey.total == sum(scope is not None for scope in expected.values())
    assert journey.total == journey.flow_total + sum(bucket.count for bucket in journey.excluded)
    nodes = {node.id: node for node in journey.nodes}
    assert nodes["applied"].value == journey.flow_total
    incoming, outgoing, endings = Counter(), Counter(), Counter()
    edges_by_id = {identifier: [] for identifier in flow_ids}
    for link in journey.links:
        assert link.value == len(link.application_ids) == len(set(link.application_ids))
        assert link.source in nodes and link.target in nodes
        incoming[link.target] += link.value
        outgoing[link.source] += link.value
        for identifier in link.application_ids:
            assert identifier in flow_ids, (identifier, expected)
            edges_by_id[identifier].append((link.source, link.target))
    assert incoming["applied"] == 0
    for node in journey.nodes:
        assert node.value == (journey.flow_total if node.id == "applied" else incoming[node.id])
        assert node.value == outgoing[node.id] + node.remaining
    for row, history in rows:
        if row.application_id not in flow_ids:
            continue
        # No branching, joining, disconnected edges, or cycles for an individual id.
        unused = list(edges_by_id[row.application_id])
        reached, current = {"applied"}, "applied"
        while True:
            following = [edge for edge in unused if edge[0] == current]
            assert len(following) <= 1, (row, history, unused)
            if not following:
                break
            edge = following[0]
            unused.remove(edge)
            current = edge[1]
            assert current not in reached
            reached.add(current)
        assert not unused, (row, history, unused)
        endings[current] += 1
        recorded = {event.changes["status"].after for event in history}
        recorded.add(row.status.value)
        # A manual offer outcome records that the row reached Offer.
        recorded |= {"offer" for status in recorded if status in OFFER_OUTCOMES}
        # A known round at an interviewing-or-later status records its rounds.
        known = row.interview_round
        if known is not None and row.status.value in ROUND_STATUSES:
            recorded |= {"interviewing"}
            recorded |= {"round_2"} if known >= 2 else set()
            recorded |= {"round_3"} if known >= 3 else set()
        for node_id in reached - {"applied"}:
            stage = nodes[node_id].stage
            assert stage == "applied" or stage in recorded, (row, history, reached)
    assert {node.id: node.remaining for node in journey.nodes} == {
        node.id: endings[node.id] for node in journey.nodes
    }
    bucket_ids = []
    for bucket in journey.excluded:
        assert bucket.count == len(bucket.application_ids)
        assert set(bucket.application_ids) == {
            identifier for identifier, scope in expected.items() if scope == bucket.key
        }
        bucket_ids.extend(bucket.application_ids)
    assert len(bucket_ids) == len(set(bucket_ids))
    assert set(bucket_ids).isdisjoint(flow_ids)
    return journey


@pytest.mark.parametrize("first_created", [False, True])
def test_all_histories_and_independent_current_statuses(first_created):
    assert len(HISTORIES) == 820
    for history, current, interview_round in product(HISTORIES, STATUSES, ROUNDS):
        assert_invariants([synthetic_row("synthetic-single", history, current,
                                         first_created=first_created,
                                         interview_round=interview_round)])


def test_every_unordered_pair_of_short_histories():
    count = 0
    for left, right in combinations_with_replacement(SHORT_HISTORIES, 2):
        assert_invariants([
            synthetic_row("synthetic-left", left, left[-1] if left else None),
            synthetic_row("synthetic-right", right, right[-1] if right else None,
                          interview_round=2),
        ])
        count += 1
    assert count == 4186


def test_seeded_pairs_of_any_history_with_rounds():
    rng = random.Random(SEEDS[-1])
    for _ in range(20000):
        left, right = rng.choice(HISTORIES), rng.choice(HISTORIES)
        assert_invariants([
            synthetic_row("synthetic-left", left, left[-1] if left else None,
                          interview_round=rng.choice(ROUNDS)),
            synthetic_row("synthetic-right", right, rng.choice(STATUSES),
                          interview_round=rng.choice(ROUNDS)),
        ])


@pytest.mark.parametrize("seed", SEEDS)
def test_seeded_populations_with_unknowns_and_active_filters(seed):
    rng = random.Random(seed)
    filters = [
        JourneyFilters(), JourneyFilters(season=Season.SUMMER), JourneyFilters(year=2027),
        JourneyFilters(role_type=RoleType.INTERNSHIP), JourneyFilters(role_type=RoleType.UNKNOWN),
        JourneyFilters(date_from=date(2026, 10, 1)),
        JourneyFilters(date_to=date(2026, 10, 31)),
        JourneyFilters(season=Season.SUMMER, year=2027, role_type=RoleType.INTERNSHIP,
                       date_from=date(2026, 10, 1), date_to=date(2026, 10, 31)),
    ]
    for size in range(1, 31):
        rows = [synthetic_row(
            f"synthetic-{seed}-{index}", rng.choice(HISTORIES), rng.choice(STATUSES),
            first_created=rng.choice((True, False)),
            season=rng.choice((None, *Season)), year=rng.choice((None, 2027, 2028)),
            role_type=rng.choice((None, *RoleType)),
            interview_round=rng.choice(ROUNDS),
            application_date=rng.choice((None, date(2026, 9, 30), date(2026, 10, 1),
                                         date(2026, 10, 31), date(2026, 11, 1))),
        ) for index in range(size)]
        for active in filters:
            assert_invariants(rows, active)


@pytest.mark.parametrize("dimension", ["season", "year", "role_type", "application_date"])
def test_unknown_dimension_never_becomes_a_known_filtered_value(dimension):
    filters = {
        "season": JourneyFilters(season=Season.SUMMER),
        "year": JourneyFilters(year=2027),
        "role_type": JourneyFilters(role_type=RoleType.INTERNSHIP),
        "application_date": JourneyFilters(date_from=date(2026, 10, 1)),
    }
    row = synthetic_row("synthetic-missing", (ApplicationStatus.OFFER,), ApplicationStatus.OFFER,
                        **{dimension: None})
    journey = assert_invariants([row], filters[dimension])
    assert journey.total == 1 and journey.flow_total == 0 and journey.links == []


def test_null_status_with_every_possible_history_stays_only_in_unknown_bucket():
    for history in HISTORIES:
        journey = assert_invariants([synthetic_row("synthetic-null", history, None)])
        assert journey.flow_total == 0 and journey.links == []
        assert [(node.id, node.value) for node in journey.nodes] == [("applied", 0)]
        assert next(bucket for bucket in journey.excluded if bucket.key == "unknown_status").application_ids == [
            "synthetic-null"
        ]
