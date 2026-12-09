import type { Application, JourneyQuery, RoleType, Season } from "../api/types";
import { ROLE_TYPE_LABELS, SEASON_LABELS } from "../applications/labels";

/** Journey filters. Kept in the route query (#/journey?season=…) so reload and Back keep them. */
export type JourneyFilters = {
  season: Season | null;
  year: number | null;
  /** "unknown" selects rows whose role type is unknown or missing (the endpoint's rule). */
  roleType: RoleType | null;
  /** Inclusive bounds on the application date, YYYY-MM-DD. */
  from: string | null;
  to: string | null;
  noResponseDays: number;
};

export const DEFAULT_NO_RESPONSE_DAYS = 30;
export const DEFAULT_JOURNEY_FILTERS: JourneyFilters = {
  season: null, year: null, roleType: null, from: null, to: null, noResponseDays: DEFAULT_NO_RESPONSE_DAYS,
};

/** A real calendar day as YYYY-MM-DD (year 1 or later, as the endpoint accepts), so a URL can't cause a 422. */
function calendarDate(value: string | null): string | null {
  const match = value === null ? null : /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return null;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const date = new Date(0);
  date.setUTCFullYear(year, month - 1, day);
  const valid = year >= 1 && date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
  return valid ? value : null;
}

function oneOf<T extends string>(value: string | null, allowed: Record<T, string>): T | null {
  return value !== null && Object.hasOwn(allowed, value) ? (value as T) : null;
}

function wholeNumber(value: string | null, min: number, max: number): number | null {
  if (value === null || !/^\s*\d+\s*$/.test(value)) return null;
  const number = Number(value);
  return number >= min && number <= max ? number : null;
}

/** No-response days as typed: a whole number from 1 to 365, else null. */
export function parseDays(value: string): number | null {
  return wholeNumber(value, 1, 365);
}

/** Malformed values fall back to the defaults (the endpoint would reject them). */
export function filtersFromQuery(query: URLSearchParams): JourneyFilters {
  return {
    season: oneOf<Season>(query.get("season"), SEASON_LABELS),
    year: wholeNumber(query.get("year"), 1, 9999),
    roleType: oneOf<RoleType>(query.get("role"), ROLE_TYPE_LABELS),
    from: calendarDate(query.get("from")),
    to: calendarDate(query.get("to")),
    noResponseDays: parseDays(query.get("days") ?? "") ?? DEFAULT_NO_RESPONSE_DAYS,
  };
}

export function queryFromFilters(filters: JourneyFilters): string {
  const query = new URLSearchParams();
  if (filters.season !== null) query.set("season", filters.season);
  if (filters.year !== null) query.set("year", String(filters.year));
  if (filters.roleType !== null) query.set("role", filters.roleType);
  if (filters.from !== null) query.set("from", filters.from);
  if (filters.to !== null) query.set("to", filters.to);
  if (filters.noResponseDays !== DEFAULT_NO_RESPONSE_DAYS) query.set("days", String(filters.noResponseDays));
  return query.toString();
}

export function toJourneyQuery(filters: JourneyFilters): JourneyQuery {
  const query: JourneyQuery = { no_response_days: filters.noResponseDays };
  if (filters.season !== null) query.cycle_season = filters.season;
  if (filters.year !== null) query.cycle_year = filters.year;
  if (filters.roleType !== null) query.role_type = filters.roleType;
  if (filters.from !== null) query.from = filters.from;
  if (filters.to !== null) query.to = filters.to;
  return query;
}

/** Why these filters can't be sent, or null. */
export function filtersProblem(filters: JourneyFilters): string | null {
  return filters.from !== null && filters.to !== null && filters.from > filters.to ? "“From” must be on or before “To”." : null;
}

export type CycleOption = { value: string; label: string };

export function cycleValue(season: Season | null, year: number | null): string {
  return season === null && year === null ? "" : `${season ?? ""}-${year ?? ""}`;
}

export function parseCycleValue(value: string): Pick<JourneyFilters, "season" | "year"> {
  const [season, year] = value.split("-");
  return { season: oneOf<Season>(season ?? null, SEASON_LABELS), year: wholeNumber(year ?? null, 1, 9999) };
}

function cycleLabel(season: Season | null, year: number | null): string {
  if (season !== null && year !== null) return `${SEASON_LABELS[season]} ${year}`;
  if (season !== null) return `${SEASON_LABELS[season]} (any year)`;
  return `${year} (any season)`;
}

// Newest first inside a year.
const SEASON_ORDER: readonly Season[] = ["fall", "summer", "spring", "winter"];

/** Complete cycles present in the applications, newest first, plus the selected cycle if it isn't among them. */
export function cycleOptions(applications: Application[], filters: JourneyFilters): CycleOption[] {
  const cycles = new Map<string, [Season | null, number | null]>();
  for (const { season, year } of applications) {
    if (season !== null && year !== null) cycles.set(cycleValue(season, year), [season, year]);
  }
  if (filters.season !== null || filters.year !== null) cycles.set(cycleValue(filters.season, filters.year), [filters.season, filters.year]);
  return [...cycles.entries()]
    .sort(([, [seasonA, yearA]], [, [seasonB, yearB]]) =>
      (yearB ?? 0) - (yearA ?? 0) || (seasonA === null ? 4 : SEASON_ORDER.indexOf(seasonA)) - (seasonB === null ? 4 : SEASON_ORDER.indexOf(seasonB)))
    .map(([value, [season, year]]) => ({ value, label: cycleLabel(season, year) }));
}
