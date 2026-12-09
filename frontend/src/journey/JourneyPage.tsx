import { useEffect, useId, useMemo, useRef, useState, type RefObject } from "react";

import { ApiError, getJourney } from "../api/client";
import type { Application, Journey, JourneyNode, RoleType } from "../api/types";
import { ROLE_TYPE_LABELS, UNKNOWN, formatCycle } from "../applications/labels";
import { StatusChip } from "../applications/StatusChip";
import { formatDate } from "../format/dates";
import { hashQuery, routeHref } from "../shell/routes";
import { showInApplications } from "./gridFilter";
import {
  cycleOptions, cycleValue, filtersFromQuery, filtersProblem, parseCycleValue, parseDays, queryFromFilters, toJourneyQuery,
  type JourneyFilters,
} from "./filters";
import { ExportPanel } from "./ExportPanel";
import { statusChangeCount } from "./exportText";
import { applicationCount, JourneySankey, linkName } from "./JourneySankey";
import { layoutJourney, type PlacedNode, type SankeyLayout } from "./layout";
import { ROOT_ID, displayLabel, linkKey, selectionIds, type Selection } from "./model";

type Props = { applications: Application[] };

const LEGEND = [
  ["oa_received", "To OA received"],
  ["interviewing", "To Interviewing"],
  ["offer", "To Offer"],
  ["rejected", "Rejected"],
  ["withdrawn", "Withdrew"],
  ["waiting", "No response or still waiting"],
] as const;

function nodeValue(journey: Journey, id: string): number {
  return journey.nodes.find((node) => node.id === id)?.value ?? 0;
}

/** What a node means, where the label alone could be misread. */
function nodeDefinition(node: JourneyNode, days: number): string | null {
  if (node.id === ROOT_ID) return "Every application in these filters with a known status. Rows first recorded at a later stage flow straight to it.";
  if (node.outcome === "no_response") return `Still Applied with no status change for ${days}+ days.`;
  if (node.id === "applied.waiting") return `Applied, with the last status change under ${days} days ago.`;
  return null;
}

/** The chart's summary line and its SVG title and description. */
function chartText(journey: Journey, scope: string) {
  const days = journey.no_response_days;
  const summary = `${nodeValue(journey, "applied.no_response")} still at Applied had no status change for ${days}+ days. ${nodeValue(journey, "interviewing")} reached an interview; ${nodeValue(journey, "offer")} reached an offer.`;
  const rootNote = "All applications is every application in these filters with a known status; rows first recorded at a later stage flow straight to that stage.";
  return {
    summary,
    title: `Journey of ${scope}: ${applicationCount(journey.flow_total)}`,
    description: `${summary} ${rootNote} A table of every flow follows the chart.`,
  };
}

