"""Journey (Sankey) aggregation of an owner's applications from their status history.

Every application in the flow starts at the root ``applied`` node (the population
of applications in scope), climbs the stage ladder through the stages its history
actually recorded, and ends at exactly one node: an exit (rejected/withdrawn) from
the highest stage it reached, a waiting/no-response outcome (every stage has a
waiting leaf; Offer's is "Offer open"), or the owner's offer outcome
(accepted/declined).
Stages are never inferred: a row first recorded at ``interviewing`` flows
root -> interviewing without an OA stage.

Interview rounds: a row whose known ``interview_round`` is 2 (or 3 and up) has
reached the 2nd round (and 3rd round+) stage above Interviewing, and so
Interviewing itself. Rounds only rise and a status change never clears them, so
the row's current round is the deepest round it reached (an owner's correction
wins). A null round is unknown and never counted as round 1 or 2: such a row
stays at Interviewing. A round at a status before interviewing (left over after a
status correction) is ignored.

History is folded in chronological order and the row's current status is applied
last, so the path always agrees with the row. A move down the ladder is treated
as a correction (e.g. an undo): stages above the new one are dropped. A move back
up after an exit clears the exit. A `created` event never lowers the ladder or
clears an exit (in a merged row it may be the duplicate's creation); it only adds
a stage above the highest one reached.
"""

from collections import Counter, defaultdict
from collections.abc import Callable, Iterable
from dataclasses import dataclass, field
from datetime import date, datetime, timedelta
from itertools import pairwise
from typing import Literal

from app.domain.applications import (
    INTERVIEW_ROUND_STATUSES,
    Application,
    ApplicationEvent,
    ApplicationStatus,
    EventType,
    RoleType,
    Season,
)
from app.domain.journey import (
    BucketKey,
    Journey,
    JourneyBucket,
    JourneyLink,
    JourneyNode,
    JourneyStatusChange,
    JourneyStatusHistory,
    Outcome,
)
from app.repositories.applications import ApplicationRepository


@dataclass(frozen=True)
class Stage:
    id: str
    label: str
    # Outcome nodes leaving this stage. Rows still at the stage end at its
    # "waiting" leaf (every stage has one), so each stage's outflows add up.
    outcomes: dict[Outcome, str] = field(default_factory=dict)


# The ladder, in order.
STAGES: tuple[Stage, ...] = (
    Stage("applied", "Applied", {
        "rejected": "Rejected, no interview",
        "withdrawn": "Withdrew early",
        "no_response": "No response",
        "waiting": "Still waiting",
    }),
    Stage("oa_received", "OA received", {
        "rejected": "Rejected after OA",
        "withdrawn": "Withdrew after OA",
        "waiting": "Awaiting OA result",
    }),
    Stage("interviewing", "Interviewing", {
        "rejected": "Rejected after interview",
        "withdrawn": "Withdrew after interview",
        "waiting": "Still interviewing",
    }),
    Stage("round_2", "2nd round", {
        "rejected": "Rejected after 2nd round",
        "withdrawn": "Withdrew after 2nd round",
        "waiting": "Still in 2nd round",
    }),
    Stage("round_3", "3rd round+", {
        "rejected": "Rejected after 3rd+ round",
        "withdrawn": "Withdrew after 3rd+ round",
        "waiting": "Still in 3rd+ round",
    }),
    Stage("offer", "Offer", {
        "accepted": "Accepted offer",
        "declined": "Declined offer",
        "rejected": "Rejected after offer",
        "withdrawn": "Withdrew after offer",
        # An offer with no recorded outcome yet, drawn as a band like every
        # other stage's rows that are still there.
        "waiting": "Offer open",
    }),
)
ROOT = STAGES[0].id
RANK = {stage.id: index for index, stage in enumerate(STAGES)}
EXITS: dict[ApplicationStatus, Outcome] = {
    ApplicationStatus.REJECTED: "rejected",
    ApplicationStatus.WITHDRAWN: "withdrawn",
}
# The owner's offer outcomes: the row reached Offer and ends there.
OFFER_OUTCOMES: dict[ApplicationStatus, Outcome] = {
    ApplicationStatus.OFFER_ACCEPTED: "accepted",
    ApplicationStatus.OFFER_DECLINED: "declined",
}
# Round stages, deepest first: (lowest round, stage).
ROUND_STAGES = ((3, "round_3"), (2, "round_2"))
BUCKET_LABELS: dict[BucketKey, str] = {
    "unknown_cycle": "Unknown cycle",
    "unknown_role_type": "Unknown role type",
    "unknown_date": "Unknown application date",
    "unknown_status": "Unknown status",
}


