import type { ApplicationStatus, Season } from "../api/types";
import { STATUS_LABELS, formatCycle } from "../applications/labels";

/** A row as people name it: "Company · Role", leaving out whichever part is unknown. */
export function rowName(row: { company: string | null; role: string | null }): string {
  return [row.company?.trim(), row.role?.trim()].filter(Boolean).join(" · ") || "Untitled row";
}

/** A proposed change in words, e.g. "Interviewing, round 2, Summer 2027"; null when nothing is proposed. */
export function describeProposal(
  status: ApplicationStatus | null, season: Season | null, year: number | null, round: number | null = null,
): string | null {
  const parts = [
    status ? STATUS_LABELS[status] : null,
    Number.isInteger(round) ? `round ${round}` : null,
    season !== null || year !== null ? formatCycle(season, year) : null,
  ].filter((part): part is string => part !== null);
  return parts.length > 0 ? parts.join(", ") : null;
}
