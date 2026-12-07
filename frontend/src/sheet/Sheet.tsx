import { useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";

import { createApplication, getSettings, listAiChanges } from "../api/client";
import type { AiChange, Application, ApplicationCreate, ApplicationValues, AutoApplyMode, ReviewItem } from "../api/types";
import { ApplicationDetail } from "../applications/ApplicationDetail";
import { ApplicationForm } from "../applications/ApplicationForm";
import { ALL, DEFAULT_FILTERS, UNKNOWN_VALUE, filterApplications, yearOptions, type Filters } from "../applications/filtering";
import { SEASON_LABELS, UNKNOWN } from "../applications/labels";
import { IgnoredMail } from "../reviews/IgnoredMail";
import { ReviewQueue } from "../reviews/ReviewQueue";
import { AiChangesTab } from "./AiChangesTab";
import { ColumnChooser } from "./ColumnChooser";
import { EDITABLE_FIELD_LABELS, type EditableField } from "./EditableCell";
import { PlanBanner } from "./PlanBanner";
import { ProvenanceStrip } from "./ProvenanceStrip";
import { SheetGrid, renderedRows, type ActiveCell } from "./SheetGrid";
import { QuickFilters, StatusTotals } from "./StatusFilters";
import { RECENT_CHANGE_DAYS, recentAiFields } from "./aiMarkers";
import { GRID_COLUMNS, columnLetter, useHiddenColumns } from "./columns";
import { sortApplications, type SortKey } from "./sorting";
import { usePlanApply } from "./usePlanApply";
import { previousVisit } from "./visits";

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
  // Until a column header is clicked the grid uses the default order (Last update, newest first) with the active
  // pipeline pinned above the rest; any explicit sort, even back to Last update, lists all rows in that order.
  const [explicitSort, setExplicitSort] = useState(false);
  const [lastVisit] = useState(previousVisit);
  const [aiChanges, setAiChanges] = useState<AiChange[]>([]);
  const [aiLoading, setAiLoading] = useState(true);
  const [aiError, setAiError] = useState<string | null>(null);
  const [aiRevision, setAiRevision] = useState(0);
  const { hidden: hiddenColumns, setColumnVisible } = useHiddenColumns();
  // The grid's active cell, shared with the provenance strip (and later the row inspector).
  const [activeCell, setActiveCell] = useState<ActiveCell | null>(null);
  const [saveErrors, setSaveErrors] = useState<Record<string, { company: string; field: EditableField; message: string }>>({});
  const visible = sortApplications(filterApplications(applications, filters), sortKey, direction);
  const unparsedReviews = reviews.filter((review) => !isDecisionReview(review));
  const decisionReviews = reviews.filter(isDecisionReview);
  const changeLog = aiChanges.filter((change) => change.action !== "ignored");
  const ignoredByAi = aiChanges.filter((change) => change.action === "ignored");
  const previousPage = useRef(page);
  const visibleColumns = GRID_COLUMNS.filter((column) => !hiddenColumns.includes(column.key));
  const gridRows = renderedRows(visible, !explicitSort);
  const activeRowIndex = activeCell ? gridRows.findIndex((application) => application.application_id === activeCell.applicationId) : -1;
  const activeColumn = activeRowIndex >= 0 ? visibleColumns.find((column) => column.key === activeCell?.column) ?? null : null;
  const recentChanges = useMemo(() => recentAiFields(aiChanges, applications, new Date()), [aiChanges, applications]);
  const recentLegendId = useId();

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

  const changeMode = useCallback((next: AutoApplyMode) => {
    setAutoApplyMode(next);
    onModeChange?.(next);
  }, [onModeChange]);
  // Here, not in PlanBanner: the banner unmounts off Applications, and a queued apply must still be noticed.
  const planApply = usePlanApply(autoApplyMode, changeMode, onReload);

  // Entering a page reloads what it shows (as opening the old tabs did); mounting on it doesn't, because the app
  // has just loaded everything.
  useEffect(() => {
    if (previousPage.current === page) return;
    previousPage.current = page;
    if (page === "needs-you" || page === "ignored-mail") void onReload();
    if (page === "change-log" || page === "ignored-mail") setAiRevision((current) => current + 1);
    // A plan may have been applied while another page was open (or in another tab): re-check before showing it.
    if (page === "applications" && autoApplyMode === "plan") {
      void getSettings().then((settings) => {
        const next = settings.auto_apply_mode;
        if (next === undefined || next === "plan") return;
        changeMode(next);
        if (next === "on") void onReload();
      }).catch(() => {});
    }
  }, [page, onReload, autoApplyMode, changeMode]);

  function setFilter<K extends keyof Filters>(key: K, value: Filters[K]) {
    setFilters((current) => ({ ...current, [key]: value }));
  }

  function sortBy(key: SortKey) {
    setExplicitSort(true);
    if (key === sortKey) setDirection((current) => current === "asc" ? "desc" : "asc");
    else { setSortKey(key); setDirection("asc"); }
  }

  function defaultOrder() {
    setExplicitSort(false);
    setSortKey("updated_at");
    setDirection("desc");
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
        <ApplicationDetail applicationId={detailId} otherApplications={applications.filter((item) => item.application_id !== detailId)} onMerged={async () => { await onReload(); }} onBack={() => void backToGrid()} aiChanges={aiChanges} onAiChanged={aiChanged} />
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
              <ColumnChooser hidden={hiddenColumns} onChange={setColumnVisible} />
              <button type="button" className="primary" onClick={() => setCreating(true)}>New application</button>
            </div>
          </div>
          {autoApplyMode === "plan" && <PlanBanner mode={autoApplyMode} onModeChange={changeMode} apply={planApply} />}
          <div className="filters sheet-filters">
            <div className="field"><label htmlFor="sheet-search">Search</label><input id="sheet-search" type="search" placeholder="Company or role" value={filters.search} onChange={(event) => setFilter("search", event.target.value)} /></div>
            <div className="field"><label htmlFor="sheet-season">Season</label><select id="sheet-season" value={filters.season} onChange={(event) => setFilter("season", event.target.value as Filters["season"])}><option value={ALL}>All seasons</option>{Object.entries(SEASON_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}<option value={UNKNOWN_VALUE}>{UNKNOWN}</option></select></div>
            <div className="field"><label htmlFor="sheet-year">Year</label><select id="sheet-year" value={filters.year} onChange={(event) => setFilter("year", event.target.value)}><option value={ALL}>All years</option>{yearOptions(applications).map((year) => <option key={year} value={String(year)}>{year}</option>)}<option value={UNKNOWN_VALUE}>{UNKNOWN}</option></select></div>
          </div>
          <div className="sheet-filter-row">
            <QuickFilters applications={applications} filters={filters} onChange={setFilters} lastVisit={lastVisit} />
            {visible.length > 0 && <p className="sheet-legend">
              <span className="sheet-legend-swatch" aria-hidden="true" /><span id={recentLegendId}>Changed by AI in the last {RECENT_CHANGE_DAYS} days</span>
            </p>}
          </div>
          {visible.length > 0 && <ProvenanceStrip application={activeColumn ? gridRows[activeRowIndex] : null} column={activeColumn} cellRef={activeColumn ? `${columnLetter(activeColumn.key)}${activeRowIndex + 1}` : null} onViewHistory={setDetailId} />}
          {visible.length === 0 ? <p className="empty">{applications.length === 0 ? "No applications yet." : "No applications match these filters."}</p> : <SheetGrid applications={visible} columns={visibleColumns} activeCell={activeCell} onActiveCellChange={setActiveCell} allApplications={applications} pinActive={!explicitSort} newSince={lastVisit} recentChanges={recentChanges} recentHintId={recentLegendId} aiChanges={aiChanges} onAiChanged={aiChanged} sortKey={sortKey} direction={direction} onSort={sortBy} onSelect={setDetailId} onReload={onReload} onSaveError={recordSaveError} onEditStart={clearSaveError} />}
          {applications.length > 0 && <footer className="sheet-footer">
            <StatusTotals applications={applications} filters={filters} onChange={setFilters} />
            <span className="sheet-sort-note">Sorted by {GRID_COLUMNS.find((column) => column.key === sortKey)?.label}</span>
            {explicitSort && <button type="button" className="filter-button" onClick={defaultOrder}>Default order</button>}
          </footer>}
        </section>
      ))}
      {page === "needs-you" && reviewsBlock("reviews", <ReviewQueue reviews={decisionReviews} applications={applications} onResolved={async () => { await onReload(); }} title="Needs you" />)}
      {page === "change-log" && (
        <section className="page" aria-labelledby="change-log-title">
          <h1 id="change-log-title">Change log</h1>
          <AiChangesTab changes={changeLog} {...aiChangesProps} />
        </section>
      )}
      {page === "ignored-mail" && reviewsBlock("ignored mail", <IgnoredMail reviews={unparsedReviews} changes={ignoredByAi} {...aiChangesProps} onReviewsChanged={async () => { await onReload(); }} />)}
    </div>
  );
}
