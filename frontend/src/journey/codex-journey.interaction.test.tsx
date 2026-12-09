import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import App from "../App";
import {
  getAiQueueStatus, getGmailConnection, getJourney, getSettings, listAiChanges,
  listAllApplications, listAllReviews, listRecentChanges,
} from "../api/client";
import type { Journey } from "../api/types";
import { makeApplication } from "../test/fixtures";
import { exampleJourney } from "../test/journeyFixtures";
import { JourneyPage } from "./JourneyPage";
import { buildStandaloneSvg } from "./exportImage";
import { journeyCsv, sankeymaticText } from "./exportText";
import { layoutJourney } from "./layout";

vi.mock("../api/client", async (importOriginal) => ({
  ...await importOriginal<typeof import("../api/client")>(),
  getJourney: vi.fn(), getAiQueueStatus: vi.fn(), getGmailConnection: vi.fn(),
  getSettings: vi.fn(), listAiChanges: vi.fn(), listAllApplications: vi.fn(),
  listAllReviews: vi.fn(), listRecentChanges: vi.fn(), getLatestSync: vi.fn(),
}));

const applications = Array.from({ length: 7 }, (_, i) => makeApplication({
  application_id: `a${i + 1}`, company: `Synthetic company ${i + 1}`, role: `Synthetic role ${i + 1}`,
}));

beforeEach(() => {
  window.history.replaceState(null, "", "/#/journey");
  vi.mocked(getJourney).mockResolvedValue(exampleJourney());
  vi.mocked(listAllApplications).mockResolvedValue(applications);
  vi.mocked(listAllReviews).mockResolvedValue([]);
  vi.mocked(listRecentChanges).mockResolvedValue([]);
  vi.mocked(listAiChanges).mockResolvedValue({ items: [], next_cursor: null });
  vi.mocked(getGmailConnection).mockResolvedValue({ connected: false, email: null });
  vi.mocked(getAiQueueStatus).mockResolvedValue({
    waiting: 0, requests_today: 0, daily_limit: 50, provider_ready: true,
  });
  vi.mocked(getSettings).mockResolvedValue({
    available_providers: [], hugging_face_host: null, provider: null, key_hint: null,
    enabled: false, key_status: null, requests_today: 0, daily_limit: 50, usage_day: "2026-12-08",
  });
});

afterEach(() => {
  vi.resetAllMocks();
  vi.restoreAllMocks();
  window.history.replaceState(null, "", "/");
});

async function renderPage() {
  const view = render(<JourneyPage applications={applications} />);
  const chart = await screen.findByRole("group", { name: /Journey of/ });
  return { ...view, chart };
}

