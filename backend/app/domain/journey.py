from datetime import datetime
from typing import Literal

from pydantic import BaseModel

Outcome = Literal["rejected", "withdrawn", "no_response", "waiting"]
BucketKey = Literal["unknown_cycle", "unknown_role_type", "unknown_date", "unknown_status"]


class JourneyNode(BaseModel):
    id: str
    label: str
    kind: Literal["stage", "outcome"]
    # The stage this node is (kind=stage) or exits from (kind=outcome).
    stage: str
    outcome: Outcome | None
    column: int
    # Applications flowing into the node; the root's value is flow_total.
    value: int
    # Applications whose path ends at this node.
    remaining: int


class JourneyLink(BaseModel):
    source: str
    target: str
    value: int
    application_ids: list[str]


class JourneyBucket(BaseModel):
    key: BucketKey
    label: str
    count: int
    application_ids: list[str]


class Journey(BaseModel):
    as_of: datetime
    no_response_days: int
    # Rows in scope: flow_total plus every excluded bucket.
    total: int
    flow_total: int
    status_event_count: int
    nodes: list[JourneyNode]
    links: list[JourneyLink]
    excluded: list[JourneyBucket]
