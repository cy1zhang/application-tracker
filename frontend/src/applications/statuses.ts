import type { Application, ApplicationStatus } from "../api/types";
import { STATUS_LABELS, UNKNOWN } from "./labels";

/** A status, or "unknown" for an application whose status is null (never inferred). */
export type StatusKey = ApplicationStatus | "unknown";

/** Every status in display order, Unknown last. Derived from STATUS_LABELS so new statuses appear everywhere. */
export const STATUS_KEYS: readonly StatusKey[] = [...(Object.keys(STATUS_LABELS) as ApplicationStatus[]), "unknown"];

/** The active pipeline: pinned above the rest of the grid and selected by the Active quick filter. An accepted or
 *  declined offer has ended the pipeline, so it is not active. */
export const ACTIVE_STATUSES: readonly ApplicationStatus[] = ["oa_received", "interviewing", "offer"];

/** Statuses at which an interview round can be recorded: interviewing and every status that can follow it (mirrors
 *  the backend's INTERVIEW_ROUND_STATUSES). */
export const INTERVIEW_ROUND_STATUSES: readonly ApplicationStatus[] = [
  "interviewing", "offer", "offer_accepted", "offer_declined", "rejected", "withdrawn",
];

export function statusKey(status: ApplicationStatus | null): StatusKey {
  return status ?? "unknown";
}

export function statusLabel(key: StatusKey): string {
  return key === "unknown" ? UNKNOWN : STATUS_LABELS[key];
}

export function roundAllowed(status: ApplicationStatus | null): boolean {
  return status !== null && INTERVIEW_ROUND_STATUSES.includes(status);
}

/** Parses a typed round: null when blank (unknown), else the number, or an error message for the editor. */
/**
 * A typed round: null when blank (unknown). `stored` is the round the row already holds: keeping it is never
 * re-checked against the status (a status change never clears a round). `badInput` is the number input's
 * validity.badInput: text it cannot parse ("1e", "-") reads as "" and must not save as unknown.
 */
export function parseRound(
  text: string, status: ApplicationStatus | null, { stored = null, badInput = false }: { stored?: number | null; badInput?: boolean } = {},
): number | null | { error: string } {
  if (badInput) return { error: "Round must be a whole number from 1 to 99." };
  if (text.trim() === "") return null;
  const round = Number(text);
  if (!Number.isInteger(round) || round < 1 || round > 99) return { error: "Round must be a whole number from 1 to 99." };
  if (round !== stored && !roundAllowed(status)) return { error: "Set the status to Interviewing or later before adding a round." };
  return round;
}

/** The status label, naming the round for an interviewing row whose round is known ("Interview · round 2"). */
export function statusLabelWithRound(status: ApplicationStatus | null, round: number | null): string {
  if (status === "interviewing" && round !== null) return `Interview · round ${round}`;
  return statusLabel(statusKey(status));
}

export function isActive(application: Application): boolean {
  return application.status !== null && ACTIVE_STATUSES.includes(application.status);
}
