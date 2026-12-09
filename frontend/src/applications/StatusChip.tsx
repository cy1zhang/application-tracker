import type { ApplicationStatus } from "../api/types";
import { statusKey, statusLabelWithRound } from "./statuses";

/** A status as a coloured chip; null renders the dashed "Unknown" chip (status is never guessed). A known interview
 *  round is named on an interviewing chip. */
export function StatusChip({ status, round = null }: { status: ApplicationStatus | null; round?: number | null }) {
  return <span className={`status-chip status-chip--${statusKey(status)}`}>{statusLabelWithRound(status, round)}</span>;
}
