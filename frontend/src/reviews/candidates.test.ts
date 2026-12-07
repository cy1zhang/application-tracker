import { expect, test } from "vitest";

import type { ReviewItem } from "../api/types";
import { makeApplication } from "../test/fixtures";
import { findCandidates, normalizeCompany, searchRows } from "./candidates";

const review: ReviewItem = {
  message_id: "m", reason: "ambiguous_application", subject: null, sender: null, evidence: "",
  received_at: null, thread_id: null, source_url: null, application_id: null,
  proposed_status: null, proposed_season: null, proposed_year: null,
};

const halcyon = [
  makeApplication({ application_id: "h1", company: "Halcyon Bio", role: "Software Engineering Intern" }),
  makeApplication({ application_id: "h2", company: "Halcyon Bio, Inc.", role: "Research Intern" }),
  makeApplication({ application_id: "h3", company: "halcyon bio", role: "Lab Operations Co-op" }),
];
const others = [
  makeApplication({ application_id: "q1", company: "Quarry Labs", role: "Software Engineering Intern" }),
  makeApplication({ application_id: "n1", company: null, role: "Unknown company row" }),
];
const rows = [...halcyon, ...others];

test("normalizes case, punctuation and legal suffixes", () => {
  expect(normalizeCompany("Halcyon Bio, Inc.")).toBe("halcyon bio");
  expect(normalizeCompany("  Fernhill-Systems LLC ")).toBe("fernhill systems");
  expect(normalizeCompany("Copper & Line")).toBe("copper and line");
});

test("matches the sender's domain to a company and ranks rows by shared title words", () => {
  const match = findCandidates({ ...review, sender: "Talent <talent@halcyon-bio.example>", subject: "Your Research Intern application" }, rows);
  expect(match.company).toBe("Halcyon Bio");
  expect(match.companyRows.map((row) => row.application_id)).toEqual(["h1", "h2", "h3"]);
  expect(match.ranked.map((row) => row.application_id)).toEqual(["h2"]);
});

test("keeps every row tied for the best title match, in list order", () => {
  const rows3 = halcyon.map((row) => ({ ...row, role: `${row.role} Summer 2027` }));
  const match = findCandidates({ ...review, sender: "talent@halcyon-bio.example", subject: "Your Intern application, Summer 2027" }, rows3);
  expect(match.ranked.map((row) => row.application_id)).toEqual(["h1", "h2"]);
});

test("matches a company named in the AI proposal, subject or evidence", () => {
  expect(findCandidates({ ...review, ai_proposal: { company: "HALCYON BIO", evidence: {} } }, rows).companyRows).toHaveLength(3);
  expect(findCandidates({ ...review, subject: "Thanks for applying to Quarry Labs!" }, rows).companyRows.map((row) => row.application_id)).toEqual(["q1"]);
  expect(findCandidates({ ...review, evidence: "an update from quarry labs" }, rows).company).toBe("Quarry Labs");
});

test("lists every row when no title words overlap", () => {
  const match = findCandidates({ ...review, sender: "jobs@halcyon-bio.example", subject: "Update" }, rows);
  expect(match.ranked.map((row) => row.application_id)).toEqual(["h1", "h2", "h3"]);
});

test("does not match a company only by a word inside another word", () => {
  const short = [makeApplication({ application_id: "x", company: "Arc" })];
  expect(findCandidates({ ...review, subject: "Search for your next role" }, short).companyRows).toEqual([]);
});

test("returns no candidates rather than guessing", () => {
  const match = findCandidates({ ...review, sender: "no-reply@jobs-portal.example", subject: "Application received" }, rows);
  expect(match).toEqual({ company: null, companyRows: [], ranked: [] });
});

test("excludes the already linked row and labels several companies together", () => {
  const match = findCandidates({ ...review, subject: "Halcyon Bio and Quarry Labs" }, rows, "h1");
  expect(match.company).toBe(null);
  expect(match.companyRows.map((row) => row.application_id)).toEqual(["h2", "h3", "q1"]);
});

test("searches rows by company or role words", () => {
  expect(searchRows(rows, "research").map((row) => row.application_id)).toEqual(["h2"]);
  expect(searchRows(rows, "quarry intern").map((row) => row.application_id)).toEqual(["q1"]);
  expect(searchRows(rows, "  ")).toEqual([]);
});
