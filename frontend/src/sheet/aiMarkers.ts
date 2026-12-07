import type { AiChange, Application } from "../api/types";

function latestAiFieldChanges(changes: AiChange[], applications: Application[]): Map<string, Map<string, AiChange>> {
  const latest = new Map<string, Map<string, AiChange>>();
  for (const change of changes) {
    if (change.undone_at !== null || change.application_id === null) continue;
    let fields = latest.get(change.application_id);
    if (!fields) {
      fields = new Map();
      latest.set(change.application_id, fields);
    }
    for (const field of Object.keys(change.changes)) {
      const previous = fields.get(field);
      if (!previous || change.received_at > previous.received_at) fields.set(field, change);
    }
  }
  for (const application of applications) {
    const fields = latest.get(application.application_id);
    if (!fields) continue;
    for (const [field, change] of fields) {
      if (field in application && application[field as keyof Application] !== change.changes[field].after) fields.delete(field);
    }
  }
  return latest;
}

/** How long an AI change stays tinted in the grid. */
export const RECENT_CHANGE_DAYS = 7;

/**
 * Fields per application whose current value the AI set in the last RECENT_CHANGE_DAYS days (by the email's
 * received time): the latest AI change to the field, not undone, and still the field's value (a later hand edit
 * to another value clears it).
 */
export function recentAiFields(changes: AiChange[], applications: Application[], now: Date): Map<string, Set<string>> {
  const since = now.getTime() - RECENT_CHANGE_DAYS * 24 * 60 * 60 * 1000;
  const recent = new Map<string, Set<string>>();
  for (const [applicationId, fields] of latestAiFieldChanges(changes, applications)) {
    const recentFields = new Set([...fields].filter(([, change]) => Date.parse(change.received_at) >= since).map(([field]) => field));
    if (recentFields.size > 0) recent.set(applicationId, recentFields);
  }
  return recent;
}

/** Whether undoing an AI change can still succeed: not undone, and the row still holds what the AI wrote (an
 *  AI-created row must be unedited). The server checks the same before undoing. */
export function canUndoAiChange(change: AiChange, application: Application): boolean {
  if (change.undone_at !== null || change.action === "ignored" || change.application_id !== application.application_id) return false;
  if (change.action === "created") return application.version === 1;
  return Object.entries(change.changes).every(([field, { after }]) => field in application && application[field as keyof Application] === after);
}

export function aiChangeError(error: unknown, change?: AiChange): string {
  if (error instanceof Error) {
    if (error.message === "changed_since") return change?.action === "created" ? "This row changed after the AI added it." : "This cell changed after the AI set it.";
    if (error.message === "already_undone") return "Already undone.";
    return error.message;
  }
  return "Could not update the AI change.";
}