it.each(["Enter", " "])("every band and node is a focusable keyboard selection with %j", async (key) => {
  const { chart } = await renderPage();
  const stops = within(chart).getAllByRole("button");
  expect(stops).toHaveLength(exampleJourney().links.length + exampleJourney().nodes.length);
  // JSDOM has no native Tab default action. Check every sequential stop and move
  // focus explicitly after the Tab event; Enter/Space run the real SVG handlers.
  let previous: Element = screen.getByRole("button", { name: "Skip to table" });
  for (const stop of stops) {
    expect(stop).toHaveAttribute("tabindex", "0");
    expect(previous.compareDocumentPosition(stop) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    fireEvent.keyDown(previous, { key: "Tab" });
    act(() => stop.focus());
    expect(stop).toHaveFocus();
    fireEvent.keyDown(stop, { key });
    expect(stop).toHaveAttribute("aria-pressed", "true");
    expect(stops.filter((button) => button.getAttribute("aria-pressed") === "true")).toEqual([stop]);
    const panel = screen.getByRole("complementary");
    const name = stop.getAttribute("aria-label")!;
    const count = Number(/: (\d+) application/.exec(name)![1]);
    expect(panel).toHaveAccessibleName(`${name.slice(0, name.lastIndexOf(":"))} · ${count}`);
    expect(within(panel).getAllByRole("listitem")).toHaveLength(count);
    previous = stop;
  }
});

it("Skip to table precedes chart stops, opens the table, and moves focus without changing the route", async () => {
  const { chart } = await renderPage();
  const skip = screen.getByRole("button", { name: "Skip to table" });
  expect(skip.compareDocumentPosition(chart) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  const route = window.location.href;
  act(() => skip.focus());
  expect(skip).toHaveFocus();
  // Native button keyboard activation is supplied by browsers, not fireEvent.
  fireEvent.click(skip);
  const table = screen.getByRole("table", { name: /Every flow/ });
  expect(table.closest("details")).toHaveAttribute("open");
  expect(table).toHaveFocus();
  expect(window.location.href).toBe(route);
  fireEvent.click(within(table).getByRole("button", { name: "Select Interviewing → Offer" }));
  expect(screen.getByRole("complementary", { name: "Interviewing → Offer · 1" })).toHaveTextContent("Synthetic company 5");
});

it("all six filter values survive an unmount and reload from the URL", async () => {
  const first = await renderPage();
  fireEvent.change(screen.getByLabelText("Cycle"), { target: { value: "summer-2027" } });
  fireEvent.change(screen.getByLabelText("Role type"), { target: { value: "co_op" } });
  fireEvent.change(screen.getByLabelText("Applied from"), { target: { value: "2026-09-01" } });
  fireEvent.change(screen.getByLabelText("Applied to"), { target: { value: "2026-12-01" } });
  fireEvent.change(screen.getByLabelText("No response after"), { target: { value: "45" } });
  const expected = { cycle_season: "summer", cycle_year: 2027, role_type: "co_op",
    from: "2026-09-01", to: "2026-12-01", no_response_days: 45 };
  await waitFor(() => expect(getJourney).toHaveBeenLastCalledWith(expected));
  const savedUrl = window.location.href;
  expect(window.location.hash).toBe("#/journey?season=summer&year=2027&role=co_op&from=2026-09-01&to=2026-12-01&days=45");
  first.unmount();
  vi.mocked(getJourney).mockClear();
  await renderPage();
  expect(getJourney).toHaveBeenCalledExactlyOnceWith(expected);
  expect(window.location.href).toBe(savedUrl);
  for (const [label, value] of [["Cycle", "summer-2027"], ["Role type", "co_op"],
    ["Applied from", "2026-09-01"], ["Applied to", "2026-12-01"], ["No response after", "45"]]) {
    expect(screen.getByLabelText(label)).toHaveValue(value);
  }
});

it.each([
  "season=monsoon&year=0&role=director&from=2026-02-30&to=0000-01-01&days=0",
  "season=constructor&year=10000&role=__proto__&from=yesterday&to=2027-02-29&days=366",
  "season=SUMMER&year=20x7&role=contract&from=2026-13-01&to=tomorrow&days=1.5",
])("ignores invalid URL parameters on mount: %s", async (query) => {
  window.history.replaceState(null, "", `/#/journey?${query}`);
  await renderPage();
  expect(getJourney).toHaveBeenCalledExactlyOnceWith({ no_response_days: 30 });
  expect(window.location.hash).toBe("#/journey");
  expect(screen.getByLabelText("Cycle")).toHaveValue("");
  expect(screen.getByLabelText("Role type")).toHaveValue("");
  expect(screen.getByLabelText("Applied from")).toHaveValue("");
  expect(screen.getByLabelText("Applied to")).toHaveValue("");
  expect(screen.getByLabelText("No response after")).toHaveValue("30");
});

it("a keyboard-selected band hands exactly its ids to the real Applications grid, including after reload", async () => {
  const mounted = render(<App />);
  const chart = await screen.findByRole("group", { name: /Journey of/ });
  fireEvent.keyDown(within(chart).getByRole("button", { name: "Interviewing → Offer: 1 application" }), { key: " " });
  fireEvent.click(screen.getByRole("button", { name: "Show 1 in Applications" }));
  expect(window.location.hash).toBe("#/applications");
  expect(window.history.state.journeyFilter).toMatchObject({ ids: ["a5"], label: "Interviewing → Offer" });
  await screen.findByRole("cell", { name: "Synthetic company 5" });
  for (const application of applications.filter((row) => row.application_id !== "a5")) {
    expect(screen.queryByRole("cell", { name: application.company! })).not.toBeInTheDocument();
  }
  mounted.unmount();
  render(<App />);
  await screen.findByRole("cell", { name: "Synthetic company 5" });
  expect(screen.getByText(/from Journey/)).toHaveTextContent("Showing 1 from Journey: Interviewing → Offer");
  fireEvent.click(screen.getByRole("button", { name: "Clear Journey filter" }));
  expect(await screen.findByRole("cell", { name: "Synthetic company 1" })).toBeInTheDocument();
});

it("SankeyMATIC flow labels and counts equal the rendered bands; unknown buckets are only comments", async () => {
  const { chart } = await renderPage();
  const output = sankeymaticText(exampleJourney(), { filters: "Synthetic all cycles", generated: "2026-12-08" });
  const lines = output.split("\n").filter(Boolean);
  const flows = lines.filter((line) => !line.startsWith("//"));
  const expected = within(chart).getAllByRole("button", { name: /→/ }).map((band) => {
    const match = /^(.*?) → (.*): (\d+) applications?$/.exec(band.getAttribute("aria-label")!)!;
    return `${match[1]} [${match[3]}] ${match[2]}`;
  });
  expect(flows).toEqual(expected);
  for (const bucket of exampleJourney().excluded.filter((entry) => entry.count > 0)) {
    expect(lines).toContain(`// Not shown: ${bucket.count} ${bucket.label.toLowerCase()}`);
    expect(flows.some((line) => line.toLowerCase().includes(bucket.label.toLowerCase()))).toBe(false);
  }
});

/** Strict RFC 4180 reader: quoted/unquoted field grammar, then a comma or CRLF.
 * Deliberately independent of the writer and of the existing test parser.
 */
function readRfc4180(input: string): string[][] {
  const field = /"((?:[^"]|"")*)"|([^",\r\n]*)/y;
  const records: string[][] = [];
  let row: string[] = [];
  let offset = 0;
  while (offset < input.length) {
    field.lastIndex = offset;
    const match = field.exec(input);
    if (!match) throw new Error(`Invalid field at ${offset}`);
    row.push(match[1] === undefined ? match[2] : match[1].replaceAll('""', '"'));
    offset = field.lastIndex;
    if (input[offset] === ",") offset += 1;
    else if (input.slice(offset, offset + 2) === "\r\n") {
      records.push(row); row = []; offset += 2;
    } else throw new Error(`Invalid separator at ${offset}`);
  }
  if (row.length) throw new Error("Unterminated record");
  return records;
}

