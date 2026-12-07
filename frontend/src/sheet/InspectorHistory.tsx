import { useId, useState } from "react";

import { undoAiChange } from "../api/client";
import type { AiChange, ApplicationEvent, ApplicationStatus, EventOrigin, EventType, FieldValue } from "../api/types";
import { StatusChip } from "../applications/StatusChip";
import { sourceEmailUrl } from "../applications/history";
import { FIELD_LABELS, STATUS_LABELS, formatFieldValue } from "../applications/labels";
import { formatDate, formatDateTime } from "../format/dates";
import { aiChangeError } from "./aiMarkers";

const EVENT_LABELS: Record<EventType, string> = {
  created: "Created",
  updated: "Updated",
  deleted: "Deleted",
  attached: "Attached email",
  merged: "Merged",
};

const ORIGIN_LABELS: Record<EventOrigin, string> = { user: "you", rules: "email rules", ai: "AI" };
const ORIGIN_BADGES: Record<EventOrigin, string> = { user: "You", rules: "Rules", ai: "AI" };

/** Where a row came from, by the origin of its created event. */
export const ORIGIN_SOURCES: Record<EventOrigin, string> = { user: "Added by you", rules: "Created by email rules", ai: "Created by AI" };

const FIELD_ORDER = Object.keys(FIELD_LABELS);

function isStatus(value: FieldValue): value is ApplicationStatus {
  return typeof value === "string" && Object.prototype.hasOwnProperty.call(STATUS_LABELS, value);
}

function Value({ field, value, before = false }: { field: string; value: FieldValue; before?: boolean }) {
  if (field === "status" && (value === null || isStatus(value))) return <StatusChip status={value} />;
  const text = field === "application_date" && typeof value === "string" ? formatDate(value) : formatFieldValue(field, value);
  return <span className={before ? "inspector-before" : "inspector-after"}>{text}</span>;
}

/** One history event: who made it (You / Rules / AI), when, each field's before → after, its email and Undo. */
export function HistoryEntry({ event, undoable, onUndone }: { event: ApplicationEvent; undoable?: AiChange; onUndone: (change: AiChange) => Promise<void> }) {
  const titleId = useId();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function undo() {
    if (!undoable) return;
    setBusy(true);
    setError(null);
    try {
      await undoAiChange(undoable.message_id);
      await onUndone(undoable);
    } catch (caught) {
      setError(aiChangeError(caught, undoable));
    } finally {
      setBusy(false);
    }
  }

  const changes = Object.entries(event.changes)
    .filter(([, change]) => change.before !== change.after)
    .sort(([a], [b]) => FIELD_ORDER.indexOf(a) - FIELD_ORDER.indexOf(b));
  return (
    <li className="inspector-event" data-origin={event.origin}>
      <span className="inspector-badge" aria-hidden="true">{ORIGIN_BADGES[event.origin]}</span>
      <div className="inspector-event__body">
        <p className="inspector-event__title">
          <span id={titleId}>{EVENT_LABELS[event.event_type]} by {ORIGIN_LABELS[event.origin]}</span>
          <time dateTime={event.occurred_at} title={formatDateTime(event.occurred_at)}>{formatDate(event.occurred_at)}</time>
        </p>
        {(changes.length > 0 || event.merge_resolutions) && <ul className="inspector-changes">
          {changes.map(([field, change]) => (
            <li key={field}>
              {FIELD_LABELS[field] ?? field}:{" "}
              {event.event_type !== "created" && <><Value field={field} value={change.before} before /> → </>}
              <Value field={field} value={change.after} />
            </li>
          ))}
          {Object.entries(event.merge_resolutions ?? {}).map(([field, choice]) => (
            <li key={`choice-${field}`}>{FIELD_LABELS[field] ?? field}: chose {choice === "keep" ? "retained application" : "duplicate application"}</li>
          ))}
        </ul>}
        {event.merged_application_id && <p className="inspector-event__meta">Includes the duplicate application’s history.</p>}
        {(event.thread_id || event.source_message_id || undoable) && <p className="inspector-event__actions">
          {event.thread_id ? (
            <a href={sourceEmailUrl(event.thread_id)} target="_blank" rel="noopener noreferrer">Open email</a>
          ) : event.source_message_id ? <span className="inspector-event__meta">Linked to email</span> : null}
          {undoable && <button type="button" className="link" aria-describedby={titleId} disabled={busy} onClick={() => void undo()}>Undo</button>}
        </p>}
        {error && <p role="alert" className="error">{error}</p>}
      </div>
    </li>
  );
}
