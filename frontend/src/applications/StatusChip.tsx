import type { ApplicationStatus } from "../api/types";
import { statusKey, statusLabel } from "./statuses";

/** A status as a coloured chip; null renders the dashed "Unknown" chip (status is never guessed). */
export function StatusChip({ status }: { status: ApplicationStatus | null }) {
  const key = statusKey(status);
  return <span className={`status-chip status-chip--${key}`}>{statusLabel(key)}</span>;
}
