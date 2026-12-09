from datetime import date, datetime
from enum import Enum
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, StringConstraints, model_validator

Name = Annotated[
    str,
    StringConstraints(strip_whitespace=True, min_length=1, max_length=200),
]
FieldValue = str | int | None


class RoleType(str, Enum):
    INTERNSHIP = "internship"
    CO_OP = "co_op"
    FULL_TIME_NEW_GRAD = "full_time_new_grad"
    UNKNOWN = "unknown"


class Season(str, Enum):
    SUMMER = "summer"
    FALL = "fall"
    SPRING = "spring"
    WINTER = "winter"


class ApplicationStatus(str, Enum):
    APPLIED = "applied"
    OA_RECEIVED = "oa_received"
    INTERVIEWING = "interviewing"
    OFFER = "offer"
    OFFER_ACCEPTED = "offer_accepted"
    OFFER_DECLINED = "offer_declined"
    REJECTED = "rejected"
    WITHDRAWN = "withdrawn"


# Offer outcomes are set by the owner only: rules and the AI never propose them.
# Every automation path that names a status draws from AUTOMATION_STATUSES.
MANUAL_ONLY_STATUSES = frozenset({
    ApplicationStatus.OFFER_ACCEPTED, ApplicationStatus.OFFER_DECLINED,
})
AUTOMATION_STATUSES = tuple(
    status for status in ApplicationStatus if status not in MANUAL_ONLY_STATUSES
)
# An interview round can be recorded at interviewing and at every status that can
# follow an interview (a row rejected after round 2 keeps its round).
INTERVIEW_ROUND_STATUSES = frozenset({
    ApplicationStatus.INTERVIEWING,
    ApplicationStatus.OFFER,
    ApplicationStatus.OFFER_ACCEPTED,
    ApplicationStatus.OFFER_DECLINED,
    ApplicationStatus.REJECTED,
    ApplicationStatus.WITHDRAWN,
})
# 1, 2, 3, ...; null is unknown and is never defaulted or inferred. The upper
# bound keeps a typo from becoming a number DynamoDB cannot store.
InterviewRound = Annotated[int, Field(ge=1, le=99, strict=True)]
INTERVIEW_ROUND_ERROR = "Interview round needs status Interviewing or later"


def round_allowed(status: ApplicationStatus | str | None, interview_round: int | None) -> bool:
    """Whether a row may hold this round at this status (no round is always allowed)."""
    return interview_round is None or (
        status is not None and ApplicationStatus(status) in INTERVIEW_ROUND_STATUSES
    )


def automation_may_set_status(
    proposed: ApplicationStatus | str | None,
    current: ApplicationStatus | str | None = None,
) -> bool:
    """The one status guard for automation (rules, AI extraction, reconcile,
    auto-apply, plan apply, accepting an automation proposal, the email writes).

    Automation never writes an offer outcome and never moves a row off one;
    proposing no status is always allowed."""
    if proposed is None:
        return True
    if ApplicationStatus(proposed) in MANUAL_ONLY_STATUSES:
        return False
    return current is None or ApplicationStatus(current) not in MANUAL_ONLY_STATUSES


def automation_may_set_round(
    proposed: int | None,
    current: int | None,
    resulting_status: ApplicationStatus | str | None,
) -> bool:
    """The one round guard for automation: a round comes only with interview
    mail (the row's status after the write is interviewing) and only rises.

    Repeating the current round is allowed (it writes nothing); a lower round
    is not (the owner decides in review)."""
    if proposed is None:
        return True
    if resulting_status is None or ApplicationStatus(resulting_status) != (
        ApplicationStatus.INTERVIEWING
    ):
        return False
    return current is None or proposed >= current


class EventOrigin(str, Enum):
    USER = "user"
    RULES = "rules"
    AI = "ai"


class EventType(str, Enum):
    CREATED = "created"
    UPDATED = "updated"
    DELETED = "deleted"
    ATTACHED = "attached"
    MERGED = "merged"


class ApplicationCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    company: Name
    role: Name
    role_type: RoleType = RoleType.UNKNOWN
    season: Season | None = None
    year: int | None = None
    status: ApplicationStatus
    application_date: date | None = None
    interview_round: InterviewRound | None = None

    @model_validator(mode="after")
    def _round_needs_interview_status(self) -> "ApplicationCreate":
        if not round_allowed(self.status, self.interview_round):
            raise ValueError(INTERVIEW_ROUND_ERROR)
        return self


class ApplicationPatch(BaseModel):
    model_config = ConfigDict(extra="forbid")

    expected_version: int = Field(ge=1)
    company: Name | None = None
    role: Name | None = None
    role_type: RoleType | None = None
    season: Season | None = None
    year: int | None = None
    status: ApplicationStatus | None = None
    application_date: date | None = None
    interview_round: InterviewRound | None = None

    def updates(self) -> dict[str, FieldValue | date]:
        return {
            field: getattr(self, field)
            for field in self.model_fields_set
            if field != "expected_version"
        }

    @model_validator(mode="after")
    def require_change(self) -> "ApplicationPatch":
        if not self.updates():
            raise ValueError("at least one application field is required")
        if "status" in self.model_fields_set and not round_allowed(
            self.status, self.interview_round
        ):
            raise ValueError(INTERVIEW_ROUND_ERROR)
        return self

    def round_allowed_at(self, current_status: ApplicationStatus | str | None) -> bool:
        """Whether a round this patch sets fits the status the row will have after it.

        Only a round the patch sets is checked: a status change never clears or
        rejects the round the row already holds."""
        if "interview_round" not in self.model_fields_set:
            return True
        status = self.status if "status" in self.model_fields_set else current_status
        return round_allowed(status, self.interview_round)


class ApplicationRestore(ApplicationPatch):
    """Undo's exact restoration of the values a row held before an AI change.

    Built only on the server from a stored change record, never from a request
    body. A row may legitimately hold a round at an early status (a status
    change never clears or rejects the round it holds), so restoring that
    stored status and round is not re-checked against the round rule; the
    version guard and audit event still apply."""

    @model_validator(mode="after")
    def require_change(self) -> "ApplicationRestore":
        if not self.updates():
            raise ValueError("at least one application field is required")
        return self

    def round_allowed_at(self, current_status: ApplicationStatus | str | None) -> bool:
        return True


class MergeRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    duplicate_id: str = Field(min_length=1)
    expected_keep_version: int = Field(ge=1)
    expected_duplicate_version: int = Field(ge=1)
    resolutions: dict[str, Literal["keep", "duplicate"]] = Field(default_factory=dict)


class Application(BaseModel):
    application_id: str
    company: str | None
    role: str | None
    role_type: RoleType | None
    season: Season | None
    year: int | None
    status: ApplicationStatus | None
    application_date: date | None
    # Rows stored before rounds existed have no attribute: unknown.
    interview_round: int | None = None
    created_at: datetime
    updated_at: datetime
    version: int = Field(ge=1)


class ApplicationPage(BaseModel):
    items: list[Application]
    next_cursor: str | None


class FieldChange(BaseModel):
    before: FieldValue
    after: FieldValue


class ApplicationEvent(BaseModel):
    event_id: str
    application_id: str
    event_type: EventType
    origin: EventOrigin
    occurred_at: datetime
    changes: dict[str, FieldChange]
    source_message_id: str | None = None
    thread_id: str | None = None
    requisition_id: str | None = None
    merged_application_id: str | None = None
    merge_resolutions: dict[str, Literal["keep", "duplicate"]] | None = None


class RecentChange(BaseModel):
    """The latest change to one field of a row, made by automation (rules or AI),
    that no later event has overridden and that the row still holds."""

    application_id: str
    field: str
    origin: Literal[EventOrigin.RULES, EventOrigin.AI]
    changed_at: datetime
    after: FieldValue
    source_message_id: str | None
