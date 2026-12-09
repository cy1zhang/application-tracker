import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type FocusEvent, type ReactNode } from "react";

import { createApplication, getSettings, listAiChanges, listRecentChanges } from "../api/client";
import type { AiChange, Application, ApplicationCreate, ApplicationValues, AutoApplyMode, RecentChange, ReviewItem } from "../api/types";
import { ApplicationForm } from "../applications/ApplicationForm";
import { ALL, DEFAULT_FILTERS, UNKNOWN_VALUE, filterApplications, yearOptions, type Filters } from "../applications/filtering";
import { SEASON_LABELS, UNKNOWN } from "../applications/labels";
import { JourneyFilterChip, inJourneyFilter, useJourneyGridFilter } from "../journey/gridFilter";
import { IgnoredMail } from "../reviews/IgnoredMail";
import { ReviewQueue } from "../reviews/ReviewQueue";
import { AiChangesTab } from "./AiChangesTab";
import { ColumnChooser } from "./ColumnChooser";
import { EDITABLE_FIELD_LABELS, type EditableField } from "./EditableCell";
import { Inspector, type InspectorDrafts } from "./Inspector";
import { PlanBanner } from "./PlanBanner";
import { ProvenanceStrip } from "./ProvenanceStrip";
import { SheetGrid, renderedRows, type ActiveCell } from "./SheetGrid";
import { QuickFilters, StatusTotals } from "./StatusFilters";
import { GRID_COLUMNS, columnLetter, useHiddenColumns } from "./columns";
import { RECENT_CHANGE_DAYS, recentFields } from "./recentChanges";
import { useRowSaves } from "./rowSaves";
import { keepOrder, sortApplications, type SortKey } from "./sorting";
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
  // The row open in the inspector; it stays open (hidden) while another page is shown.
  const [inspectorId, setInspectorId] = useState<string | null>(null);
  const [inspectorFocus, setInspectorFocus] = useState(0);
  // Inspector fields whose draft can't be saved as typed or whose save failed (any other draft is saved on blur, as in
  // a cell, before focus leaves).
  const inspectorDrafts = useRef<InspectorDrafts>({});
  // Saves the inspector's editors have in flight; leaving the panel waits for them so a failed save keeps its draft.
  const inspectorSaves = useRef(new Set<Promise<EditableField | null>>());
  const leaveRequest = useRef(0);
  // After the inspector closes, focus returns to this row's actions control (or the grid's Tab stop if it's gone).
  const [refocusRow, setRefocusRow] = useState<string | null>(null);
  const workspace = useRef<HTMLDivElement>(null);
  // One save queue for the grid and the inspector: both edit the same rows, and each save must see the version the
  // one before it produced.
  const saveApplication = useRowSaves();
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
  // Latest rules/AI change per row and field (tints only; the AI change list above still drives Undo and the logs).
  const [automationChanges, setAutomationChanges] = useState<RecentChange[]>([]);
  const { hidden: hiddenColumns, setColumnVisible } = useHiddenColumns();
  // The grid's active cell, shared with the provenance strip (and later the row inspector).
  const [activeCell, setActiveCell] = useState<ActiveCell | null>(null);
  const [saveErrors, setSaveErrors] = useState<Record<string, { company: string; field: EditableField; message: string }>>({});
  // Rows picked on the Journey page (route state); a new pick drops grid filters that could hide them.
  const journey = useJourneyGridFilter(() => setFilters(DEFAULT_FILTERS));
  const journeyRows = inJourneyFilter(applications, journey.filter);
  // Row order kept while focus is in the grid or the inspector: the ids as ordered when focus entered them, so a reload
  // after an edit (which bumps Last update) doesn't move the row away. Released when focus leaves both (or the grid
  // unmounts), and on a column sort or Default order. Filters and grouping (by status) still apply; rows new since
  // then follow the kept ones.
  const [frozenOrder, setFrozenOrder] = useState<string[] | null>(null);
  const sorted = sortApplications(filterApplications(journeyRows, filters), sortKey, direction);
  const visible = frozenOrder === null ? sorted : keepOrder(sorted, frozenOrder);
  const unparsedReviews = reviews.filter((review) => !isDecisionReview(review));
  const decisionReviews = reviews.filter(isDecisionReview);
  const changeLog = aiChanges.filter((change) => change.action !== "ignored");
  const ignoredByAi = aiChanges.filter((change) => change.action === "ignored");
  const previousPage = useRef(page);
  const visibleColumns = GRID_COLUMNS.filter((column) => !hiddenColumns.includes(column.key));
  const gridRows = renderedRows(visible, !explicitSort);
  const activeRowIndex = activeCell ? gridRows.findIndex((application) => application.application_id === activeCell.applicationId) : -1;
  const activeColumn = activeRowIndex >= 0 ? visibleColumns.find((column) => column.key === activeCell?.column) ?? null : null;
  const recentChanges = useMemo(() => recentFields(automationChanges, applications, new Date()), [automationChanges, applications]);
  const recentLegendId = useId();
  const inspected = inspectorId === null ? null : applications.find((application) => application.application_id === inspectorId) ?? null;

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

  // Reloaded with the AI changes (a sync, an undo). A failure only leaves the grid untinted: the tint is a hint.
  useEffect(() => {
    let cancelled = false;
    listRecentChanges(RECENT_CHANGE_DAYS).then(
      (changes) => { if (!cancelled) setAutomationChanges(changes); },
      () => { if (!cancelled) setAutomationChanges([]); },
    );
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

  /** The empty state's way out: every grid filter and the Journey pick go; focus moves to Search, which stays. */
  function clearFilters() {
    setFilters(DEFAULT_FILTERS);
    journey.clear();
    document.getElementById("sheet-search")?.focus();
  }

  /** Where focus keeps the row order: the grid and the inspector. */
  function inOrderRegion(node: EventTarget | null): boolean {
    return node instanceof Element && node.closest(".sheet-grid-scroll, .inspector") !== null;
  }

  function keepOrderOnFocus(event: FocusEvent) {
    if (!inOrderRegion(event.target)) return;
    setFrozenOrder((current) => current ?? sorted.map((application) => application.application_id));
  }

  function releaseOrderOnBlur(event: FocusEvent) {
    if (!inOrderRegion(event.target)) return;
    // No next target: focus dropped to the page, or the window lost focus (the element stays active then).
    const next = event.relatedTarget ?? document.activeElement;
    if (!inOrderRegion(next)) setFrozenOrder(null);
  }

  function sortBy(key: SortKey) {
    setFrozenOrder(null);
    setExplicitSort(true);
    if (key === sortKey) setDirection((current) => current === "asc" ? "desc" : "asc");
    else { setSortKey(key); setDirection("asc"); }
  }

  function defaultOrder() {
    setFrozenOrder(null);
    setExplicitSort(false);
    setSortKey("updated_at");
    setDirection("desc");
  }

  async function create(values: ApplicationValues) {
    const created = await createApplication(values as ApplicationCreate);
    await onReload();
    setCreating(false);
    openInspector(created.application_id);
  }

  function trackInspectorSave(save: Promise<EditableField | null>) {
    const saves = inspectorSaves.current;
    saves.add(save);
    void save.then(() => saves.delete(save));
  }

  /** Whether the inspector may drop its drafts (asks when one would be lost). `failed`: fields whose save just failed. */
  function confirmDiscard(failed: EditableField[] = []): boolean {
    const drafts: InspectorDrafts = { ...inspectorDrafts.current };
    for (const field of failed) drafts[field] = "unsaved";
    const fields = Object.keys(drafts) as EditableField[];
    if (fields.length === 0) return true;
    const named = (kind: "unsaveable" | "unsaved") => fields.filter((field) => drafts[field] === kind).map((field) => EDITABLE_FIELD_LABELS[field]).join(", ");
    const reasons = [named("unsaveable") && `${named("unsaveable")} can't be saved as typed`, named("unsaved") && `${named("unsaved")} couldn't be saved`].filter(Boolean);
    return window.confirm(`Your change to ${reasons.join(", and ")}. Discard ${fields.length > 1 ? "them" : "it"}?`);
  }

  /** Runs `leave` once the inspector's saves in flight settle, asking first if a draft would be lost. Only the latest
   *  request to leave runs. */
  function leaveInspector(leave: () => void) {
    const request = ++leaveRequest.current;
    const pending = [...inspectorSaves.current];
    const decide = (failed: (EditableField | null)[]) => {
      if (request !== leaveRequest.current) return;
      if (!confirmDiscard(failed.filter((field): field is EditableField => field !== null))) return;
      inspectorDrafts.current = {};
      inspectorSaves.current = new Set();
      leave();
    };
    if (pending.length === 0) decide([]);
    else void Promise.all(pending).then(decide);
  }

  function openInspector(applicationId: string) {
    if (applicationId === inspectorId) {
      leaveRequest.current += 1; // reopening the row cancels a close still waiting on a save
      setInspectorFocus((current) => current + 1);
      return;
    }
    leaveInspector(() => {
      setInspectorId(applicationId);
      setInspectorFocus((current) => current + 1);
    });
  }

  function closeInspector(removed = false) {
    if (inspectorId === null) return;
    const close = () => {
      setInspectorId(null);
      setRefocusRow(inspectorId);
    };
    if (!removed) {
      leaveInspector(close);
      return;
    }
    // The row no longer exists: nothing left to save or protect.
    leaveRequest.current += 1;
    inspectorDrafts.current = {};
    inspectorSaves.current = new Set();
    close();
  }

  useLayoutEffect(() => {
    if (refocusRow === null) return;
    setRefocusRow(null);
    const grid = workspace.current?.querySelector<HTMLElement>(".sheet-grid");
    const row = Array.from(grid?.querySelectorAll<HTMLElement>("tr[data-application-id]") ?? []).find((item) => item.dataset.applicationId === refocusRow);
    const target = row?.querySelector<HTMLElement>(".sheet-row-menu > button") ?? grid?.querySelector<HTMLElement>('[tabindex="0"]') ?? document.getElementById("sheet-search");
    target?.focus();
  }, [refocusRow]);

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
      <div ref={workspace} className="sheet-workspace" onFocus={keepOrderOnFocus} onBlur={releaseOrderOnBlur} hidden={page !== "applications"} data-inspector-open={page === "applications" && !creating && inspectorId !== null ? "" : undefined}>
        {page === "applications" && (creating ? (
          <section className="page" aria-labelledby="create-title">
            <h1 id="create-title">New application</h1>
            <ApplicationForm submitLabel="Create application" onSubmit={create} onCancel={() => setCreating(false)} />
          </section>
        ) : (
          <section className="sheet-page" aria-labelledby="applications-title">
            <div className="sheet-toolbar">
              <div><h1 id="applications-title">Applications</h1><p className="sheet-caption">{visible.length} of {applications.length} applications</p>{journey.filter && <JourneyFilterChip filter={journey.filter} shown={journeyRows.length} onClear={journey.clear} />}</div>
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
              <QuickFilters applications={journeyRows} filters={filters} onChange={setFilters} lastVisit={lastVisit} />
              {visible.length > 0 && <p className="sheet-legend">
                <span className="sheet-legend-swatch" aria-hidden="true" /><span id={recentLegendId}>Changed by automation in the last {RECENT_CHANGE_DAYS} days</span>
              </p>}
            </div>
            {/* Above the grid (not in the footer) so progress shows on the first screen. */}
            {applications.length > 0 && <StatusTotals applications={journeyRows} filters={filters} onChange={setFilters} />}
            {visible.length > 0 && <ProvenanceStrip application={activeColumn ? gridRows[activeRowIndex] : null} column={activeColumn} cellRef={activeColumn ? `${columnLetter(activeColumn.key)}${activeRowIndex + 1}` : null} onViewHistory={openInspector} />}
            {visible.length === 0 ? (applications.length === 0 ? <p className="empty">No applications yet.</p> : <div className="sheet-empty">
              <p className="empty">No applications match these filters.</p>
              <button type="button" onClick={clearFilters}>Clear filters</button>
            </div>) : <SheetGrid applications={visible} columns={visibleColumns} activeCell={activeCell} onActiveCellChange={setActiveCell} allApplications={applications} pinActive={!explicitSort} newSince={lastVisit} recentChanges={recentChanges} recentHintId={recentLegendId} sortKey={sortKey} direction={direction} onSort={sortBy} onSelect={openInspector} onReload={onReload} saveApplication={saveApplication} onSaveError={recordSaveError} onEditStart={clearSaveError} onUnmount={() => setFrozenOrder(null)} />}
            {applications.length > 0 && <footer className="sheet-footer">
              <span className="sheet-sort-note">Sorted by {GRID_COLUMNS.find((column) => column.key === sortKey)?.label}</span>
              {explicitSort && <button type="button" className="filter-button" onClick={defaultOrder}>Default order</button>}
            </footer>}
          </section>
        ))}
        {/* Outside the grid, so reloads that regroup or filter out the row never unmount it. */}
        {inspectorId !== null && <Inspector
          key={inspectorId}
          applicationId={inspectorId}
          application={inspected}
          applications={applications}
          reviews={decisionReviews.filter((review) => review.application_id === inspectorId)}
          inView={gridRows.some((application) => application.application_id === inspectorId)}
          aiChanges={aiChanges}
          onAiChanged={aiChanged}
          onReload={onReload}
          saveApplication={saveApplication}
          onSaveError={recordSaveError}
          onEditStart={clearSaveError}
          onDraftChange={(drafts) => { inspectorDrafts.current = drafts; }}
          onSavePending={trackInspectorSave}
          onClose={closeInspector}
          focusRequest={inspectorFocus}
          hidden={page !== "applications" || creating}
        />}
      </div>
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
