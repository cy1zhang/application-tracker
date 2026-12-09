import { expect, test } from "vitest";

import type { Application } from "../api/types";
import { makeApplication } from "../test/fixtures";
import {
  DEFAULT_FILTERS,
  filterApplications,
  yearOptions,
} from "./filtering";

function ids(applications: Application[]): string[] {
  return applications.map((application) => application.application_id);
}

test("default filters include every role type without a role-type override", () => {
  const applications = [
    makeApplication({ application_id: "intern" }),
    makeApplication({ application_id: "coop", role_type: "co_op" }),
    makeApplication({ application_id: "full-time", role_type: "full_time_new_grad" }),
    makeApplication({ application_id: "unknown", role_type: "unknown" }),
    makeApplication({ application_id: "missing", role_type: null }),
  ];

  expect(ids(filterApplications(applications, DEFAULT_FILTERS))).toEqual([
    "intern",
    "coop",
    "full-time",
    "unknown",
    "missing",
  ]);
});

test("unknown season and year match missing values", () => {
  const applications = [
    makeApplication({ application_id: "known" }),
    makeApplication({ application_id: "no-season", season: null }),
    makeApplication({ application_id: "no-year", year: null }),
  ];

  expect(
    ids(filterApplications(applications, { ...DEFAULT_FILTERS, season: "unknown" })),
  ).toEqual(["no-season"]);
  expect(
    ids(filterApplications(applications, { ...DEFAULT_FILTERS, year: "unknown" })),
  ).toEqual(["no-year"]);
  expect(
    ids(filterApplications(applications, { ...DEFAULT_FILTERS, year: "2027" })),
  ).toEqual(["known", "no-season"]);
});

test("filters by any of several statuses, including unknown status; none selected shows all", () => {
  const applications = [
    makeApplication({ application_id: "applied" }),
    makeApplication({ application_id: "offer", status: "offer" }),
    makeApplication({ application_id: "missing", status: null }),
  ];

  expect(
    ids(filterApplications(applications, { ...DEFAULT_FILTERS, statuses: ["offer"] })),
  ).toEqual(["offer"]);
  expect(
    ids(filterApplications(applications, { ...DEFAULT_FILTERS, statuses: ["unknown"] })),
  ).toEqual(["missing"]);
  expect(
    ids(filterApplications(applications, { ...DEFAULT_FILTERS, statuses: ["offer", "unknown"] })),
  ).toEqual(["offer", "missing"]);
  expect(ids(filterApplications(applications, DEFAULT_FILTERS))).toEqual(["applied", "offer", "missing"]);
});

test("updated-after keeps rows changed strictly after the timestamp, comparing instants not strings", () => {
  const applications = [
    makeApplication({ application_id: "before", updated_at: "2026-11-01T09:00:00+00:00" }),
    makeApplication({ application_id: "same", updated_at: "2026-11-01T10:00:00Z" }),
    makeApplication({ application_id: "after-offset", updated_at: "2026-11-01T06:30:00-04:00" }),
  ];

  expect(
    ids(filterApplications(applications, { ...DEFAULT_FILTERS, updatedAfter: "2026-11-01T10:00:00.000Z" })),
  ).toEqual(["after-offset"]);
});

test("missing cycle keeps rows without a season or without a year", () => {
  const applications = [
    makeApplication({ application_id: "known" }),
    makeApplication({ application_id: "no-season", season: null }),
    makeApplication({ application_id: "no-year", year: null }),
    makeApplication({ application_id: "neither", season: null, year: null }),
  ];

  expect(
    ids(filterApplications(applications, { ...DEFAULT_FILTERS, missingCycle: true })),
  ).toEqual(["no-season", "no-year", "neither"]);
});

test("search is trimmed, case-insensitive, and covers company and role", () => {
  const applications = [
    makeApplication({ application_id: "a", company: "Acme", role: "Data Intern" }),
    makeApplication({
      application_id: "b",
      company: "Globex",
      role: "Platform Engineer",
    }),
    makeApplication({ application_id: "c", company: null, role: "Acme Labs" }),
  ];

  expect(
    ids(filterApplications(applications, { ...DEFAULT_FILTERS, search: "  ACME " })),
  ).toEqual(["a", "c"]);
  expect(
    ids(filterApplications(applications, { ...DEFAULT_FILTERS, search: "platform" })),
  ).toEqual(["b"]);
});

test("lists distinct known years, newest first", () => {
  const applications = [
    makeApplication({ year: 2026 }),
    makeApplication({ year: null }),
    makeApplication({ year: 2027 }),
    makeApplication({ year: 2026 }),
  ];

  expect(yearOptions(applications)).toEqual([2027, 2026]);
});
