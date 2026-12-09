import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";

import { listApplicationEvents } from "../api/client";
import type { AiChange, Application, ApplicationEvent, ReviewItem } from "../api/types";
import { MergeForm } from "../applications/MergeForm";
import { StatusChip } from "../applications/StatusChip";
import { FIELD_LABELS, UNKNOWN, formatCycle, formatFieldValue } from "../applications/labels";
import { TriageCard } from "../reviews/ReviewCard";
import { ReviewFeedback, useReviewActions } from "../reviews/useReviewActions";
import { EDITABLE_FIELD_LABELS, EditableCell, type DraftState, type EditableField } from "./EditableCell";
import { HistoryEntry, ORIGIN_SOURCES } from "./InspectorHistory";
import { canUndoAiChange } from "./aiMarkers";
import type { SaveApplication } from "./rowSaves";

type Props = {
  applicationId: string;
  /** The row as the sheet last loaded it; null once it is gone from the sheet (deleted, merged away). */
  application: Application | null;
  applications: Application[];
  /** Pending decision reviews linked to this row. */
  reviews: ReviewItem[];
  /** Whether the grid currently shows the row (filters may hide it). */
  inView: boolean;
  aiChanges: AiChange[];
  /** After an AI change is undone: reloads the grid, the AI change list and the queue. */
  onAiChanged: () => Promise<void>;
  onReload: () => Promise<void> | void;
  /** The sheet's row-save queue, shared with the grid so edits to one row from either are sent in turn. */
  saveApplication: SaveApplication;
  onSaveError?: (application: Application, field: EditableField, message: string) => void;
  onEditStart?: (application: Application, field: EditableField) => void;
  /** The fields whose editor holds a draft leaving would lose: unsaveable as typed, or its save failed. Other
   *  drafts save on blur, like cells. */
  onDraftChange: (drafts: InspectorDrafts) => void;
  /** Told of each field save as it starts: resolves to the field if the save failed and its draft was kept. */
  onSavePending: (save: Promise<EditableField | null>) => void;
  /** Closes the panel; `removed` skips the unsaved-change check because the row no longer exists. */
  onClose: (removed?: boolean) => void;
  /** Bumped each time the panel is opened; focus then moves to its heading. */
  focusRequest: number;
  /** Kept mounted but hidden while another page is shown, so an unsaved edit survives navigation. */
  hidden?: boolean;
};

export type InspectorDrafts = Partial<Record<EditableField, Exclude<DraftState, null>>>;

const FIELDS: { field: EditableField; wide?: boolean }[] = [
  { field: "company", wide: true },
  { field: "role", wide: true },
  { field: "status" },
  { field: "interview_round" },
  { field: "role_type" },
  { field: "cycle" },
  { field: "application_date" },
];

function needsInput(application: Application, field: EditableField): boolean {
  if (field === "cycle") return application.season === null && application.year === null;
  return field === "status" && application.status === null;
}

/** Loads the row's history, again whenever the row's version changes or `revision` is bumped. */
function useEvents(applicationId: string, version: number | undefined, revision: number) {
  const [events, setEvents] = useState<ApplicationEvent[] | "loading" | "error">("loading");
  useEffect(() => {
    if (version === undefined) return;
    let current = true;
    listApplicationEvents(applicationId).then(
      (loaded) => { if (current) setEvents(loaded); },
      () => { if (current) setEvents("error"); },
    );
    return () => { current = false; };
  }, [applicationId, version, revision]);
  return events;
}