@dataclass(frozen=True)
class _NodeInfo:
    label: str
    kind: Literal["stage", "outcome"]
    stage: str
    outcome: Outcome | None
    column: int


def _catalog() -> dict[str, _NodeInfo]:
    catalog = {}
    for column, stage in enumerate(STAGES):
        catalog[stage.id] = _NodeInfo(stage.label, "stage", stage.id, None, column)
        for outcome, label in stage.outcomes.items():
            catalog[f"{stage.id}.{outcome}"] = _NodeInfo(
                label, "outcome", stage.id, outcome, column + 1
            )
    return catalog


NODES = _catalog()
NODE_ORDER = {node_id: index for index, node_id in enumerate(NODES)}


@dataclass(frozen=True)
class JourneyFilters:
    season: Season | None = None
    year: int | None = None
    role_type: RoleType | None = None
    # Inclusive bounds on application_date.
    date_from: date | None = None
    date_to: date | None = None
    no_response_days: int = 30


def journey_for_owner(
    owner_id: str,
    repository: ApplicationRepository,
    filters: JourneyFilters,
    now: datetime,
) -> Journey:
    applications: list[Application] = []
    cursor = None
    while True:
        page = repository.list(owner_id=owner_id, limit=100, cursor=cursor)
        applications.extend(page.items)
        if page.next_cursor is None:
            break
        cursor = page.next_cursor
    events = repository.list_owner_events_by_application(owner_id=owner_id)
    return build_journey(
        applications, lambda application_id: events.get(application_id, []), filters, now
    )


def build_journey(
    applications: Iterable[Application],
    events_for: Callable[[str], list[ApplicationEvent]],
    filters: JourneyFilters,
    now: datetime,
) -> Journey:
    buckets: dict[BucketKey, list[str]] = {key: [] for key in BUCKET_LABELS}
    links: dict[tuple[str, str], list[str]] = defaultdict(list)
    remaining: Counter[str] = Counter()
    flow_total = 0
    status_event_count = 0
    status_history: list[JourneyStatusHistory] = []

    for application in applications:
        scope = _scope(application, filters)
        if scope is None:
            continue
        history = sorted(
            (event for event in events_for(application.application_id)
             if "status" in event.changes),
            key=lambda event: (event.occurred_at, event.event_id),
        )
        if history:
            status_history.append(JourneyStatusHistory(
                application_id=application.application_id,
                changes=[
                    JourneyStatusChange(
                        at=event.occurred_at,
                        from_status=event.changes["status"].before,
                        to_status=event.changes["status"].after,
                        origin=event.origin,
                    )
                    for event in history
                ],
            ))
        if scope != "flow":
            buckets[scope].append(application.application_id)
            continue
        status_event_count += len(history)
        path = _path(
            application, application.status, history, filters.no_response_days, now
        )
        for edge in pairwise(path):
            links[edge].append(application.application_id)
        remaining[path[-1]] += 1
        flow_total += 1

    inflow: Counter[str] = Counter({ROOT: flow_total})
    for (_, target), ids in links.items():
        inflow[target] += len(ids)
    nodes = [
        JourneyNode(
            id=node_id,
            label=info.label,
            kind=info.kind,
            stage=info.stage,
            outcome=info.outcome,
            column=info.column,
            value=inflow[node_id],
            remaining=remaining[node_id],
        )
        for node_id, info in NODES.items()
        if node_id == ROOT or inflow[node_id] > 0
    ]
    ordered_links = sorted(
        links.items(), key=lambda item: (NODE_ORDER[item[0][0]], NODE_ORDER[item[0][1]])
    )
    excluded = [
        JourneyBucket(key=key, label=label, count=len(buckets[key]),
                      application_ids=sorted(buckets[key]))
        for key, label in BUCKET_LABELS.items()
    ]
    return Journey(
        as_of=now,
        no_response_days=filters.no_response_days,
        total=flow_total + sum(bucket.count for bucket in excluded),
        flow_total=flow_total,
        status_event_count=status_event_count,
        nodes=nodes,
        links=[
            JourneyLink(source=source, target=target, value=len(ids),
                        application_ids=sorted(ids))
            for (source, target), ids in ordered_links
        ],
        excluded=excluded,
        status_history=sorted(status_history, key=lambda item: item.application_id),
    )


