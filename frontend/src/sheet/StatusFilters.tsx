import { useId } from "react";

import type { Application } from "../api/types";
import { filterApplications, type Filters } from "../applications/filtering";
import { ACTIVE_STATUSES, STATUS_KEYS, isActive, statusKey, statusLabel, type StatusKey } from "../applications/statuses";

type Props = {
  applications: Application[];
  filters: Filters;
  onChange: (next: Filters) => void;
};

/** Selected statuses in display order, so labels and comparisons don't depend on click order. */
function ordered(statuses: Iterable<StatusKey>): StatusKey[] {
  const selected = new Set(statuses);
  return STATUS_KEYS.filter((key) => selected.has(key));
}

function sameStatuses(a: readonly StatusKey[], b: readonly StatusKey[]): boolean {
  const left = ordered(a);
  const right = ordered(b);
  return left.length === right.length && left.every((key, index) => key === right[index]);
}

function orList(labels: string[]): string {
  return labels.length < 2 ? labels.join("") : `${labels.slice(0, -1).join(", ")} or ${labels[labels.length - 1]}`;
}

/** Active, New since last visit, Missing cycle, and the "Status is …" chip that clears the totals-bar selection.
 *  Each count is the number of rows the button would show, given the other filters. */
export function QuickFilters({ applications, filters, onChange, lastVisit }: Props & { lastVisit: string | null }) {
  const anyStatus = filterApplications(applications, { ...filters, statuses: [] });
  const activeCount = anyStatus.filter(isActive).length;
  const activePressed = sameStatuses(filters.statuses, ACTIVE_STATUSES);
  const newCount = lastVisit === null ? 0 : filterApplications(applications, { ...filters, updatedAfter: lastVisit }).length;
  const missingCount = filterApplications(applications, { ...filters, missingCycle: true }).length;
  const statusFilter = filters.statuses.length > 0 ? `Status is ${orList(ordered(filters.statuses).map(statusLabel))}` : null;

  return (
    <div className="quick-filters" role="group" aria-label="Quick filters">
      <button type="button" className="filter-button" aria-pressed={activePressed}
        onClick={() => onChange({ ...filters, statuses: activePressed ? [] : [...ACTIVE_STATUSES] })}>
        <span className="filter-dot filter-dot--active" aria-hidden="true" />Active <span className="filter-count">{activeCount}</span>
      </button>
      <button type="button" className="filter-button" aria-pressed={filters.updatedAfter !== null} disabled={lastVisit === null}
        title={lastVisit === null ? "Available from your next visit" : undefined}
        onClick={() => onChange({ ...filters, updatedAfter: filters.updatedAfter === null ? lastVisit : null })}>
        <span className="filter-dot filter-dot--new" aria-hidden="true" />New since last visit <span className="filter-count">{newCount}</span>
      </button>
      <button type="button" className="filter-button" aria-pressed={filters.missingCycle}
        onClick={() => onChange({ ...filters, missingCycle: !filters.missingCycle })}>
        <span className="filter-swatch filter-swatch--needs-input" aria-hidden="true" />Missing cycle <span className="filter-count">{missingCount}</span>
      </button>
      {statusFilter !== null && (
        <button type="button" className="filter-button filter-clear" aria-label={`${statusFilter}, clear filter`} onClick={() => onChange({ ...filters, statuses: [] })}>
          {statusFilter}
          <svg aria-hidden="true" width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="1.6"><path d="M2 2l6 6M8 2 2 8" /></svg>
        </button>
      )}
    </div>
  );
}

/** One toggle per status (Unknown last), counting rows that match every filter except the status selection. */
export function StatusTotals({ applications, filters, onChange }: Props) {
  const labelId = useId();
  const counts = new Map<StatusKey, number>();
  for (const application of filterApplications(applications, { ...filters, statuses: [] })) {
    const key = statusKey(application.status);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }

  function toggle(key: StatusKey) {
    const next = filters.statuses.includes(key) ? filters.statuses.filter((item) => item !== key) : [...filters.statuses, key];
    onChange({ ...filters, statuses: ordered(next) });
  }

  return (
    <div className="status-totals" role="group" aria-labelledby={labelId}>
      <span id={labelId} className="status-totals-label">Status</span>
      {STATUS_KEYS.map((key) => (
        <button key={key} type="button" className="status-total" aria-pressed={filters.statuses.includes(key)} onClick={() => toggle(key)}>
          <span className={`status-swatch status-chip--${key}`} aria-hidden="true" />{statusLabel(key)} <span className="filter-count">{counts.get(key) ?? 0}</span>
        </button>
      ))}
    </div>
  );
}
