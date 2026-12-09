import { useEffect, useRef, useState } from "react";

import type { Application } from "../api/types";
import { navigate } from "../shell/routes";

/** Applications picked on the Journey page, shown in the grid. Lives in history.state, so Back/Forward/reload agree. */
export type JourneyGridFilter = {
  /** Distinguishes one "Show in Applications" from the next. */
  id: string;
  ids: string[];
  /** What was picked, e.g. "Interviewing → Offer". */
  label: string;
};

const STATE_KEY = "journeyFilter";
let sequence = 0;

function readFilter(): JourneyGridFilter | null {
  const state: unknown = window.history.state;
  if (typeof state !== "object" || state === null) return null;
  const filter = (state as Record<string, unknown>)[STATE_KEY] as JourneyGridFilter | undefined;
  return filter && Array.isArray(filter.ids) ? filter : null;
}

export function showInApplications({ ids, label }: { ids: string[]; label: string }): void {
  sequence += 1;
  const filter: JourneyGridFilter = { id: `${Date.now()}-${sequence}`, ids, label };
  navigate("applications", { [STATE_KEY]: filter });
}

/**
 * The Journey filter of the current history entry. `onApplied` runs when a pick not applied before arrives by
 * navigation (not on mount, and not when Forward returns to the last pick), so the grid can drop filters that would
 * hide the picked rows without undoing filters typed while that pick was showing.
 */
export function useJourneyGridFilter(onApplied?: () => void) {
  const [filter, setFilter] = useState(readFilter);
  const applied = useRef(onApplied);
  applied.current = onApplied;
  const lastApplied = useRef(filter?.id);

  useEffect(() => {
    const sync = () => {
      const next = readFilter();
      if (next !== null && next.id !== lastApplied.current) {
        lastApplied.current = next.id;
        applied.current?.();
      }
      setFilter(next);
    };
    window.addEventListener("hashchange", sync);
    window.addEventListener("popstate", sync);
    return () => {
      window.removeEventListener("hashchange", sync);
      window.removeEventListener("popstate", sync);
    };
  }, []);

  function clear() {
    const state = { ...(window.history.state as Record<string, unknown> | null) };
    delete state[STATE_KEY];
    window.history.replaceState(state, "", window.location.href);
    setFilter(null);
  }

  return { filter, clear };
}

export function inJourneyFilter(applications: Application[], filter: JourneyGridFilter | null): Application[] {
  if (filter === null) return applications;
  const ids = new Set(filter.ids);
  return applications.filter((application) => ids.has(application.application_id));
}

/** "Showing 12 from Journey: … · Clear" above the grid. `shown` = picked rows still in the list. */
export function JourneyFilterChip({ filter, shown, onClear }: { filter: JourneyGridFilter; shown: number; onClear: () => void }) {
  const missing = filter.ids.length - shown;
  return (
    <p className="journey-filter-chip">
      <span role="status">
        Showing <strong>{shown}</strong> from Journey: {filter.label}
        {missing > 0 && <span className="journey-filter-chip-note"> ({missing} no longer in your list)</span>}
      </span>
      <button type="button" className="filter-button" aria-label="Clear Journey filter" onClick={onClear}>Clear</button>
    </p>
  );
}