def _scope(application: Application, filters: JourneyFilters) -> BucketKey | Literal["flow"] | None:
    """None when a known value contradicts a filter (out of scope); otherwise the
    first unknown filter dimension, unknown status, or "flow"."""
    unknown: list[BucketKey] = []
    for wanted, actual in ((filters.season, application.season), (filters.year, application.year)):
        if wanted is None:
            continue
        if actual is None:
            unknown.append("unknown_cycle")
        elif actual != wanted:
            return None
    if filters.role_type is not None:
        role_type = application.role_type or RoleType.UNKNOWN
        if role_type != filters.role_type:
            if role_type != RoleType.UNKNOWN:
                return None
            unknown.append("unknown_role_type")
    if filters.date_from is not None or filters.date_to is not None:
        applied_on = application.application_date
        if applied_on is None:
            unknown.append("unknown_date")
        elif (filters.date_from is not None and applied_on < filters.date_from) or (
            filters.date_to is not None and applied_on > filters.date_to
        ):
            return None
    if unknown:
        return unknown[0]
    if application.status is None:
        return "unknown_status"
    return "flow"


def _stage_id(status: ApplicationStatus) -> str:
    # The owner's offer outcomes reach Offer and end at its outcome nodes.
    if status in OFFER_OUTCOMES:
        return "offer"
    return status.value


def _round_stages(application: Application) -> list[str]:
    """Interview stages the row's known round shows it reached (none if unknown)."""
    interview_round = application.interview_round
    if interview_round is None or application.status not in INTERVIEW_ROUND_STATUSES:
        return []
    return ["interviewing"] + [
        stage for lowest, stage in reversed(ROUND_STAGES) if interview_round >= lowest
    ]


def _path(
    application: Application,
    current: ApplicationStatus,
    history: list[ApplicationEvent],
    no_response_days: int,
    now: datetime,
) -> list[str]:
    # (status, may_lower): a `created` event only ever adds. In a merged row it
    # can be a duplicate's creation, which says nothing about the kept row.
    steps = [
        (ApplicationStatus(event.changes["status"].after),
         event.event_type != EventType.CREATED)
        for event in history
        if event.changes["status"].after is not None
    ]
    reached = [ROOT]
    exit_outcome: Outcome | None = None
    for status, may_lower in [*steps, (current, True)]:
        if status in EXITS:
            exit_outcome = EXITS[status]
            continue
        stage = _stage_id(status)
        if RANK[stage] <= RANK[reached[-1]] and not may_lower:
            continue
        reached = [step for step in reached if RANK[step] <= RANK[stage]]
        if reached[-1] != stage:
            reached.append(stage)
        exit_outcome = OFFER_OUTCOMES.get(status)

    reached = sorted({*reached, *_round_stages(application)}, key=RANK.__getitem__)
    top = reached[-1]
    outcomes = STAGES[RANK[top]].outcomes
    if exit_outcome is not None:
        return [*reached, f"{top}.{exit_outcome}"]
    if "no_response" in outcomes:
        last_change = max(
            (event.occurred_at for event in history), default=application.created_at
        )
        if now - last_change >= timedelta(days=no_response_days):
            return [*reached, f"{top}.no_response"]
    if "waiting" in outcomes:
        return [*reached, f"{top}.waiting"]
    return reached
