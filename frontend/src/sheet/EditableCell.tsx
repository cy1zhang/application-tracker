import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";

import { ApiError, updateApplication } from "../api/client";
import type { Application, ApplicationPatch, ApplicationValues, ApplicationStatus, RoleType, Season } from "../api/types";
import { buildPatch } from "../applications/ApplicationForm";
import { StatusChip } from "../applications/StatusChip";
import { ROLE_TYPE_LABELS, SEASON_LABELS, STATUS_LABELS, UNKNOWN, formatCycle } from "../applications/labels";
import { parseRound, roundAllowed, statusLabelWithRound } from "../applications/statuses";
import { formatDate } from "../format/dates";

export type EditableField = "company" | "role" | "role_type" | "cycle" | "status" | "interview_round" | "application_date";
/** An open editor's draft that leaving would lose: one that can't be saved as typed, or one whose save failed. */
export type DraftState = "unsaveable" | "unsaved" | null;

type Props = {
  application: Application;
  field: EditableField;
  onSave?: (snapshot: Application, patch: ApplicationPatch) => Promise<Application>;
  onSaved: (saved: Application) => Promise<void> | void;
  onConflict: () => Promise<void> | void;
  onSaveError?: (application: Application, field: EditableField, message: string) => void;
  onEditStart?: (application: Application, field: EditableField) => void;
  /** The grid is one Tab stop: only the active cell's button is in the Tab order. */
  tabIndex?: number;
  /** Id of an element describing the cell's value (e.g. the recent-change legend). */
  describedBy?: string;
  /**
   * Told whether the open editor holds a draft leaving would lose: "unsaveable" (a year that isn't a whole number,
   * an invalid round) or "unsaved" (its save failed or conflicted; the editor keeps it). Any other draft is saved on
   * blur, like a cell. Told null on unmount.
   */
  onDraftChange?: (draft: DraftState) => void;
  /** Told of each save as it starts: resolves true once saved, false if it failed and the editor kept the draft. */
  onSavePending?: (save: Promise<boolean>) => void;
  /** Shortcut announced on the edit button (the grid's Shift+Enter opens the row inspector). */
  keyShortcuts?: string;
};

export const EDITABLE_FIELD_LABELS: Record<EditableField, string> = {
  company: "Company",
  role: "Role",
  role_type: "Role type",
  cycle: "Cycle",
  status: "Status",
  interview_round: "Interview round",
  application_date: "Applied",
};

/** Shown for a round the row's status can't hold yet (before interviewing); not an unknown to fill in. */
const NOT_APPLICABLE = "Not applicable";

/** Fields in columns too narrow for a message: in the grid their error opens below the cell instead of wrapping in it. */
const POPOVER_ERROR_FIELDS: ReadonlySet<EditableField> = new Set(["interview_round", "application_date"]);

const CONFLICT_MESSAGE = "Changed elsewhere. Latest loaded; press Enter to save your edit again";

export function displayValue(application: Application, field: EditableField): string {
  switch (field) {
    case "cycle": return formatCycle(application.season, application.year);
    case "role_type": return ROLE_TYPE_LABELS[application.role_type ?? "unknown"];
    // Matches the chip's visible text, so a known round is part of the cell's name.
    case "status": return statusLabelWithRound(application.status, application.interview_round);
    case "application_date": return formatDate(application.application_date);
    case "interview_round":
      if (application.interview_round !== null) return String(application.interview_round);
      return roundAllowed(application.status) ? UNKNOWN : NOT_APPLICABLE;
    default: return application[field] ?? UNKNOWN;
  }
}

function cellContent(application: Application, field: EditableField) {
  if (field === "status") return <StatusChip status={application.status} round={application.interview_round} />;
  const text = displayValue(application, field);
  return field === "interview_round" && text === NOT_APPLICABLE ? <span aria-hidden="true">–</span> : text;
}

