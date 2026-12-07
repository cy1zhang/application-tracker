import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";

import { createApplication, listAiChanges } from "../api/client";
import type { AiChange, Application, ApplicationCreate, ApplicationValues, AutoApplyMode, ReviewItem } from "../api/types";
import { ApplicationDetail } from "../applications/ApplicationDetail";
import { ApplicationForm } from "../applications/ApplicationForm";
import { ALL, DEFAULT_FILTERS, UNKNOWN_VALUE, filterApplications, yearOptions, type Filters } from "../applications/filtering";
import { SEASON_LABELS, STATUS_LABELS, UNKNOWN } from "../applications/labels";
import { ReviewQueue } from "../reviews/ReviewQueue";
import { AiChangesTab } from "./AiChangesTab";
import { EDITABLE_FIELD_LABELS, type EditableField } from "./EditableCell";
import { PlanBanner } from "./PlanBanner";
import { SheetGrid } from "./SheetGrid";
import { latestAiFieldChanges } from "./aiMarkers";
import { sortApplications, type SortKey } from "./sorting";

type Props = {
  applications: Application[];
  reviews: ReviewItem[];
  onReload: () => Promise<void> | void;
  mode: AutoApplyMode | "live";
  onModeChange?: (mode: AutoApplyMode) => void;
  /** Called after AI changes may have altered the AI queue (undo, reconsider). */
  onAiChanged?: () => void;
  /** Bumped by the app when a Gmail sync finishes; reloads AI changes. */
  syncRevision?: number;
  reviewLoading?: boolean;
  reviewError?: string | null;
  /**
   * The top-level page to show. null shows nothing but save errors while another page (e.g. Settings) is open;
   * the sheet stays mounted so filters, sort, in-flight cell saves and their errors survive navigation.
   */
  page?: SheetPage | null;
};

/** Top-level routes whose content the sheet renders (see shell/routes.ts). */
export const SHEET_PAGES = ["applications", "needs-you", "change-log", "ignored-mail"] as const;
export type SheetPage = typeof SHEET_PAGES[number];

export function isSheetPage(route: string): route is SheetPage {
  return (SHEET_PAGES as readonly string[]).includes(route);
}

/** Reviews that ask the owner to decide (Needs you); unparseable messages belong to Ignored mail. */
export function isDecisionReview(review: ReviewItem): boolean {
  return review.reason !== "unparseable_message";
}

