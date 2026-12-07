import type { Application, RecentChange } from "../api/types";

/** How long a change by rules or the AI stays tinted in the grid. */
export const RECENT_CHANGE_DAYS = 7;

/**
 * Fields per application to tint: the server lists, per row and field, the latest change if rules or the AI made
 * it (so a later hand edit or an undone AI change is already left out). Here it must also still be the field's
 * current value (a local edit since the list loaded) and inside the window by this clock.
 */
export function recentFields(changes: RecentChange[], applications: Application[], now: Date): Map<string, Set<string>> {
  const since = now.getTime() - RECENT_CHANGE_DAYS * 24 * 60 * 60 * 1000;
  const byId = new Map(applications.map((application) => [application.application_id, application]));
  const recent = new Map<string, Set<string>>();
  for (const change of changes) {
    const application = byId.get(change.application_id);
    if (!application || !(change.field in application) || Date.parse(change.changed_at) < since) continue;
    if (application[change.field as keyof Application] !== change.after) continue;
    let fields = recent.get(change.application_id);
    if (!fields) {
      fields = new Set();
      recent.set(change.application_id, fields);
    }
    fields.add(change.field);
  }
  return recent;
}