/** Side panel for one row: its fields (edited like cells), pending reviews, and history with Undo. */
export function Inspector({
  applicationId, application, applications, reviews, inView, aiChanges, onAiChanged, onReload, saveApplication,
  onSaveError, onEditStart, onDraftChange, onSavePending, onClose, focusRequest, hidden = false,
}: Props) {
  const titleId = useId();
  const roleId = useId();
  const historyId = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const lastKnown = useRef(application);
  if (application) lastKnown.current = application;
  const shown = application ?? lastKnown.current;
  const [revision, setRevision] = useState(0);
  const events = useEvents(applicationId, application?.version, revision);
  const [merging, setMerging] = useState(false);
  const mergeButton = useRef<HTMLButtonElement>(null);
  const refocusMerge = useRef(false);
  const drafts = useRef<InspectorDrafts>({});
  const actions = useReviewActions(async () => { await onReload(); });
  const others = applications.filter((item) => item.application_id !== applicationId);
  // A review answered a moment ago is gone from the panel before the reload that drops it from the list.
  const pendingReviews = reviews.filter((review) => !actions.resolved.has(review.message_id));

  useEffect(() => {
    heading.current?.focus();
  }, [focusRequest]);

  // A cancelled merge form unmounts with focus inside it; the button that opened it takes focus back.
  useEffect(() => {
    if (merging || !refocusMerge.current) return;
    refocusMerge.current = false;
    mergeButton.current?.focus();
  }, [merging]);

  function cancelMerge() {
    refocusMerge.current = true;
    setMerging(false);
  }

  function draftChanged(field: EditableField, draft: DraftState) {
    if ((drafts.current[field] ?? null) === draft) return;
    const next = { ...drafts.current };
    if (draft === null) delete next[field];
    else next[field] = draft;
    drafts.current = next;
    onDraftChange(next);
  }

  async function undone(change: AiChange) {
    await onAiChanged();
    // Undoing a created row deletes it, so there is nothing left to inspect.
    if (change.action === "created") {
      onClose(true);
      return;
    }
    setRevision((current) => current + 1);
    // The Undo button goes away with the change; the focused notice keeps keyboard users in the panel.
    const reverted = Object.entries(change.changes).map(([field, { before }]) => `${FIELD_LABELS[field] ?? field} back to ${formatFieldValue(field, before)}`);
    actions.announce(`Undid the AI change: ${reverted.join(", ")}.`);
  }

  function handleKeyDown(event: KeyboardEvent<HTMLElement>) {
    if (event.key !== "Escape" || event.defaultPrevented) return;
    event.preventDefault();
    // Escape inside a nested form cancels that form only, as in a field editor: a pending review's open action
    // (edit, create, row search) or the merge form. Their drafts aren't known to the panel's discard check.
    const target = event.target as HTMLElement;
    const review = target.closest<HTMLElement>(".inspector-review");
    if (review && review.dataset.messageId === actions.active?.messageId) {
      actions.cancel();
      review.querySelector<HTMLElement>(".triage-card")?.focus();
      return;
    }
    if (merging && target.closest(".merge-form")) {
      cancelMerge();
      return;
    }
    onClose();
  }

  if (shown === null) return null;
  const created = Array.isArray(events) ? events.find((event) => event.event_type === "created" && event.application_id === applicationId) : undefined;
  const source = events === "loading" ? "Loading…" : created ? ORIGIN_SOURCES[created.origin] : UNKNOWN;
  const eventCount = Array.isArray(events) ? events.length : 0;

  return (
    <aside className="inspector" aria-labelledby={`${titleId} ${roleId}`} hidden={hidden} onKeyDown={handleKeyDown}>
      <div className="inspector-head">
        <StatusChip status={shown.status} round={shown.interview_round} />
        <span className="inspector-cycle">
          {shown.season === null && shown.year === null ? "Cycle unknown" : `Cycle: ${formatCycle(shown.season, shown.year)}`}
        </span>
        <button type="button" className="inspector-close" aria-label="Close inspector" onClick={() => onClose()}>
          <svg aria-hidden="true" width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="1.6"><path d="M3 3l8 8M11 3l-8 8" /></svg>
        </button>
      </div>
      <h2 id={titleId} ref={heading} tabIndex={-1} className="inspector-title">{shown.company ?? UNKNOWN}</h2>
      <p id={roleId} className="inspector-role">{shown.role ?? UNKNOWN}</p>
      {application === null ? (
        <p role="status" className="inspector-note">This row is no longer in your sheet.</p>
      ) : <>
        {!inView && <p role="status" className="inspector-note">Your filters hide this row in the grid.</p>}
        <div className="inspector-fields">
          {FIELDS.map(({ field, wide }) => (
            <div key={field} className={wide ? "inspector-field inspector-field--wide" : "inspector-field"} data-needs-input={needsInput(application, field) ? "" : undefined}>
              <span className="inspector-label" aria-hidden="true">{EDITABLE_FIELD_LABELS[field]}</span>
              <EditableCell application={application} field={field} onSave={saveApplication} onSaved={onReload} onConflict={onReload} onSaveError={onSaveError} onEditStart={onEditStart} onDraftChange={(draft) => draftChanged(field, draft)} onSavePending={(save) => onSavePending(save.then((saved) => saved ? null : field, () => field))} />
            </div>
          ))}
          <div className="inspector-field">
            <span className="inspector-label">Source</span>
            <span className="inspector-source">{source}</span>
          </div>
        </div>
        <ReviewFeedback error={actions.error} notice={actions.notice} />
        {pendingReviews.length > 0 && <div className="inspector-reviews">
          {pendingReviews.map((review) => {
            const mine = actions.active?.messageId === review.message_id ? actions.active : null;
            return <div key={review.message_id} className="inspector-review" data-message-id={review.message_id}><TriageCard
              headingLevel={3}
              review={review}
              application={application}
              applications={applications}
              action={mine?.kind ?? null}
              editing={mine?.application}
              busy={actions.busy}
              dismissLabel="Dismiss"
              onStart={(kind) => actions.start(review.message_id, kind, kind === "edit" ? application : undefined)}
              onCancel={actions.cancel}
              onAccept={(row) => void actions.accept(review, row)}
              onAttach={(row) => void actions.attach(review, row)}
              onDismiss={() => void actions.dismiss(review)}
              onEdit={(row, values) => actions.edit(review, row, values)}
              onCreate={(values) => actions.create(review, values)}
            /></div>;
          })}
        </div>}
        <div className="inspector-history-head">
          <h3 id={historyId}>History</h3>
          {Array.isArray(events) && <span className="inspector-count">{eventCount} {eventCount === 1 ? "event" : "events"}</span>}
          {others.length > 0 && !merging && <button ref={mergeButton} type="button" className="link" onClick={() => setMerging(true)}>Merge with another row</button>}
        </div>
        {merging && <MergeForm retained={application} candidates={others} onMerged={async () => { setMerging(false); await onReload(); }} onReload={async () => { await onReload(); }} onCancel={cancelMerge} />}
        {events === "loading" ? <p className="muted">Loading history…</p>
          : events === "error" ? <div role="alert" className="error"><p>Couldn't load history.</p><button type="button" onClick={() => setRevision((current) => current + 1)}>Retry</button></div>
          : <ol className="inspector-timeline" aria-labelledby={historyId}>
            {[...events].reverse().map((event) => (
              <HistoryEntry key={event.event_id} event={event} onUndone={undone} undoable={
                event.origin === "ai" && event.source_message_id
                  ? aiChanges.find((change) => change.message_id === event.source_message_id && canUndoAiChange(change, application))
                  : undefined
              } />
            ))}
          </ol>}
      </>}
    </aside>
  );
}
