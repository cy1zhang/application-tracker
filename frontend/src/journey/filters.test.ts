import { expect, test } from "vitest";

import { makeApplication } from "../test/fixtures";
import {
  DEFAULT_JOURNEY_FILTERS, cycleOptions, filtersFromQuery, filtersProblem, parseDays, queryFromFilters, toJourneyQuery,
} from "./filters";

test("reads every filter from the route query", () => {
  const filters = filtersFromQuery(new URLSearchParams("season=summer&year=2027&role=co_op&from=2026-08-01&to=2026-12-06&days=45"));
  expect(filters).toEqual({ season: "summer", year: 2027, roleType: "co_op", from: "2026-08-01", to: "2026-12-06", noResponseDays: 45 });
});

test("ignores malformed values instead of guessing", () => {
  const filters = filtersFromQuery(new URLSearchParams("season=monsoon&year=20x7&role=boss&from=2026-13-01&to=yesterday&days=0"));
  expect(filters).toEqual(DEFAULT_JOURNEY_FILTERS);
  expect(filtersFromQuery(new URLSearchParams("days=366")).noResponseDays).toBe(30);
  expect(filtersFromQuery(new URLSearchParams("days=7.5")).noResponseDays).toBe(30);
  expect(filtersFromQuery(new URLSearchParams("from=2026-02-31&to=2027-02-29"))).toMatchObject({ from: null, to: null });
  expect(filtersFromQuery(new URLSearchParams("from=2028-02-29&to=0000-01-01"))).toMatchObject({ from: "2028-02-29", to: null });
});

test("writes only non-default filters, in a stable order, and round-trips", () => {
  expect(queryFromFilters(DEFAULT_JOURNEY_FILTERS)).toBe("");
  const filters = { ...DEFAULT_JOURNEY_FILTERS, season: "fall" as const, year: 2026, roleType: "unknown" as const, to: "2026-11-30", noResponseDays: 14 };
  expect(queryFromFilters(filters)).toBe("season=fall&year=2026&role=unknown&to=2026-11-30&days=14");
  expect(filtersFromQuery(new URLSearchParams(queryFromFilters(filters)))).toEqual(filters);
});

test("maps filters to the endpoint's parameters", () => {
  expect(toJourneyQuery(DEFAULT_JOURNEY_FILTERS)).toEqual({ no_response_days: 30 });
  expect(toJourneyQuery({ season: "summer", year: 2027, roleType: "internship", from: "2026-08-01", to: "2026-12-06", noResponseDays: 10 }))
    .toEqual({ cycle_season: "summer", cycle_year: 2027, role_type: "internship", from: "2026-08-01", to: "2026-12-06", no_response_days: 10 });
});

test("a date range that ends before it starts is a problem, not a request", () => {
  expect(filtersProblem({ ...DEFAULT_JOURNEY_FILTERS, from: "2026-12-01", to: "2026-11-01" })).toBe("“From” must be on or before “To”.");
  expect(filtersProblem({ ...DEFAULT_JOURNEY_FILTERS, from: "2026-11-01", to: "2026-11-01" })).toBeNull();
});

test("no-response days accept whole numbers from 1 to 365", () => {
  expect(parseDays("30")).toBe(30);
  expect(parseDays(" 1 ")).toBe(1);
  expect(parseDays("365")).toBe(365);
  for (const bad of ["", "0", "366", "2.5", "-3", "abc"]) expect(parseDays(bad)).toBeNull();
});

test("cycle options are the complete cycles present, newest first, plus the selected one", () => {
  const applications = [
    makeApplication({ application_id: "1", season: "summer", year: 2027 }),
    makeApplication({ application_id: "2", season: "fall", year: 2027 }),
    makeApplication({ application_id: "3", season: "summer", year: 2027 }),
    makeApplication({ application_id: "4", season: "winter", year: 2026 }),
    makeApplication({ application_id: "5", season: null, year: 2028 }),
    makeApplication({ application_id: "6", season: "spring", year: null }),
  ];
  expect(cycleOptions(applications, DEFAULT_JOURNEY_FILTERS)).toEqual([
    { value: "fall-2027", label: "Fall 2027" },
    { value: "summer-2027", label: "Summer 2027" },
    { value: "winter-2026", label: "Winter 2026" },
  ]);
  expect(cycleOptions([], { ...DEFAULT_JOURNEY_FILTERS, season: "spring", year: 2025 })).toEqual([{ value: "spring-2025", label: "Spring 2025" }]);
  expect(cycleOptions([], { ...DEFAULT_JOURNEY_FILTERS, year: 2025 })).toEqual([{ value: "-2025", label: "2025 (any season)" }]);
});