const tricky = ["Synthetic plain", "Synthetic, comma", 'Synthetic "quoted"', "Synthetic\nnewline",
  "Synthetic\r\nCRLF", "=1+1", "+123", "-123", "@SUM(A1)", "\tSynthetic tab",
  "\rSynthetic CR", '=HYPERLINK("https://synthetic.example","Synthetic, label")', ""];

it.each(tricky)("CSV independently round-trips tricky company/role values and guards formula starts: %j", (value) => {
  const id = "=synthetic-id";
  const journey: Journey = exampleJourney({
    total: 2, flow_total: 1,
    nodes: exampleJourney().nodes.filter((node) => ["applied", "offer"].includes(node.id)).map((node) => ({ ...node, value: 1 })),
    links: [{ source: "applied", target: "offer", value: 1, application_ids: [id] }],
    excluded: [{ key: "unknown_status", label: "Unknown status", count: 1, application_ids: ["synthetic-unknown"] }],
  });
  const csv = journeyCsv(journey, [
    makeApplication({ application_id: id, company: value, role: value, status: "offer" }),
    makeApplication({ application_id: "synthetic-unknown", company: null, role: null, status: null,
      season: null, year: null, role_type: null, application_date: null }),
    makeApplication({ application_id: "synthetic-outside", company: "Synthetic out of scope" }),
  ]);
  // Task 6.4 appends a "status changes" section after a blank line; this test covers the rows section.
  const all = readRfc4180(csv);
  const blank = all.findIndex((row) => row.length === 1 && row[0] === "");
  const parsed = blank === -1 ? all : all.slice(0, blank);
  expect(parsed[0]).toEqual(["application_id", "company", "role", "role_type", "cycle", "application_date",
    "current_status", "journey_path", "journey_end", "not_shown_reason"]);
  const guarded = ["=", "+", "-", "@", "\t", "\r"].includes(value[0]) ? `'${value}` : value;
  expect(parsed).toHaveLength(3);
  expect(parsed[1]).toEqual(["'=synthetic-id", guarded, guarded, "Internship", "Summer 2027", "2026-09-20",
    "Offer", "All applications → Offer", "Offer", ""]);
  expect(parsed[2]).toEqual(["synthetic-unknown", ...Array<string>(6).fill("Unknown"), "", "", "Unknown status"]);
});

