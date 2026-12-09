import type { AiChange, Application } from "../api/types";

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
    if (error.message === "not_undoable") return "This change can't be undone.";
    return error.message;
  }
  return "Could not update the AI change.";
}
