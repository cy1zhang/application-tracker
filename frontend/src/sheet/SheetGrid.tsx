import { useId, useRef, useState } from "react";

import { undoAiChange, updateApplication } from "../api/client";
import type { AiChange, Application, ApplicationPatch } from "../api/types";
import { UNKNOWN } from "../applications/labels";
import { EditableCell, type EditableField } from "./EditableCell";
import { RowMenu } from "./RowMenu";
import type { SortKey } from "./sorting";
import { aiChangeError } from "./aiMarkers";

const COLUMNS: { key: SortKey; label: string }[] = [
  { key: "company", label: "Company" },
  { key: "role", label: "Role" },
  { key: "cycle", label: "Cycle" },
  { key: "status", label: "Status" },
];

type Props = {
  applications: Application[];
  allApplications?: Application[];
  sortKey: SortKey;
  direction: "asc" | "desc";
  onSort: (key: SortKey) => void;
  onSelect: (applicationId: string) => void;
  onReload: () => Promise<void> | void;
  markers?: Map<string, Map<string, AiChange>>;
  onAiChanged?: () => Promise<void> | void;
  onSaveError?: (application: Application, field: EditableField, message: string) => void;
  onEditStart?: (application: Application, field: EditableField) => void;
};

function markerFor(application: Application, field: EditableField, markers?: Map<string, Map<string, AiChange>>): AiChange | undefined {
  const fields = markers?.get(application.application_id);
  if (field === "cycle") {
    return [fields?.get("season"), fields?.get("year")]
      .filter((change): change is AiChange => change !== undefined)
      .sort((a, b) => b.received_at.localeCompare(a.received_at))[0];
  }
  return fields?.get(field);
}

function MarkedCell({ application, field, change, onSave, onReload, onAiChanged, onSaveError, onEditStart }: {
  application: Application;
  field: EditableField;
  change?: AiChange;
  onSave: (snapshot: Application, patch: ApplicationPatch) => Promise<Application>;
  onReload: () => Promise<void> | void;
  onAiChanged?: () => Promise<void> | void;
  onSaveError?: Props["onSaveError"];
  onEditStart?: Props["onEditStart"];
}) {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [popoverOpen, setPopoverOpen] = useState(false);
  const popoverId = useId();
  const markerRef = useRef<HTMLButtonElement>(null);
  const label = COLUMNS.find((column) => column.key === field)?.label ?? "Cycle";

  async function undo() {
    if (!change) return;
    setBusy(true);
    setError(null);
    try {
      await undoAiChange(change.message_id);
      await onAiChanged?.();
    } catch (caught) {
      setError(aiChangeError(caught, change));
    } finally {
      setBusy(false);
    }
  }

  return <span className={change ? "sheet-value sheet-ai-cell" : "sheet-value"}
    onMouseEnter={() => setPopoverOpen(true)} onMouseLeave={(event) => { if (!event.currentTarget.contains(document.activeElement)) setPopoverOpen(false); }}
    onFocus={() => setPopoverOpen(true)}
    onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget)) setPopoverOpen(false); }}
    onKeyDown={(event) => {
      if (change && event.key === "Escape" && popoverOpen) {
        event.preventDefault();
        event.stopPropagation();
        markerRef.current?.focus();
        setPopoverOpen(false);
      }
    }}>
    <EditableCell application={application} field={field} onSave={onSave} onSaved={onReload} onConflict={onReload} onSaveError={onSaveError} onEditStart={onEditStart} />
    {change && <>
      <button ref={markerRef} type="button" className="sheet-ai-marker" aria-label={`AI change for ${label}`} aria-expanded={popoverOpen} aria-controls={popoverId} onClick={() => setPopoverOpen(true)} />
      <span id={popoverId} className="sheet-ai-popover" hidden={!popoverOpen}>
        <span>{new Date(change.received_at).toLocaleDateString(undefined, { dateStyle: "medium" })}</span>
        {change.source_url && <a href={change.source_url} target="_blank" rel="noopener noreferrer">Open email</a>}
        <button type="button" disabled={busy} onClick={() => void undo()}>Undo</button>
      </span>
    </>}
    {error && <span role="alert" className="sheet-cell-error">{error}</span>}
  </span>;
}

export function SheetGrid({ applications, allApplications = applications, sortKey, direction, onSort, onSelect, onReload, markers, onAiChanged, onSaveError, onEditStart }: Props) {
  const saves = useRef(new Map<string, Promise<Application>>());

  function saveApplication(snapshot: Application, patch: ApplicationPatch) {
    const previous = saves.current.get(snapshot.application_id);
    const send = (latest?: Application) => updateApplication(snapshot.application_id, {
      ...patch,
      expected_version: Math.max(snapshot.version, latest?.version ?? snapshot.version),
    });
    const pending = previous ? previous.then(send, () => send()) : send();
    saves.current.set(snapshot.application_id, pending);
    return pending;
  }

  return (
    <div className="sheet-grid-scroll" role="region" aria-label="Applications grid" tabIndex={0}>
      <table className="sheet-grid">
        <thead><tr>{COLUMNS.map(({ key, label }) => (
          <th key={key} scope="col" aria-sort={sortKey === key ? (direction === "asc" ? "ascending" : "descending") : undefined}>
            <button type="button" onClick={() => onSort(key)}>{label}</button>
          </th>
        ))}<th scope="col" aria-label="Actions" /></tr></thead>
        <tbody>{applications.map((application) => (
          <tr key={application.application_id}>
            <td>
              <MarkedCell onSave={saveApplication} application={application} field="company" change={markerFor(application, "company", markers)} onReload={onReload} onAiChanged={onAiChanged} onSaveError={onSaveError} onEditStart={onEditStart} />
              <button type="button" className="sheet-detail-button" aria-label={`Open details for ${application.company ?? UNKNOWN}`} title="Open details" onClick={() => onSelect(application.application_id)} />
            </td>
            {(["role", "cycle", "status"] as EditableField[]).map((field) => (
              <td key={field} data-status={field === "status" ? application.status : undefined}><MarkedCell onSave={saveApplication} application={application} field={field} change={markerFor(application, field, markers)} onReload={onReload} onAiChanged={onAiChanged} onSaveError={onSaveError} onEditStart={onEditStart} /></td>
            ))}
            <td><RowMenu application={application} candidates={allApplications.filter((item) => item.application_id !== application.application_id)} onChanged={onReload} /></td>
          </tr>
        ))}</tbody>
      </table>
    </div>
  );
}
