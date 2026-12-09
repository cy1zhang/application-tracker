import { expect, test } from "vitest";

import { makeApplication } from "../test/fixtures";
import { exampleJourney } from "../test/journeyFixtures";
import { DEFAULT_JOURNEY_FILTERS } from "./filters";
import {
  CSV_COLUMNS, STATUS_CHANGE_COLUMNS, csvCell, describeFilters, exportHeading, journeyCsv, localIsoDate, sankeymaticText, statusChangeCount,
} from "./exportText";

const GENERATED = "2026-12-07";

test("SankeyMATIC text has one 'Source [N] Target' line per flow, with the labels the chart shows", () => {
  const lines = sankeymaticText(exampleJourney(), { filters: "All cycles", generated: GENERATED })
    .split("\n").filter((line) => !line.startsWith("//") && line !== "");
  expect(lines).toEqual([
    "All applications [1] Interviewing",
    "All applications [1] OA received",
    "All applications [1] Still waiting",
    "All applications [1] No response",
    "All applications [1] Rejected, no interview",
    "OA received [1] Interviewing",
    "Interviewing [1] Offer",
    "Interviewing [1] Rejected after interview",
  ]);
});

test("SankeyMATIC text is stable whatever order the response lists its links in", () => {
  const journey = exampleJourney();
  const reversed = { ...journey, links: [...journey.links].reverse(), nodes: [...journey.nodes].reverse() };
  const options = { filters: "All cycles", generated: GENERATED };
  expect(sankeymaticText(reversed, options)).toBe(sankeymaticText(journey, options));
});

test("unknown buckets are comments, never flows; the header records filters and dates", () => {
  // Local noon: the local calendar day is the same whatever the time zone.
  const asOf = new Date(2026, 11, 1, 12).toISOString();
  const text = sankeymaticText(exampleJourney({ as_of: asOf }), { filters: "Cycle: Summer 2027", generated: GENERATED });
  const comments = text.split("\n").filter((line) => line.startsWith("//"));
  expect(comments).toContain("// Filters: Cycle: Summer 2027");
  expect(comments).toContain("// Generated: 2026-12-07 (data as of 2026-12-01)");
  expect(comments).toContain("// Not shown: 1 unknown cycle");
  expect(comments).toContain("// Not shown: 1 unknown status");
  expect(comments.some((line) => line.includes("unknown role type"))).toBe(false);
  expect(text).not.toMatch(/^(?!\/\/).*Unknown/im);
  expect(text.endsWith("\n")).toBe(true);
});

test("'data as of' is the local day of the snapshot, like the file names", () => {
  // 23:30 local on the 1st is already the 2nd in UTC for any zone west of it, and 00:30 local the 1st is still the 30th in UTC east of it.
  for (const as_of of [new Date(2026, 11, 1, 23, 30), new Date(2026, 11, 1, 0, 30)]) {
    const text = sankeymaticText(exampleJourney({ as_of: as_of.toISOString() }), { filters: "All cycles", generated: GENERATED });
    expect(text).toContain("(data as of 2026-12-01)");
  }
});

test("describeFilters lists every filter, saying 'any' for unset ones", () => {
  expect(describeFilters(DEFAULT_JOURNEY_FILTERS, "All cycles")).toBe(
    "Cycle: All cycles; Role type: all; Applied from: any; Applied to: any; No response after: 30 days",
  );
  expect(describeFilters({ ...DEFAULT_JOURNEY_FILTERS, roleType: "co_op", from: "2026-09-01", to: "2026-10-31", noResponseDays: 45 }, "Summer 2027")).toBe(
    "Cycle: Summer 2027; Role type: Co-op; Applied from: 2026-09-01; Applied to: 2026-10-31; No response after: 45 days",
  );
});

test("localIsoDate uses the local calendar day", () => {
  expect(localIsoDate(new Date(2026, 11, 7, 23, 59))).toBe("2026-12-07");
  expect(localIsoDate(new Date(2026, 0, 2, 0, 1))).toBe("2026-01-02");
});

