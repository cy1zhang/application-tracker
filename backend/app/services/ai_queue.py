from dataclasses import dataclass
from datetime import UTC, datetime
from uuid import uuid4

from botocore.exceptions import BotoCoreError, ClientError

from app.domain.ai import EXTRACTION_JSON_SCHEMA
from app.repositories.dynamodb_email import (
    AutoApplyOff,
    PlanConflict,
    extraction_from_plan,
    is_queued,
)
from app.repositories.dynamodb_reviews import GmailConnectionChanged
from app.services.ai_extraction import (
    InvalidExtraction,
    build_prompt,
    validate_extraction,
)
from app.services.auto_apply import MessageRef, decide
from app.services.local_review_ai import (
    LocalAiConnectionChanged,
    LocalAiInput,
    LocalAiMessageUnavailable,
    LocalAiNotFound,
    LocalAiStale,
    fetch_owner_message,
)
from app.services.plan_apply import enqueue_apply_plan
from app.services.sync_candidates import load_candidates


class QueueUnavailable(Exception):
    """The apply-plan job could not be enqueued."""


@dataclass(frozen=True)
class QueuePage:
    items: list[dict]
    remaining: int


@dataclass(frozen=True)
class PlanResult:
    planned: bool
    executed: bool
    action: str | None
    deferred: bool = False


class AiQueueService:
    def __init__(
        self, *, emails, settings, applications, connections, cipher, oauth, fetch,
        clock=lambda: datetime.now(UTC), publisher=None, queue_url=None,
    ) -> None:
        self._publisher = publisher
        self._queue_url = queue_url
        self._emails = emails
        self._settings = settings
        self._applications = applications
        self._connections = connections
        self._cipher = cipher
        self._oauth = oauth
        self._fetch = fetch
        self._clock = clock

    def _mode(self, owner_id: str) -> str:
        mode = self._settings.get_mode(owner_id)
        if mode == "off":
            raise AutoApplyOff
        return mode

    def backfill(self, owner_id: str) -> int:
        self._mode(owner_id)
        return self._emails.mark_backfill(owner_id)

    def list(self, owner_id: str, limit: int) -> QueuePage:
        self._mode(owner_id)
        queued = self._emails.list_ai_queue(owner_id)
        return QueuePage(
            items=[
                {"message_id": item["source_message_id"], "received_at": item.get("received_at")}
                for item in queued[:limit]
            ],
            remaining=len(queued),
        )

    def prepare(self, owner_id: str, message_id: str) -> LocalAiInput:
        self._mode(owner_id)
        item = self._queued_item(owner_id, message_id)
        message, generation = self._fetch_queued(owner_id, message_id)
        if item.get("thread_id") not in {None, message.thread_id}:
            raise LocalAiStale
        prompt = build_prompt(message, load_candidates(owner_id, self._applications))
        return LocalAiInput(
            system_prompt=prompt.system, user_prompt=prompt.user,
            format=EXTRACTION_JSON_SCHEMA, generation=generation,
        )

    def submit(
        self, owner_id: str, message_id: str, *, generation: int, model: str, raw: object,
        ai_settings_version: int | None = None,
    ) -> PlanResult:
        mode = self._mode(owner_id)
        item = self._emails.get_event_item(owner_id, message_id)
        if item is None:
            raise LocalAiNotFound
        plan = item.get("ai_plan")
        if plan is not None:
            # A saved plan that never executed is retried from the stored map.
            retry = (
                mode == "on" and "executed_at" not in plan
                and "resolution" not in item and "undone_at" not in item
            )
            if not retry:
                raise LocalAiStale
            message, _ = self._fetch_message(owner_id, message_id, generation)
            if item.get("thread_id") not in {None, message.thread_id}:
                raise LocalAiStale
            return self._execute_or_defer(
                owner_id, message, load_candidates(owner_id, self._applications),
                extraction_from_plan(plan),
            )
        if not is_queued(item):
            raise LocalAiNotFound
        message, _ = self._fetch_queued(owner_id, message_id, generation)
        if item.get("thread_id") not in {None, message.thread_id}:
            raise LocalAiStale
        candidates = load_candidates(owner_id, self._applications)
        try:
            extraction = validate_extraction(raw, build_prompt(message, candidates))
        except InvalidExtraction:
            # Bounded retries; the route maps this to a body-free 422.
            self._emails.record_invalid_output(owner_id, message_id)
            raise
        try:
            self._emails.save_plan(
                owner_id, message_id, extraction=extraction, model=model,
                generation=generation, planned_at=self._clock(),
                ai_settings_version=ai_settings_version,
            )
        except GmailConnectionChanged:
            raise LocalAiConnectionChanged from None
        except PlanConflict:
            raise LocalAiStale from None
        if mode != "on":
            return PlanResult(planned=True, executed=False, action=None)
        return self._execute_or_defer(owner_id, message, candidates, extraction)

    def _execute_or_defer(self, owner_id, message, candidates, extraction) -> PlanResult:
        # Older unexecuted plans go first; the apply worker drains in received order.
        backlog = any(
            planned.message_id != message.message_id
            for planned in self._emails.list_planned(owner_id)
        )
        if not backlog:
            return self._execute(owner_id, message, candidates, extraction)
        if self._publisher is None or not self._queue_url:
            raise QueueUnavailable
        try:
            enqueue_apply_plan(self._publisher, self._queue_url, owner_id)
        except (BotoCoreError, ClientError):
            raise QueueUnavailable from None
        return PlanResult(planned=True, executed=False, action=None, deferred=True)

    def _execute(self, owner_id, message, candidates, extraction) -> PlanResult:
        ref = MessageRef(message.message_id, message.thread_id, message.received_at)
        decision = decide(extraction, message_ref=ref, candidates=candidates)
        version = next(
            (
                candidate.application.version for candidate in candidates
                if candidate.application.application_id == decision.application_id
            ),
            None,
        )
        stored = self._emails.execute(
            owner_id, message=ref, subject=message.subject, sender=message.sender,
            decision=decision, extraction=extraction, application_version=version,
            new_application_id=uuid4().hex if decision.action == "create" else None,
            occurred_at=self._clock(), require_mode_on=True,
        )
        # Report what was stored, not what was intended: execute may demote to review.
        if stored.outcome == "applied":
            action = decision.action
        elif decision.action == "ignore" and stored.outcome == "ignored":
            action = "ignore"
        else:
            action = "needs_look"
        return PlanResult(planned=True, executed=True, action=action)

    def _queued_item(self, owner_id: str, message_id: str) -> dict:
        item = self._emails.get_event_item(owner_id, message_id)
        if item is None or not is_queued(item):
            raise LocalAiNotFound
        return item

    def _fetch_queued(self, owner_id, message_id, expected_generation=None):
        try:
            return self._fetch_message(owner_id, message_id, expected_generation)
        except LocalAiMessageUnavailable:
            self._emails.ignore_unavailable_queued(owner_id, message_id)
            raise

    def _fetch_message(self, owner_id, message_id, expected_generation=None):
        return fetch_owner_message(
            connections=self._connections, cipher=self._cipher, oauth=self._oauth,
            fetch=self._fetch, owner_id=owner_id, message_id=message_id,
            expected_generation=expected_generation,
        )