export function JourneyPage({ applications }: Props) {
  const [filters, setFilters] = useState<JourneyFilters>(() => filtersFromQuery(hashQuery(window.location.hash)));
  const [daysDraft, setDaysDraft] = useState(String(filters.noResponseDays));
  // The loaded journey is keyed by the query it answers: while the page's filters have moved on, it is not shown,
  // titled with the new filters, or exportable.
  const [loaded, setLoaded] = useState<{ query: string; journey: Journey } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [retry, setRetry] = useState(0);
  const [selection, setSelection] = useState<Selection | null>(null);
  const latest = useRef(0);
  const panelHeading = useRef<HTMLHeadingElement>(null);
  // Set by a user choosing a band, node or table row (not by filters dropping a selection), so only that moves focus.
  const focusPanel = useRef(false);
  const daysErrorId = useId();
  const problem = filtersProblem(filters);
  const daysInvalid = parseDays(daysDraft) === null;
  const query = queryFromFilters(filters);

  // The filters live in the address (replaced, not pushed, so Back leaves the page rather than undoing a filter).
  useEffect(() => {
    if (problem !== null) return;
    window.history.replaceState(window.history.state, "", `${routeHref("journey")}${query ? `?${query}` : ""}`);
  }, [query, problem]);

  useEffect(() => {
    if (problem !== null) return;
    const load = ++latest.current;
    setError(null);
    getJourney(toJourneyQuery(filtersFromQuery(new URLSearchParams(query))))
      .then((result) => {
        if (load === latest.current) setLoaded({ query, journey: result });
      })
      .catch((caught: unknown) => {
        if (load === latest.current) setError(caught instanceof ApiError ? caught.message : "Request failed");
      });
    // Applications reloading (a sync, an edit elsewhere) may change the journey too.
  }, [query, problem, applications, retry]);

  const journey = loaded !== null && loaded.query === query ? loaded.journey : null;
  const layout = useMemo(() => (journey && journey.flow_total > 0 ? layoutJourney(journey) : null), [journey]);
  const selectedIds = journey && selection ? selectionIds(journey, selection) : null;
  const activeSelection = selectedIds === null ? null : selection;

  function select(next: Selection) {
    focusPanel.current = true;
    setSelection(next);
  }

  // The panel sits below the chart, where nothing visible would happen otherwise: focus its heading (announcing it).
  // On narrow screens (the stylesheet's 860px breakpoint) scroll the heading up unless it is already in the top half
  // of the screen. On wider ones bring the panel just into view, and only when its heading is off-screen, so the
  // chart stays in sight while bands are compared.
  useEffect(() => {
    if (!focusPanel.current || selection === null) return;
    focusPanel.current = false;
    const heading = panelHeading.current;
    if (heading === null) return;
    heading.focus({ preventScroll: true });
    const { top, bottom } = heading.getBoundingClientRect();
    const outOfView = top < 0 || bottom > window.innerHeight;
    if (window.innerWidth > 860) {
      if (outOfView) (heading.closest("aside") ?? heading).scrollIntoView?.({ block: "nearest" });
    } else if (outOfView || top > window.innerHeight / 2) {
      heading.scrollIntoView?.({ block: "start" });
    }
  }, [selection]);

  function update(patch: Partial<JourneyFilters>) {
    setFilters((current) => ({ ...current, ...patch }));
  }

  function changeDays(value: string) {
    setDaysDraft(value);
    const days = parseDays(value);
    if (days !== null) update({ noResponseDays: days });
  }

  const options = cycleOptions(applications, filters);
  const scope = options.find((option) => option.value === cycleValue(filters.season, filters.year))?.label ?? "All cycles";

  return (
    <section className="page journey-page" aria-labelledby="journey-title">
      <div>
        <h1 id="journey-title">Journey</h1>
        <p className="journey-caption">
          Where your applications went, from each one’s status history
          {journey && <>, as of {formatDate(journey.as_of)}</>}.
        </p>
      </div>

      <div className="journey-filters">
        <div className="field">
          <label htmlFor="journey-cycle">Cycle</label>
          <select id="journey-cycle" value={cycleValue(filters.season, filters.year)} onChange={(event) => update(parseCycleValue(event.target.value))}>
            <option value="">All cycles</option>
            {options.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
          </select>
        </div>
        <div className="field">
          <label htmlFor="journey-role">Role type</label>
          <select id="journey-role" value={filters.roleType ?? ""} onChange={(event) => update({ roleType: (event.target.value || null) as RoleType | null })}>
            <option value="">All role types</option>
            {Object.entries(ROLE_TYPE_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
        </div>
        <div className="field">
          <label htmlFor="journey-from">Applied from</label>
          <input id="journey-from" type="date" value={filters.from ?? ""} onChange={(event) => update({ from: event.target.value || null })} />
        </div>
        <div className="field">
          <label htmlFor="journey-to">Applied to</label>
          <input id="journey-to" type="date" value={filters.to ?? ""} onChange={(event) => update({ to: event.target.value || null })} />
        </div>
        <div className="field">
          <label htmlFor="journey-days">No response after</label>
          <span className="journey-days">
            <input
              id="journey-days" inputMode="numeric" value={daysDraft} onChange={(event) => changeDays(event.target.value)}
              aria-invalid={daysInvalid || undefined} aria-describedby={daysInvalid ? daysErrorId : undefined}
            />
            days
          </span>
          {daysInvalid && <span id={daysErrorId} className="journey-field-error">Enter a whole number of days from 1 to 365.</span>}
        </div>
      </div>

      {problem !== null ? (
        <p role="alert" className="error">{problem}</p>
      ) : daysInvalid ? (
        <p className="journey-muted">Fix “No response after” to see the journey.</p>
      ) : error !== null ? (
        <div role="alert" className="error">
          <p>Could not load the journey: {error}</p>
          <button type="button" onClick={() => setRetry((current) => current + 1)}>Retry</button>
        </div>
      ) : journey === null ? (
        <p role="status" className="muted">Loading journey…</p>
      ) : (
        <>
          <NotShown journey={journey} />
          <div className="journey-body">
            <section className="journey-chart" aria-labelledby="journey-chart-title">
              <p className="journey-eyebrow">
                {scope}{filters.roleType && ` · ${ROLE_TYPE_LABELS[filters.roleType]}`} · {applicationCount(journey.flow_total)}
              </p>
              <h2 id="journey-chart-title">Where {applicationCount(journey.flow_total)} went</h2>
              {layout === null ? (
                <>
                  <p className="empty">No applications with a known status match these filters.</p>
                  <ExportPanel
                    journey={journey} layout={null} filters={filters} scope={scope} applications={applications}
                    title={chartText(journey, scope).title} description={chartText(journey, scope).description}
                  />
                </>
              ) : (
                <Chart
                  journey={journey} layout={layout} scope={scope} filters={filters} applications={applications}
                  selection={activeSelection} onSelect={select}
                />
              )}
              <p className="journey-source">
                Source: status history of {applicationCount(journey.total)}
                {journey.total !== journey.flow_total && <> ({journey.flow_total} in the chart)</>}
                , {statusChangeCount(journey)} status change{statusChangeCount(journey) === 1 ? "" : "s"}, as of{" "}
                {formatDate(journey.as_of)}. The CSV lists the same applications and changes.
              </p>
            </section>
            <SelectionPanel
              journey={journey} layout={layout} selection={activeSelection} ids={selectedIds ?? []}
              applications={applications} headingRef={panelHeading} onClear={() => setSelection(null)}
            />
          </div>
        </>
      )}
    </section>
  );
}

const MISSING: Record<string, string> = {
  unknown_cycle: "cycle", unknown_role_type: "role type", unknown_date: "application date", unknown_status: "status",
};

/** "cycle", "cycle or status", "cycle, role type or status". */
function orList(items: string[]): string {
  return items.length < 2 ? items.join("") : `${items.slice(0, -1).join(", ")} or ${items.at(-1)}`;
}

function NotShown({ journey }: { journey: Journey }) {
  const buckets = journey.excluded.filter((bucket) => bucket.count > 0);
  if (buckets.length === 0) return null;
  const total = buckets.reduce((sum, bucket) => sum + bucket.count, 0);
  return (
    <section className="journey-not-shown" aria-label="Not shown">
      <span>{applicationCount(total)} not shown:</span>
      {buckets.map((bucket) => (
        <button
          key={bucket.key} type="button" className="filter-button"
          aria-label={`Show ${bucket.count} with ${bucket.label.toLowerCase()} in Applications`}
          onClick={() => showInApplications({ ids: bucket.application_ids, label: `${bucket.label} (not in Journey)` })}
        >
          {bucket.label} <span className="filter-count">{bucket.count}</span>
        </button>
      ))}
      <span className="journey-muted">
        These rows have no recorded {orList(buckets.map((bucket) => MISSING[bucket.key]))}, which the chart or its
        filters need, so they can&apos;t be placed (unknown values are never guessed). Each is counted once, under
        the first one missing.
      </span>
    </section>
  );
}

type ChartProps = {
  journey: Journey; layout: SankeyLayout; scope: string; filters: JourneyFilters; applications: Application[];
  selection: Selection | null; onSelect: (selection: Selection) => void;
};

function Chart({ journey, layout, scope, filters, applications, selection, onSelect }: ChartProps) {
  const tableView = useRef<HTMLDetailsElement>(null);
  const table = useRef<HTMLTableElement>(null);
  const days = journey.no_response_days;
  const nodes = new Map<string, PlacedNode>(layout.nodes.map((node) => [node.id, node]));
  const { summary, title, description } = chartText(journey, scope);
  // The scroll hint shows wherever the chart is wider than its box (the drawing keeps 11px labels, so this happens
  // well above phone widths); the stylesheet also shows it on narrow screens where this can't be measured.
  const scroller = useRef<HTMLDivElement>(null);
  const [overflowing, setOverflowing] = useState(false);
  useEffect(() => {
    const box = scroller.current;
    if (!box || typeof ResizeObserver === "undefined") return;
    const check = () => setOverflowing(box.scrollWidth > box.clientWidth + 1);
    check();
    const observer = new ResizeObserver(check);
    observer.observe(box);
    return () => observer.disconnect();
  }, [layout]);
  return (
    <>
      <p className="journey-summary">{summary} Select a stage or band to list its applications.</p>
      <ul className="journey-legend" aria-label="Band colours">
        {LEGEND.map(([tone, label]) => <li key={tone}><span className="journey-swatch" data-tone={tone} aria-hidden="true" />{label}</li>)}
        <li><span className="journey-swatch" data-tone="selected" aria-hidden="true" />Selected</li>
      </ul>
      {/* A button, not an in-page link: "#…" hrefs are routes here. Skips the chart's many Tab stops. */}
      <button
        type="button" className="journey-skip"
        onClick={() => { if (tableView.current) tableView.current.open = true; table.current?.focus(); }}
      >
        Skip to table
      </button>
      <p className="journey-scroll-hint" aria-hidden="true" data-overflowing={overflowing ? "" : undefined}>Scroll sideways to see the whole chart</p>
      <div className="journey-sankey-scroll" ref={scroller}>
        <JourneySankey
          layout={layout} title={title} description={description} selection={selection} onSelect={onSelect}
        />
      </div>
      <p className="journey-definitions">
        <strong>All applications</strong>: every application in these filters with a known status (rows first recorded at
        a later stage flow straight there). <strong>No response</strong>: Applied, no status change for {days}+ days.{" "}
        <strong>Still waiting</strong>: Applied, last status change under {days} days ago.
      </p>
      <ExportPanel
        journey={journey} layout={layout} filters={filters} scope={scope} title={title} description={description}
        applications={applications}
      />
      <details className="journey-table" ref={tableView}>
        <summary>Table view ({layout.links.length} flows)</summary>
        <div className="journey-table-scroll">
        <table ref={table} tabIndex={-1}>
          <caption>Every flow in the chart, with its number of applications</caption>
          <thead><tr><th scope="col">From</th><th scope="col">To</th><th scope="col">Applications</th></tr></thead>
          <tbody>
            {layout.links.map((link) => (
              <tr key={link.key} aria-current={selection?.kind === "link" && selection.key === link.key ? "true" : undefined}>
                <td>
                  <button type="button" className="link" aria-label={`Select ${linkName(link, nodes)}`} onClick={() => onSelect({ kind: "link", key: link.key })}>
                    {nodes.get(link.source)!.displayLabel}
                  </button>
                </td>
                <td>{nodes.get(link.target)!.displayLabel}</td>
                <td className="journey-number">{link.value}</td>
              </tr>
            ))}
          </tbody>
        </table>
        </div>
      </details>
    </>
  );
}

type PanelProps = {
  journey: Journey;
  layout: SankeyLayout | null;
  selection: Selection | null;
  ids: string[];
  applications: Application[];
  headingRef: RefObject<HTMLHeadingElement | null>;
  onClear: () => void;
};

function SelectionPanel({ journey, layout, selection, ids, applications, headingRef, onClear }: PanelProps) {
  if (selection === null || layout === null) {
    return (
      <aside className="journey-selection" aria-label="Selection">
        <p className="journey-eyebrow">Selection</p>
        <p className="journey-muted">Select a stage or band in the chart, or a flow in the table, to list its applications.</p>
      </aside>
    );
  }
  const nodes = new Map(journey.nodes.map((node) => [node.id, node]));
  const link = selection.kind === "link" ? layout.links.find((item) => linkKey(item) === selection.key)! : null;
  const target = nodes.get(link ? link.target : (selection as { id: string }).id)!;
  const label = link ? `${displayLabel(nodes.get(link.source)!)} → ${displayLabel(target)}` : displayLabel(target);
  const definition = nodeDefinition(target, journey.no_response_days);
  const byId = new Map(applications.map((application) => [application.application_id, application]));
  const rows = ids.flatMap((id) => byId.get(id) ?? []);
  const missing = ids.length - rows.length;
  return (
    <aside className="journey-selection" aria-labelledby="journey-selection-title">
      <p className="journey-eyebrow">{link ? "Selected flow" : "Selected stage"}</p>
      <h2 id="journey-selection-title" ref={headingRef} tabIndex={-1}>{label} <span className="journey-number">· {ids.length}</span></h2>
      {definition && <p className="journey-muted">{definition}</p>}
      <div className="journey-selection-actions">
        <button type="button" className="primary" onClick={() => showInApplications({ ids, label })}>Show {ids.length} in Applications</button>
        <button type="button" onClick={onClear}>Clear selection</button>
      </div>
      {missing > 0 && <p className="journey-muted">{missing} no longer in your list.</p>}
      <ul className="journey-selection-list">
        {rows.map((application) => (
          <li key={application.application_id}>
            <span className="journey-selection-company">{application.company ?? UNKNOWN}</span>
            <StatusChip status={application.status} />
            <span className="journey-selection-role">{application.role ?? UNKNOWN}</span>
            <span className="journey-muted">
              {formatCycle(application.season, application.year)} · {application.application_date ? `Applied ${formatDate(application.application_date)}` : "Application date unknown"}
            </span>
          </li>
        ))}
      </ul>
    </aside>
  );
}
