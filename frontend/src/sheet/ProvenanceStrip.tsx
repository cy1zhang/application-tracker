import { useEffect, useRef, useState } from "react";

import { listApplicationEvents } from "../api/client";
import type { Application, ApplicationEvent, EventOrigin, FieldValue } from "../api/types";
import { StatusChip } from "../applications/StatusChip";
import { sourceEmailUrl } from "../applications/history";
import { FIELD_LABELS, formatFieldValue } from "../applications/labels";
import { formatDate, formatDateTime } from "../format/dates";
import { displayValue } from "./EditableCell";
import type { GridColumn } from "./columns";

type Props = {
  application: Application | null;
  column: GridColumn | null;
  /** Spreadsheet reference of the active cell, such as "D4". */
  cellRef: string | null;
  /** Opens the row's history (where automated changes can be undone). */
  onViewHistory?: (applicationId: string) => void;
};

const ORIGIN_LABELS: Record<EventOrigin, string> = { user: "you", rules: "rules", ai: "AI" };

/** Fields recorded in history for each column; Last update reflects a change to any field. */
const COLUMN_FIELDS: Record<GridColumn["key"], readonly string[]> = {
  company: ["company"],
  role: ["role"],
  cycle: ["season", "year"],
  status: ["status"],
  interview_round: ["interview_round"],
  role_type: ["role_type"],
  application_date: ["application_date"],
  updated_at: Object.keys(FIELD_LABELS),
};

// Wait briefly before fetching, so arrowing through rows doesn't request every row passed over.
const HISTORY_DELAY_MS = 150;

type HistoryResult = ApplicationEvent[] | "error";

function historyKey(application: Application) {
  return `${application.application_id}:${application.version}`;
}

/** Loads an application's history once per version (an edit or sync bumps it) and keeps earlier results. */
function useHistory(application: Application | null): HistoryResult | "loading" | null {
  const [results, setResults] = useState<ReadonlyMap<string, HistoryResult>>(new Map());
  const requested = useRef(new Set<string>());
  const applicationId = application?.application_id ?? null;
  const key = application ? historyKey(application) : null;

  useEffect(() => {
    if (applicationId === null || key === null || requested.current.has(key)) return;
    const timer = setTimeout(() => {
      requested.current.add(key);
      listApplicationEvents(applicationId).then(
        (events) => setResults((current) => new Map(current).set(key, events)),
        () => {
          requested.current.delete(key);
          setResults((current) => new Map(current).set(key, "error"));
        },
      );
    }, HISTORY_DELAY_MS);
    return () => clearTimeout(timer);
  }, [applicationId, key]);

  if (key === null) return null;
  return results.get(key) ?? "loading";
}

function formatValue(field: string, value: FieldValue): string {
  return field === "application_date" && typeof value === "string" ? formatDate(value) : formatFieldValue(field, value);
}

function Provenance({ events, fields, applicationId }: { events: ApplicationEvent[]; fields: readonly string[]; applicationId: string }) {
  // Events arrive oldest first; the latest one that changed any of the column's fields explains its value. History
  // includes merged duplicates' events, which never set this row's values (the merge event itself is this row's).
  const latest = [...events].reverse().filter((event) => event.application_id === applicationId).find((event) => fields.some((field) => {
    const change = event.changes[field];
    return change !== undefined && change.before !== change.after;
  }));
  if (!latest) return <span className="sheet-strip-muted">No recorded change</span>;
  const changed = fields.filter((field) => latest.changes[field] && latest.changes[field].before !== latest.changes[field].after);
  const fromEmail = Boolean(latest.source_message_id || latest.thread_id);
  const origin = ORIGIN_LABELS[latest.origin] as string | undefined;
  return <>
    {latest.event_type === "created" ? <span>Created</span> : changed.map((field, index) => {
      const { before, after } = latest.changes[field];
      return <span key={field} className="sheet-strip-change">
        {fields.length > 1 && `${FIELD_LABELS[field] ?? field}: `}
        <span className="sheet-strip-before">{formatValue(field, before)}</span>
        <span aria-hidden="true">→</span>
        <strong>{formatValue(field, after)}</strong>
        {index < changed.length - 1 && ", "}
      </span>;
    })}
    <span>· {fromEmail ? "from email " : ""}<time dateTime={latest.occurred_at} title={formatDateTime(latest.occurred_at)}>{formatDate(latest.occurred_at)}</time></span>
    {origin && <span className="sheet-strip-origin" data-origin={latest.origin}>· by {origin}</span>}
    {latest.thread_id && <a className="sheet-strip-email" href={sourceEmailUrl(latest.thread_id)} target="_blank" rel="noopener noreferrer">Open email</a>}
  </>;
}

/** Formula bar for the active cell: where it is, what it holds, and the latest recorded change behind it. */
export function ProvenanceStrip({ application, column, cellRef, onViewHistory }: Props) {
  const history = useHistory(application && column ? application : null);

  return <section className="sheet-strip" aria-label="Selected cell details">
    {application === null || column === null ? (
      <p className="sheet-strip-empty">Select a cell to see where its value came from.</p>
    ) : <>
      <span className="sheet-strip-ref" aria-label="Selected cell">{cellRef}</span>
      <span className="sheet-strip-field">{column.label}</span>
      <span className="sheet-strip-value">
        {column.key === "status" ? <StatusChip status={application.status} />
          : column.field === null ? formatDateTime(application.updated_at)
          : displayValue(application, column.field)}
      </span>
      <span className="sheet-strip-provenance" aria-live="polite">
        {history === "loading" ? <span className="sheet-strip-muted">Loading history…</span>
          : history === "error" ? <span className="sheet-strip-muted">Couldn't load history</span>
          : history !== null && <Provenance events={history} fields={COLUMN_FIELDS[column.key]} applicationId={application.application_id} />}
      </span>
      {onViewHistory && <span className="sheet-strip-history">
        <button type="button" className="link" onClick={() => onViewHistory(application.application_id)}>View history</button>
      </span>}
    </>}
  </section>;
}
