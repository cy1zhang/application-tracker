import type {
  Application,
  Season,
} from "../api/types";
import { statusKey, type StatusKey } from "./statuses";

export const ALL = "all";
export const UNKNOWN_VALUE = "unknown";

export interface Filters {
  season: Season | typeof UNKNOWN_VALUE | typeof ALL;
  year: string;
  /** Statuses to show; empty shows every status. */
  statuses: readonly StatusKey[];
  search: string;
  /** ISO timestamp: only rows updated after it (New since last visit); null shows all. */
  updatedAfter: string | null;
  /** Only rows whose season or year is unknown. */
  missingCycle: boolean;
}

export const DEFAULT_FILTERS: Filters = {
  season: ALL,
  year: ALL,
  statuses: [],
  search: "",
  updatedAfter: null,
  missingCycle: false,
};

export function filterApplications(
  applications: Application[],
  filters: Filters,
): Application[] {
  const search = filters.search.trim().toLocaleLowerCase();
  return applications.filter((application) => {
    const season = application.season ?? UNKNOWN_VALUE;
    const year = application.year === null ? UNKNOWN_VALUE : String(application.year);
    if (filters.season !== ALL && season !== filters.season) return false;
    if (filters.year !== ALL && year !== filters.year) return false;
    if (filters.statuses.length > 0 && !filters.statuses.includes(statusKey(application.status))) return false;
    if (filters.updatedAfter !== null && !(Date.parse(application.updated_at) > Date.parse(filters.updatedAfter))) return false;
    if (filters.missingCycle && application.season !== null && application.year !== null) return false;
    if (search) {
      return [application.company, application.role].some((value) =>
        value?.toLocaleLowerCase().includes(search),
      );
    }
    return true;
  });
}

export function yearOptions(applications: Application[]): number[] {
  const years = new Set<number>();
  for (const application of applications) {
    if (application.year !== null) {
      years.add(application.year);
    }
  }
  return [...years].sort((a, b) => b - a);
}
