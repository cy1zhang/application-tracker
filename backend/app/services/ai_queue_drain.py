import json
import os
from collections.abc import Callable, Mapping
from dataclasses import dataclass
from datetime import UTC, datetime
from uuid import uuid4

from botocore.exceptions import BotoCoreError, ClientError

from app.domain.ai import AiProvider
from app.observability import get_logger, log_event
from app.repositories.dynamodb_ai import (
    AiBudgetExhausted,
    AiKeyInvalid,
    AiQueueUnavailable,
    AiSettingsChanged,
)
from app.repositories.dynamodb_email import AutoApplyOff
from app.services.ai_extraction import InvalidExtraction, PromptInput
from app.services.ai_providers import ProviderError
from app.services.ai_queue import AiQueueService, QueueUnavailable
from app.services.credential_crypto import AI_API_KEY, CredentialError
from app.services.local_review_ai import (
    LocalAiConnectionChanged,
    LocalAiMessageUnavailable,
    LocalAiNotFound,
    LocalAiStale,
    LocalAiUnavailable,
)

logger = get_logger(__name__)

AI_DRAIN_MODE = "ai_drain"
PAGE_SIZE = 5
# Matches the sync worker's Lambda timeout, so a crashed drain frees the lease.
LEASE_SECONDS = 600


@dataclass(frozen=True)
class DrainResult:
    requests: int
    # Why the page stopped early; None when it filled up or reached the end.
    stopped: str | None
    remaining: bool = False


def configured_models() -> dict[AiProvider, str]:
    return {
        AiProvider.OPENAI: os.environ.get("AI_MODEL_OPENAI", ""),
        AiProvider.ANTHROPIC: os.environ.get("AI_MODEL_ANTHROPIC", ""),
        AiProvider.GEMINI: os.environ.get("AI_MODEL_GEMINI", ""),
        AiProvider.HUGGING_FACE: os.environ.get("AI_MODEL_HUGGING_FACE", ""),
    }


def enqueue_ai_drain(publisher, queue_url: str | None, owner_id: str) -> bool:
    """Best effort; False when no queue is configured or the send failed."""
    if publisher is None or not queue_url:
        return False
    try:
        publisher.send_message(
            QueueUrl=queue_url,
            MessageBody=json.dumps({"mode": AI_DRAIN_MODE, "owner_id": owner_id}),
        )
    except (BotoCoreError, ClientError):
        log_event(logger, "warning", "ai_drain_enqueue_failed")
        return False
    return True


# Errors that affect only one queued message; the drain moves on.
_SKIP_ITEM = (LocalAiNotFound, LocalAiMessageUnavailable)
# Errors that affect every queued message; the drain stops.
_STOP = {
    LocalAiConnectionChanged: "gmail_changed",
    LocalAiUnavailable: "gmail_unavailable",
    AutoApplyOff: "auto_apply_off",
    QueueUnavailable: "queue_unavailable",
}


def drain_ai_queue_page(
    owner_id: str,
    *,
    service: AiQueueService,
    emails,
    ai_settings,
    auto_apply,
    cipher,
    provider_factory: Callable,
    models: Mapping[AiProvider, str],
    publisher,
    queue_url: str | None,
    clock: Callable[[], datetime],
    page_size: int = PAGE_SIZE,
) -> DrainResult:
    """Analyze the oldest queued messages with the owner's hosted provider.

    Each provider call first reserves one request against the daily limit.
    Logs only the provider name, counts and sanitized categories.
    """
    if auto_apply.get_mode(owner_id) == "off":
        return DrainResult(0, "auto_apply_off")
    runtime = ai_settings.load_runtime(owner_id, models)
    if runtime is None:
        return DrainResult(0, "no_provider")
    if _budget_spent(ai_settings, owner_id, clock()):
        return _finish(runtime, 0, "budget")
    queued = emails.list_ai_queue(owner_id)
    if not queued:
        return DrainResult(0, None)
    try:
        api_key = cipher.decrypt(owner_id, AI_API_KEY, runtime.encrypted_key)
    except CredentialError:
        return _finish(runtime, 0, "credential_unreadable")
    lease_id = uuid4().hex
    if not ai_settings.claim_queue_drain(
        owner_id, lease_id, now=clock(), seconds=LEASE_SECONDS
    ):
        return DrainResult(0, "lease_unavailable")
    try:
        result = _drain(
            owner_id, queued, runtime, api_key, provider_factory(runtime.provider),
            service=service, emails=emails, ai_settings=ai_settings, clock=clock,
            page_size=page_size,
        )
    finally:
        ai_settings.release_queue_drain(owner_id, lease_id)
    # Only a full page that paid for progress continues; the daily limit bounds the chain.
    if result.stopped is None and result.remaining and result.requests > 0:
        enqueue_ai_drain(publisher, queue_url, owner_id)
    return result


def _drain(
    owner_id, queued, runtime, api_key, provider, *, service, emails, ai_settings,
    clock, page_size,
) -> DrainResult:
    requests = 0
    examined = 0
    for item in queued:
        if requests >= page_size:
            break
        examined += 1
        message_id = item["source_message_id"]
        try:
            prepared = service.prepare(owner_id, message_id)
        except tuple(_STOP) as error:
            return _finish(runtime, requests, _stop_reason(error))
        except (*_SKIP_ITEM, LocalAiStale):
            continue
        try:
            ai_settings.reserve_queue_request(
                owner_id, generation=prepared.generation,
                settings_version=runtime.settings_version, now=clock(),
            )
        except AiBudgetExhausted:
            return _finish(runtime, requests, "budget")
        except AiKeyInvalid:
            return _finish(runtime, requests, "invalid_key")
        except AiSettingsChanged:
            return _finish(runtime, requests, "settings_changed")
        except AiQueueUnavailable:
            return _finish(runtime, requests, "gmail_unavailable")
        requests += 1
        try:
            raw = provider.extract(
                api_key, runtime.model,
                PromptInput(prepared.system_prompt, prepared.user_prompt, ()),
            )
        except ProviderError as failure:
            if failure.category == "invalid_output":
                # Bounded: the third invalid output sends the message to review.
                emails.record_invalid_output(owner_id, message_id)
                continue
            if failure.category == "invalid_key":
                ai_settings.mark_key_invalid(owner_id, runtime.settings_version)
            return _finish(runtime, requests, failure.category)
        try:
            service.submit(
                owner_id, message_id, generation=prepared.generation,
                model=runtime.model, raw=raw,
                ai_settings_version=runtime.settings_version,
            )
        except AiSettingsChanged:
            # Disabled, deleted or replaced during the call; the message stays queued.
            return _finish(runtime, requests, "settings_changed")
        except tuple(_STOP) as error:
            return _finish(runtime, requests, _stop_reason(error))
        except (*_SKIP_ITEM, LocalAiStale, InvalidExtraction):
            continue
    return _finish(runtime, requests, None, remaining=examined < len(queued))


def _budget_spent(ai_settings, owner_id: str, now: datetime) -> bool:
    view = ai_settings.public_view(owner_id, now.astimezone(UTC).date().isoformat())
    return view.requests_today >= view.daily_limit


def _stop_reason(error: Exception) -> str:
    return next(reason for kind, reason in _STOP.items() if isinstance(error, kind))


def _finish(runtime, requests: int, stopped: str | None, *, remaining=False) -> DrainResult:
    log_event(
        logger, "info", "ai_drain_page", provider=runtime.provider.value,
        processed=requests, status=stopped or "done",
    )
    return DrainResult(requests, stopped, remaining)