export function EditableCell({ application, field, onSave, onSaved, onConflict, onSaveError, onEditStart, tabIndex, describedBy, onDraftChange, onSavePending, keyShortcuts }: Props) {
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState("");
  const [season, setSeason] = useState<Season | "">("");
  const [year, setYear] = useState("");
  // The number inputs' validity.badInput: unparseable text ("1e", "-") reads as "" and must not save as unknown.
  const [valueBadInput, setValueBadInput] = useState(false);
  const [yearBadInput, setYearBadInput] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const errorId = useId();
  const saving = useRef(false);
  const [isSaving, setIsSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const cancelled = useRef(false);
  const original = useRef<Application | null>(null);
  const conflicted = useRef(false);
  const restoreFocus = useRef(false);
  // Whether the open select's value was last moved from the keyboard (type-ahead, arrows), which waits for Enter;
  // a pointer choice in its list saves at once.
  const keyboardChoice = useRef(false);
  const editButton = useRef<HTMLButtonElement>(null);
  const seasonEditor = useRef<HTMLSelectElement>(null);
  const yearEditor = useRef<HTMLInputElement>(null);
  const rowContext = field === "company" ? application.role ?? UNKNOWN
    : field === "role" ? application.company ?? UNKNOWN
    : `${application.company ?? UNKNOWN} · ${application.role ?? UNKNOWN}`;

  useLayoutEffect(() => {
    if (!editing && restoreFocus.current) {
      editButton.current?.focus();
      restoreFocus.current = false;
    }
  }, [editing]);

  // After a 409 the sheet reloads; rebase the open draft onto the latest row so
  // pressing Enter again saves the edit instead of conflicting forever.
  useEffect(() => {
    if (editing && conflicted.current && original.current && application.version !== original.current.version) {
      original.current = { ...application };
      conflicted.current = false;
    }
  }, [application, editing]);

  function startEditing() {
    conflicted.current = false;
    onEditStart?.(application, field);
    original.current = { ...application };
    cancelled.current = false;
    setValue(field === "cycle" ? "" : field === "role_type" ? application.role_type ?? "unknown" : String(application[field] ?? ""));
    setSeason(application.season ?? "");
    setYear(application.year === null ? "" : String(application.year));
    setValueBadInput(false);
    setYearBadInput(false);
    setError(null);
    setFailed(false);
    keyboardChoice.current = false;
    setEditing(true);
  }

  /** The row's values with the editor's draft applied, or why the draft can't be saved. */
  function draftValues(snapshot: Application, draftValue = value): ApplicationValues | string {
    const values: ApplicationValues = {
      company: snapshot.company,
      role: snapshot.role,
      role_type: snapshot.role_type ?? "unknown",
      season: snapshot.season,
      year: snapshot.year,
      status: snapshot.status,
      application_date: snapshot.application_date,
      interview_round: snapshot.interview_round,
    };
    if (field === "company" || field === "role") values[field] = draftValue.trim() || null;
    if (field === "role_type") values.role_type = draftValue as RoleType;
    if (field === "status") values.status = (draftValue || null) as ApplicationStatus | null;
    if (field === "application_date") values.application_date = draftValue || null;
    if (field === "interview_round") {
      const round = parseRound(draftValue, snapshot.status, { stored: snapshot.interview_round, badInput: valueBadInput });
      if (round !== null && typeof round === "object") return round.error;
      values.interview_round = round;
    }
    if (field === "cycle") {
      if (yearBadInput || (year !== "" && !Number.isInteger(Number(year)))) return "Year must be a whole number.";
      values.season = season || null;
      values.year = year === "" ? null : Number(year);
    }
    return values;
  }

  const draft: DraftState = !editing || isSaving || original.current === null ? null
    : typeof draftValues(original.current) === "string" ? "unsaveable"
    : failed ? "unsaved" : null;
  const latestOnDraftChange = useRef(onDraftChange);
  latestOnDraftChange.current = onDraftChange;
  useLayoutEffect(() => {
    latestOnDraftChange.current?.(draft);
  }, [draft]);
  // An editor that goes away (say, its row was deleted) no longer holds anything to warn about.
  useLayoutEffect(() => () => latestOnDraftChange.current?.(null), []);

  /** `draftValue` is the editor's value when it is newer than the last render (a select's change, saved at once). */
  async function save(restoreFocusAfterSave: boolean, draftValue = value) {
    if (saving.current || cancelled.current || original.current === null) return;
    const snapshot = original.current;
    const values = draftValues(snapshot, draftValue);
    if (typeof values === "string") {
      setError(values);
      return;
    }
    const patch = buildPatch(snapshot, values);
    if (patch === null) {
      restoreFocus.current = restoreFocusAfterSave;
      setEditing(false);
      return;
    }
    saving.current = true;
    setIsSaving(true);
    setError(null);
    setFailed(false);
    const pending = send(snapshot, patch, restoreFocusAfterSave);
    onSavePending?.(pending);
    await pending;
  }

  /** Sends the patch; resolves false when the save failed and the editor keeps the draft. */
  async function send(snapshot: Application, patch: ApplicationPatch, restoreFocusAfterSave: boolean): Promise<boolean> {
    let saved: Application | undefined;
    try {
      saved = await (onSave ? onSave(snapshot, patch) : updateApplication(snapshot.application_id, patch));
      restoreFocus.current = restoreFocusAfterSave;
      setEditing(false);
      setError(null);
      await onSaved(saved);
      return true;
    } catch (caught) {
      const conflict = caught instanceof ApiError && caught.status === 409;
      const message = conflict ? CONFLICT_MESSAGE
        : caught instanceof ApiError ? caught.message : "Could not save the application.";
      // The sheet shows its own persistent banner; show the message once.
      if (onSaveError) onSaveError(snapshot, field, message);
      else setError(message);
      setFailed(true);
      if (conflict) {
        conflicted.current = true;
        await onConflict();
      }
      // Saved but the reload after it failed: the editor has closed, so no draft is kept.
      return saved !== undefined;
    } finally {
      saving.current = false;
      setIsSaving(false);
    }
  }

  function focusAdjacent(backward: boolean): boolean {
    const cell = document.activeElement?.closest("td");
    const table = cell?.closest("table");
    if (!cell || !table) return false;
    // Tab must skip any cell hidden with display: none.
    const cells = Array.from(table.querySelectorAll("tbody td")).filter((item) => item.querySelector("[data-sheet-cell]") && getComputedStyle(item).display !== "none");
    const next = cells[cells.indexOf(cell) + (backward ? -1 : 1)];
    const button = next?.querySelector<HTMLButtonElement>("[data-sheet-cell] > button");
    if (!button) return false;
    button.focus();
    return true;
  }

  function handleKeyDown(event: KeyboardEvent<HTMLSpanElement>) {
    if (saving.current) return;
    if (!editing) {
      // Shift+Enter is left to the grid, where it opens the row inspector.
      if (event.key === "Enter" && !event.shiftKey) {
        event.preventDefault();
        startEditing();
      }
      return;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      cancelled.current = true;
      restoreFocus.current = true;
      setEditing(false);
      setError(null);
    } else if (event.key === "Enter") {
      event.preventDefault();
      void save(true);
    } else if (event.key === "Tab") {
      if (field === "cycle" && event.target === seasonEditor.current && !event.shiftKey) {
        event.preventDefault();
        yearEditor.current?.focus();
      } else if (field === "cycle" && event.target === yearEditor.current && event.shiftKey) {
        event.preventDefault();
        seasonEditor.current?.focus();
      } else if (focusAdjacent(event.shiftKey)) {
        event.preventDefault();
        void save(false);
      }
    }
  }

  return (
    <span data-sheet-cell className="sheet-cell" onKeyDown={handleKeyDown} onBlur={(event) => {
      if (editing && !cancelled.current && !event.currentTarget.contains(event.relatedTarget)) void save(event.relatedTarget === null);
    }}>
      {editing ? field === "cycle" ? (
        <span className="sheet-cycle-editor">
          <select disabled={isSaving} aria-busy={isSaving} ref={seasonEditor} aria-label="Season" value={season} onChange={(event) => setSeason(event.target.value as Season | "")} autoFocus>
            <option value="">{UNKNOWN}</option>
            {(Object.keys(SEASON_LABELS) as Season[]).map((option) => <option key={option} value={option}>{SEASON_LABELS[option]}</option>)}
          </select>
          <input disabled={isSaving} aria-busy={isSaving} ref={yearEditor} aria-label="Year" type="number" step={1} value={year} onChange={(event) => setYear(event.target.value)} onInput={(event) => setYearBadInput(event.currentTarget.validity.badInput)} />
        </span>
      ) : field === "role_type" || field === "status" ? (
        <select
          disabled={isSaving} aria-busy={isSaving} aria-label={EDITABLE_FIELD_LABELS[field]} value={value} autoFocus
          onKeyDown={() => { keyboardChoice.current = true; }}
          onPointerDown={() => { keyboardChoice.current = false; }}
          onMouseDown={() => { keyboardChoice.current = false; }}
          onChange={(event) => {
            setValue(event.target.value);
            if (!keyboardChoice.current) void save(true, event.target.value);
          }}
        >
          {field === "status" && <option value="">{UNKNOWN}</option>}
          {field === "role_type"
            ? (Object.keys(ROLE_TYPE_LABELS) as RoleType[]).map((option) => <option key={option} value={option}>{ROLE_TYPE_LABELS[option]}</option>)
            : (Object.keys(STATUS_LABELS) as ApplicationStatus[]).map((option) => <option key={option} value={option}>{STATUS_LABELS[option]}</option>)}
        </select>
      ) : (
        <input disabled={isSaving} aria-busy={isSaving} maxLength={field === "company" || field === "role" ? 200 : undefined} aria-label={EDITABLE_FIELD_LABELS[field]} type={field === "application_date" ? "date" : field === "interview_round" ? "number" : "text"} {...(field === "interview_round" ? { min: 1, max: 99, step: 1, inputMode: "numeric" as const } : {})} value={value} onChange={(event) => setValue(event.target.value)} onInput={(event) => setValueBadInput(event.currentTarget.validity.badInput)} aria-describedby={error ? errorId : undefined} autoFocus />
      ) : (
        <button ref={editButton} type="button" tabIndex={tabIndex} className="sheet-cell-button" aria-label={`Edit ${EDITABLE_FIELD_LABELS[field]}: ${displayValue(application, field)} (${rowContext})`} aria-describedby={describedBy} aria-keyshortcuts={keyShortcuts} title={`Edit ${EDITABLE_FIELD_LABELS[field]}`} onClick={startEditing}>{cellContent(application, field)}</button>
      )}
      {error && <span id={errorId} role="alert" className={`sheet-cell-error${POPOVER_ERROR_FIELDS.has(field) ? " sheet-cell-error--popover" : ""}`}>{error}</span>}
    </span>
  );
}