export function Sheet({ applications, reviews, onReload, mode, onModeChange, onAiChanged, syncRevision = 0, reviewError, reviewLoading = false, page = "applications" }: Props) {
  const [autoApplyMode, setAutoApplyMode] = useState<AutoApplyMode>(mode === "live" ? "on" : mode);
  const [creating, setCreating] = useState(false);
  const [detailId, setDetailId] = useState<string | null>(null);
  const [filters, setFilters] = useState<Filters>(DEFAULT_FILTERS);
  const [sortKey, setSortKey] = useState<SortKey>("updated_at");
  const [direction, setDirection] = useState<"asc" | "desc">("desc");
  const [aiChanges, setAiChanges] = useState<AiChange[]>([]);
  const [aiLoading, setAiLoading] = useState(true);
  const [aiError, setAiError] = useState<string | null>(null);
  const [aiRevision, setAiRevision] = useState(0);
  const [saveErrors, setSaveErrors] = useState<Record<string, { company: string; field: EditableField; message: string }>>({});
  const visible = sortApplications(filterApplications(applications, filters), sortKey, direction);
  const unparsedReviews = reviews.filter((review) => !isDecisionReview(review));
  const decisionReviews = reviews.filter(isDecisionReview);
  const changeLog = aiChanges.filter((change) => change.action !== "ignored");
  const ignoredByAi = aiChanges.filter((change) => change.action === "ignored");
  const previousPage = useRef(page);
  const markers = useMemo(() => latestAiFieldChanges(aiChanges, applications), [aiChanges, applications]);

  function errorKey(application: Application, field: EditableField) {
    return JSON.stringify([application.application_id, field]);
  }

  function clearSaveError(application: Application, field: EditableField) {
    const key = errorKey(application, field);
    setSaveErrors((current) => {
      const next = { ...current };
      delete next[key];
      return next;
    });
  }

  function recordSaveError(application: Application, field: EditableField, message: string) {
    setSaveErrors((current) => ({ ...current, [errorKey(application, field)]: { company: application.company ?? UNKNOWN, field, message } }));
  }

  useEffect(() => { setAutoApplyMode(mode === "live" ? "on" : mode); }, [mode]);

  useEffect(() => {
    let cancelled = false;
    async function load() {
      setAiLoading(true);
      setAiError(null);
      setAiChanges([]);
      try {
        let cursor: string | null = null;
        do {
          const page = await listAiChanges(cursor ?? undefined);
          if (cancelled) return;
          setAiChanges((current) => [...current, ...page.items]);
          cursor = page.next_cursor;
        } while (cursor !== null);
      } catch (caught) {
        if (!cancelled) setAiError(caught instanceof Error ? caught.message : "Request failed");
      } finally {
        if (!cancelled) setAiLoading(false);
      }
    }
    void load();
    return () => { cancelled = true; };
  }, [aiRevision, syncRevision]);

  async function aiChanged() {
    await onReload();
    setAiRevision((current) => current + 1);
    onAiChanged?.();
  }

  // Stable, so PlanBanner's applying check isn't restarted by every sheet re-render (e.g. typing a search).
  const changeMode = useCallback((next: AutoApplyMode) => {
    setAutoApplyMode(next);
    onModeChange?.(next);
  }, [onModeChange]);

  // Entering a page reloads what it shows (as opening the old tabs did); mounting on it doesn't, because the app
  // has just loaded everything.
  useEffect(() => {
    if (previousPage.current === page) return;
    previousPage.current = page;
    if (page === "needs-you" || page === "ignored-mail") void onReload();
    if (page === "change-log" || page === "ignored-mail") setAiRevision((current) => current + 1);
  }, [page, onReload]);

  function setFilter<K extends keyof Filters>(key: K, value: Filters[K]) {
    setFilters((current) => ({ ...current, [key]: value }));
  }

  function sortBy(key: SortKey) {
    if (key === sortKey) setDirection((current) => current === "asc" ? "desc" : "asc");
    else { setSortKey(key); setDirection("asc"); }
  }

  async function create(values: ApplicationValues) {
    const created = await createApplication(values as ApplicationCreate);
    await onReload();
    setCreating(false);
    setDetailId(created.application_id);
  }

  async function backToGrid() {
    setDetailId(null);
    await onReload();
  }

  function reviewsBlock(what: string, content: ReactNode) {
    if (reviewLoading) return <p role="status">Loading reviews…</p>;
    if (reviewError) return <div role="alert" className="error"><p>Could not load {what}: {reviewError}</p><button type="button" onClick={() => void onReload()}>Retry reviews</button></div>;
    return content;
  }

  const aiChangesProps = { applications, loading: aiLoading, error: aiError, onRetry: () => setAiRevision((current) => current + 1), onChanged: aiChanged };

  return (
    <div className="sheet-shell">
      {Object.entries(saveErrors).map(([key, error]) => <div key={key} role="alert" className="error sheet-save-error">
        Couldn't save {EDITABLE_FIELD_LABELS[error.field]} for {error.company}: {error.message}
        <button type="button" aria-label={`Dismiss save error for ${EDITABLE_FIELD_LABELS[error.field]}`} onClick={() => setSaveErrors((current) => {
          const next = { ...current };
          delete next[key];
          return next;
        })}>Dismiss</button>
      </div>)}
      {page === "applications" && (detailId !== null ? (
        <ApplicationDetail applicationId={detailId} otherApplications={applications.filter((item) => item.application_id !== detailId)} onMerged={async () => { await onReload(); }} onBack={() => void backToGrid()} />
      ) : creating ? (
        <section className="page" aria-labelledby="create-title">
          <h1 id="create-title">New application</h1>
          <ApplicationForm submitLabel="Create application" onSubmit={create} onCancel={() => setCreating(false)} />
        </section>
      ) : (
        <section className="sheet-page" aria-labelledby="applications-title">
          <div className="sheet-toolbar">
            <div><h1 id="applications-title">Applications</h1><p className="sheet-caption">{visible.length} of {applications.length} applications</p></div>
            <div className="sheet-actions">
              <button type="button" className="primary" onClick={() => setCreating(true)}>New application</button>
            </div>
          </div>
          {autoApplyMode === "plan" && <PlanBanner mode={autoApplyMode} onModeChange={changeMode} onReload={onReload} />}
          <div className="filters sheet-filters">
            <div className="field"><label htmlFor="sheet-search">Search</label><input id="sheet-search" type="search" placeholder="Company or role" value={filters.search} onChange={(event) => setFilter("search", event.target.value)} /></div>
            <div className="field"><label htmlFor="sheet-season">Season</label><select id="sheet-season" value={filters.season} onChange={(event) => setFilter("season", event.target.value as Filters["season"])}><option value={ALL}>All seasons</option>{Object.entries(SEASON_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}<option value={UNKNOWN_VALUE}>{UNKNOWN}</option></select></div>
            <div className="field"><label htmlFor="sheet-year">Year</label><select id="sheet-year" value={filters.year} onChange={(event) => setFilter("year", event.target.value)}><option value={ALL}>All years</option>{yearOptions(applications).map((year) => <option key={year} value={String(year)}>{year}</option>)}<option value={UNKNOWN_VALUE}>{UNKNOWN}</option></select></div>
            <div className="field"><label htmlFor="sheet-status">Status</label><select id="sheet-status" value={filters.status} onChange={(event) => setFilter("status", event.target.value as Filters["status"])}><option value={ALL}>All statuses</option>{Object.entries(STATUS_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}<option value={UNKNOWN_VALUE}>{UNKNOWN}</option></select></div>
          </div>
          {visible.length === 0 ? <p className="empty">{applications.length === 0 ? "No applications yet." : "No applications match these filters."}</p> : <SheetGrid applications={visible} allApplications={applications} markers={markers} onAiChanged={aiChanged} sortKey={sortKey} direction={direction} onSort={sortBy} onSelect={setDetailId} onReload={onReload} onSaveError={recordSaveError} onEditStart={clearSaveError} />}
        </section>
      ))}
      {page === "needs-you" && reviewsBlock("reviews", <ReviewQueue reviews={decisionReviews} applications={applications} onResolved={async () => { await onReload(); }} title="Needs you" />)}
      {page === "change-log" && (
        <section className="page" aria-labelledby="change-log-title">
          <h1 id="change-log-title">Change log</h1>
          <AiChangesTab changes={changeLog} {...aiChangesProps} />
        </section>
      )}
      {page === "ignored-mail" && <>
        {reviewsBlock("unparsed mail", <ReviewQueue reviews={unparsedReviews} applications={applications} onResolved={async () => { await onReload(); }} title="Ignored mail" emptyMessage="No unparsed emails to inspect." dismissLabel="Dismiss email" />)}
        <section className="page" aria-labelledby="ignored-by-ai-title">
          <h2 id="ignored-by-ai-title">Ignored by AI</h2>
          <AiChangesTab changes={ignoredByAi} {...aiChangesProps} emptyMessage="No mail ignored by AI yet." />
        </section>
      </>}
    </div>
  );
}
