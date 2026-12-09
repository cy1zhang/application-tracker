"""Recent automation changes per row and field, from the owner's audit events.

For each active row and field, the latest event that changed the field decides:
it is listed only if rules or the AI made it, inside the window, and the row
still holds its value. A later user edit or AI undo (a user event) therefore
hides it. Merged-away duplicates' events count for the kept row; in the merge
event itself only the conflicts the owner resolved count as their change (a
value filled in from the duplicate keeps the duplicate's history).
"""

from datetime import datetime, timedelta

from app.domain.applications import (
    Application,
    ApplicationEvent,
    EventOrigin,
    EventType,
    RecentChange,
)
from app.repositories.applications import ApplicationRepository

AUTOMATION = {EventOrigin.RULES, EventOrigin.AI}


def recent_changes_for_owner(
    owner_id: str, repository: ApplicationRepository, now: datetime, *, days: int
) -> list[RecentChange]:
    applications: list[Application] = []
    cursor = None
    while True:
        page = repository.list(owner_id=owner_id, limit=100, cursor=cursor)
        applications.extend(page.items)
        if page.next_cursor is None:
            break
        cursor = page.next_cursor
    events = repository.list_owner_events_by_application(owner_id=owner_id)
    since = now - timedelta(days=days)
    changes = [
        change
        for application in applications
        for change in _recent(application, events.get(application.application_id, []), since)
    ]
    return sorted(changes, key=lambda change: (change.application_id, change.field))


def _fields(event: ApplicationEvent) -> set[str]:
    if event.event_type == EventType.MERGED:
        return set(event.merge_resolutions or {})
    return set(event.changes)


def _recent(
    application: Application, events: list[ApplicationEvent], since: datetime
) -> list[RecentChange]:
    latest: dict[str, ApplicationEvent] = {}
    for event in events:  # chronological
        for field in _fields(event):
            latest[field] = event
    current = application.model_dump(mode="json")
    return [
        RecentChange(
            application_id=application.application_id,
            field=field,
            origin=event.origin,
            changed_at=event.occurred_at,
            after=event.changes[field].after,
            source_message_id=event.source_message_id,
        )
        for field, event in latest.items()
        if event.origin in AUTOMATION
        and event.occurred_at >= since
        and field in current
        and current[field] == event.changes[field].after
    ]