test("csvCell quotes per RFC 4180 and neutralises formula starts", () => {
  expect(csvCell("plain")).toBe("plain");
  expect(csvCell("a,b")).toBe('"a,b"');
  expect(csvCell('say "hi"')).toBe('"say ""hi"""');
  expect(csvCell("two\nlines")).toBe('"two\nlines"');
  expect(csvCell("cr\rhere")).toBe('"cr\rhere"');
  for (const start of ["=1+1", "+1", "-1", "@SUM(A1)", "\tx", "\rx"]) {
    expect(csvCell(start).replace(/^"/, "").startsWith("'")).toBe(true);
  }
  expect(csvCell("=HYPERLINK(\"x\",\"y\")")).toBe('"\'=HYPERLINK(""x"",""y"")"');
  expect(csvCell("a=b")).toBe("a=b");
  expect(csvCell("")).toBe("");
});

/** A minimal RFC 4180 reader, to check the writer round-trips. */
function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < text.length; i += 1) {
    const char = text[i];
    if (quoted) {
      if (char === '"' && text[i + 1] === '"') { cell += '"'; i += 1; }
      else if (char === '"') quoted = false;
      else cell += char;
    } else if (char === '"') quoted = true;
    else if (char === ",") { row.push(cell); cell = ""; }
    else if (char === "\r" && text[i + 1] === "\n") { row.push(cell); rows.push(row); row = []; cell = ""; i += 1; }
    else cell += char;
  }
  return rows;
}

/** The CSV's sections: tables separated by one blank line. */
function sections(text: string): string[][][] {
  const result: string[][][] = [[]];
  for (const row of parseCsv(text)) {
    if (row.length === 1 && row[0] === "") result.push([]);
    else result.at(-1)!.push(row);
  }
  return result;
}

const applications = [
  makeApplication({ application_id: "a1", company: "Acme, Inc.", role: 'The "Big" Role', status: "applied", application_date: "2026-09-20" }),
  makeApplication({ application_id: "a2", company: "=cmd|' /C calc'!A0", role: "Dev", status: "applied", application_date: "2026-11-25" }),
  makeApplication({ application_id: "a3", company: "Rejecto", role: null, role_type: "co_op", status: "rejected", application_date: null }),
  makeApplication({ application_id: "a4", company: "Multi\nLine", role: "SWE", status: "rejected" }),
  makeApplication({ application_id: "a5", company: "Offerco", role: "SWE", status: "offer" }),
  makeApplication({ application_id: "a6", company: "Nostatus", role: "SWE", status: null, season: null, year: null }),
  makeApplication({ application_id: "a7", company: "Nocycle", role: "SWE", season: null, year: null }),
  makeApplication({ application_id: "zz", company: "Outside scope" }),
];

test("CSV has a header, one row per application in scope, journey paths, and the reason for those not shown", () => {
  const text = journeyCsv(exampleJourney(), applications);
  expect(text.endsWith("\r\n")).toBe(true);
  const [rows] = sections(text);
  expect(rows[0]).toEqual([...CSV_COLUMNS]);
  expect(rows).toHaveLength(1 + 7);
  const byId = Object.fromEntries(rows.slice(1).map((row) => [row[0], Object.fromEntries(CSV_COLUMNS.map((name, index) => [name, row[index]]))]));
  expect(Object.keys(byId).sort()).toEqual(["a1", "a2", "a3", "a4", "a5", "a6", "a7"]);
  expect(byId.a1).toMatchObject({
    company: "Acme, Inc.", role: 'The "Big" Role', role_type: "Internship", cycle: "Summer 2027",
    application_date: "2026-09-20", current_status: "Applied",
    journey_path: "All applications → No response", journey_end: "No response", not_shown_reason: "",
  });
  expect(byId.a4).toMatchObject({
    company: "Multi\nLine", current_status: "Rejected",
    journey_path: "All applications → OA received → Interviewing → Rejected after interview", journey_end: "Rejected after interview",
  });
  expect(byId.a5.journey_path).toBe("All applications → Interviewing → Offer");
  expect(byId.a3).toMatchObject({ role: "Unknown", role_type: "Co-op", application_date: "Unknown", journey_path: "All applications → Rejected, no interview" });
});

test("CSV never infers: unknowns say Unknown, unplaced rows have no path and say why", () => {
  const rows = sections(journeyCsv(exampleJourney(), applications))[0].slice(1);
  const row = (id: string) => Object.fromEntries(CSV_COLUMNS.map((name, index) => [name, rows.find((r) => r[0] === id)![index]]));
  expect(row("a6")).toMatchObject({ current_status: "Unknown", cycle: "Unknown", journey_path: "", journey_end: "", not_shown_reason: "Unknown status" });
  expect(row("a7")).toMatchObject({ cycle: "Unknown", journey_path: "", not_shown_reason: "Unknown cycle" });
});

