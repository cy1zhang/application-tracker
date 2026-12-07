import type { Application, ApplicationStatus } from "../api/types";
import { STATUS_LABELS, UNKNOWN } from "./labels";

/** A status, or "unknown" for an application whose status is null (never inferred). */
export type StatusKey = ApplicationStatus | "unknown";

/** Every status in display order, Unknown last. Derived from STATUS_LABELS so new statuses appear everywhere. */
export const STATUS_KEYS: readonly StatusKey[] = [...(Object.keys(STATUS_LABELS) as ApplicationStatus[]), "unknown"];

/** The active pipeline: pinned above the rest of the grid and selected by the Active quick filter. */
export const ACTIVE_STATUSES: readonly ApplicationStatus[] = ["oa_received", "interviewing", "offer"];

export function statusKey(status: ApplicationStatus | null): StatusKey {
  return status ?? "unknown";
}

export function statusLabel(key: StatusKey): string {
  return key === "unknown" ? UNKNOWN : STATUS_LABELS[key];
}

export function isActive(application: Application): boolean {
  return application.status !== null && ACTIVE_STATUSES.includes(application.status);
}
