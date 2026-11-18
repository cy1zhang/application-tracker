import type {
  Application,
  ApplicationStatus,
  Season,
} from "../api/types";

export const ALL = "all";
export const UNKNOWN_VALUE = "unknown";

export interface Filters {
  season: Season | typeof UNKNOWN_VALUE | typeof ALL;
  year: string;
  status: ApplicationStatus | typeof UNKNOWN_VALUE | typeof ALL;
  search: string;
}

export const DEFAULT_FILTERS: Filters = {
  season: ALL,
  year: ALL,
  status: ALL,
  search: "",
};

export function filterApplications(
  applications: Application[],
  filters: Filters,
): Application[] {
  const search = filters.search.trim().toLocaleLowerCase();
  return applications.filter((application) => {
    const season = application.season ?? UNKNOWN_VALUE;
    const year = application.year === null ? UNKNOWN_VALUE : String(application.year);
    const status = application.status ?? UNKNOWN_VALUE;
    if (filters.season !== ALL && season !== filters.season) return false;
    if (filters.year !== ALL && year !== filters.year) return false;
    if (filters.status !== ALL && status !== filters.status) return false;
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