test("CSV guards formula injection in text fields and keeps ids it has no row for", () => {
  const text = journeyCsv(exampleJourney(), applications.filter((application) => application.application_id !== "a1"));
  expect(text).toContain(",'=cmd|' /C calc'!A0,");
  expect(text).not.toMatch(/(^|,)=cmd/m);
  const rows = sections(text)[0].slice(1);
  const missing = rows.find((row) => row[0] === "a1")!;
  expect(missing.slice(1, 7)).toEqual(Array(6).fill("Unknown"));
  expect(missing[7]).toBe("All applications → No response");
  expect(rows.some((row) => row[0] === "zz")).toBe(false);
});

test("a second section after a blank line lists every status change, oldest first per application, with its own header", () => {
  const text = journeyCsv(exampleJourney(), applications);
  expect(text).toContain("\r\n\r\napplication_id,company,changed_at,from_status,to_status,origin\r\n");
  const [, changes] = sections(text);
  expect(changes[0]).toEqual([...STATUS_CHANGE_COLUMNS]);
  expect(changes.slice(1)).toEqual([
    ["a1", "Acme, Inc.", "2026-09-20T10:00:00Z", "Unknown", "Applied", "user"],
    ["a4", "Multi\nLine", "2026-09-02T09:30:00Z", "Unknown", "Applied", "user"],
    ["a4", "Multi\nLine", "2026-09-20T14:05:00Z", "Applied", "OA received", "rules"],
    ["a4", "Multi\nLine", "2026-10-03T08:00:00Z", "OA received", "Interviewing", "ai"],
    ["a4", "Multi\nLine", "2026-11-01T16:45:00Z", "Interviewing", "Rejected", "user"],
    ["a6", "Nostatus", "2026-09-05T12:00:00Z", "Unknown", "Applied", "user"],
    ["a6", "Nostatus", "2026-09-06T12:00:00Z", "Applied", "Unknown", "user"],
  ]);
});

test("status changes guard formula injection, keep ids without a row, and need no applications", () => {
  const text = journeyCsv(exampleJourney(), applications.filter((application) => application.application_id === "a2"));
  const [, changes] = sections(text);
  expect(changes[1]).toEqual(["a1", "Unknown", "2026-09-20T10:00:00Z", "Unknown", "Applied", "user"]);
  const injected = journeyCsv(exampleJourney(), [makeApplication({ application_id: "a1", company: "@SUM(A1)" })]);
  expect(injected).toContain("\r\na1,'@SUM(A1),2026-09-20T10:00:00Z,");
});

test("with no status changes the section is just its header", () => {
  const text = journeyCsv(exampleJourney({ status_history: [] }), applications);
  const [, changes] = sections(text);
  expect(changes).toEqual([[...STATUS_CHANGE_COLUMNS]]);
  expect(text.endsWith("origin\r\n")).toBe(true);
});

test("the status-change count is the CSV's second section: every change of every application in scope, drawn or not", () => {
  const journey = exampleJourney();
  // a1 (1), a4 (4) are in the chart; a6 (2) is not shown (unknown status). The server's own count is for the chart only.
  expect(statusChangeCount(journey)).toBe(7);
  expect(statusChangeCount(journey)).not.toBe(journey.status_event_count);
  const rows = sections(journeyCsv(journey, applications));
  expect(rows[1].length - 1).toBe(statusChangeCount(journey));
});

test("the export heading names the chart, its filters and both dates, so a picture alone says what it shows", () => {
  const heading = exportHeading(exampleJourney({ as_of: new Date(2026, 11, 1, 12).toISOString() }), {
    ...DEFAULT_JOURNEY_FILTERS, roleType: "internship", noResponseDays: 45,
  }, "Summer 2027", new Date(2026, 11, 8, 9));
  expect(heading.title).toBe("Where 5 applications went");
  expect(heading.subtitle).toBe("Summer 2027 · Internship · No response after 45 days · Data as of 2026-12-01 · Exported 2026-12-08");
});