it.each(['"unterminated\r\n', 'bare"quote\r\n', '"closed"trailing\r\n', "bare\nline\r\n"])(
  "the independent CSV oracle rejects malformed RFC 4180: %j", (malformed) => {
    expect(() => readRfc4180(malformed)).toThrow();
  },
);

it("SVG is standalone XML with a title and inline paints after the page stylesheet is removed", async () => {
  const style = document.createElement("style");
  style.textContent = `
    .journey-chart { background-color: rgb(241, 242, 243); }
    .journey-band { fill: rgb(23, 45, 67); fill-opacity: 0.7; }
    .journey-node rect { fill: rgb(34, 56, 78); }
    .journey-node text { fill: rgb(45, 67, 89); font-size: 14px; stroke: rgb(255, 255, 255); stroke-width: 3px; }
    .journey-label-name { font-weight: 600; }
    .journey-sankey { font-family: sans-serif; }
  `;
  document.head.append(style);
  let output: string;
  try {
    output = await buildStandaloneSvg({ layout: layoutJourney(exampleJourney()),
      title: "Synthetic Journey <export> & counts", description: "Synthetic status paths" });
  } finally { style.remove(); }
  const xml = new DOMParser().parseFromString(output, "image/svg+xml");
  expect(xml.querySelector("parsererror")).toBeNull();
  const svg = xml.documentElement;
  expect(svg.namespaceURI).toBe("http://www.w3.org/2000/svg");
  expect(svg.getAttribute("role")).toBe("img");
  const title = svg.querySelector(":scope > title")!;
  expect(title.textContent).toBe("Synthetic Journey <export> & counts");
  expect(svg.getAttribute("aria-labelledby")).toBe(title.id);
  expect(svg.querySelector(":scope > desc")?.textContent).toBe("Synthetic status paths");
  expect(svg.querySelectorAll("path")).toHaveLength(exampleJourney().links.length);
  expect(svg.querySelectorAll("[class], style, link, use, image, [tabindex], [data-tone]")).toHaveLength(0);
  expect(output).not.toMatch(/var\(|url\(/);
  for (const path of svg.querySelectorAll("path")) {
    expect(path.getAttribute("style")).toContain("fill: rgb(23, 45, 67)");
    expect(path.getAttribute("style")).toContain("fill-opacity: 0.7");
  }
  for (const rect of svg.querySelectorAll("g rect")) expect(rect.getAttribute("style")).toContain("fill: rgb(34, 56, 78)");
  expect(svg.querySelector("text")?.getAttribute("style")).toContain("font-size: 14px");
});
