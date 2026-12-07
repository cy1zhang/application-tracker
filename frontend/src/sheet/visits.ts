export const LAST_VISIT_STORAGE_KEY = "application-tracker:last-visit";

// One visit is one page load. The first call reads the previous visit's start and stores this visit's start, so
// "New since last visit" stays fixed for the whole page load (remounts and React StrictMode included).
let session: { previous: string | null } | undefined;

/** When the previous visit started (ISO), or null on a first visit or when storage is unavailable. */
export function previousVisit(): string | null {
  if (session === undefined) {
    let previous: string | null = null;
    try {
      const stored = localStorage.getItem(LAST_VISIT_STORAGE_KEY);
      if (stored !== null && !Number.isNaN(Date.parse(stored))) previous = stored;
    } catch {
      // Blocked storage: treat as a first visit.
    }
    try {
      localStorage.setItem(LAST_VISIT_STORAGE_KEY, new Date().toISOString());
    } catch {
      // Storage can be full or blocked; the next visit then counts as a first visit.
    }
    session = { previous };
  }
  return session.previous;
}

/** Starts a new visit on the next previousVisit() call (tests). */
export function resetVisitSession(): void {
  session = undefined;
}
