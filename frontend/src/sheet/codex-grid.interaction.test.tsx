import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { listAiChanges, updateApplication } from "../api/client";
import type { Application } from "../api/types";
import { makeApplication } from "../test/fixtures";
import { Sheet } from "./Sheet";
import { SheetGrid } from "./SheetGrid";
import { LAST_VISIT_STORAGE_KEY, resetVisitSession } from "./visits";

vi.mock("../api/client", async (original) => ({
  ...await original<typeof import("../api/client")>(),
  listAiChanges: vi.fn(), updateApplication: vi.fn(),
}));

const baseline = makeApplication({ application_id: "baseline", company: "Fixture Company A", role: "Fixture Engineer" });
const active = makeApplication({ application_id: "active", company: "Fixture Company B", role: "Fixture Analyst", status: "interviewing" });
const lastVisit = "2026-12-01T12:00:00Z";

beforeEach(() => {
  vi.resetAllMocks();
  localStorage.clear();
  resetVisitSession();
  vi.mocked(listAiChanges).mockResolvedValue({ items: [], next_cursor: null });
});
afterEach(() => { cleanup(); localStorage.clear(); });

function gridProps(applications = [baseline, active]) {
  return { applications, pinActive: true, sortKey: "updated_at" as const, direction: "desc" as const,
    onSort: vi.fn(), onSelect: vi.fn(), onReload: vi.fn() };
}
function edit(field: string, company: string) {
  return screen.getByRole("button", { name: new RegExp(`^Edit ${field}: .*${company}`) });
}
function focus(element: HTMLElement) { act(() => element.focus()); }
function key(key: string, shiftKey = false) {
  return fireEvent.keyDown(document.activeElement!, { key, shiftKey });
}
function stops() {
  return Array.from(screen.getByRole("table").querySelectorAll<HTMLElement>("button, input, select, [tabindex]"))
    .filter((element) => element.tabIndex >= 0 && !(element as HTMLButtonElement).disabled);
}

it("the company cell must expose exactly ONE Tab stop, including after arrow navigation", () => {
  render(<SheetGrid {...gridProps()} />);
  // Counting cells would hide the extra details button in the same company cell.
  expect(stops()).toEqual([edit("Company", active.company!)]);
  focus(edit("Role", active.company!));
  key("ArrowLeft");
  expect(stops()).toEqual([edit("Company", active.company!)]);
});

it("arrows use pinned visual order, reach the header from row one and leave one stop on a role/header cell", () => {
  const props = gridProps();
  render(<SheetGrid {...props} />);
  focus(edit("Role", active.company!));
  expect(stops()).toEqual([document.activeElement]);
  key("ArrowUp");
  expect(screen.getByRole("button", { name: "Role" })).toHaveFocus();
  expect(stops()).toEqual([document.activeElement]);
  key("ArrowUp");
  expect(screen.getByRole("button", { name: "Role" })).toHaveFocus();
  key("ArrowRight");
  expect(screen.getByRole("button", { name: "Cycle" })).toHaveFocus();
  key("ArrowDown");
  expect(edit("Cycle", active.company!)).toHaveFocus();
  key("ArrowDown");
  expect(edit("Cycle", baseline.company!)).toHaveFocus();
  key("ArrowDown");
  expect(edit("Cycle", baseline.company!)).toHaveFocus();
  key("ArrowLeft");
  expect(edit("Role", baseline.company!)).toHaveFocus();
  expect(stops()).toEqual([document.activeElement]);
  expect(props.onSort).not.toHaveBeenCalled();
});

it("Enter edits, arrows stay in the editor, and Escape restores both the value and focus without saving", () => {
  render(<SheetGrid {...gridProps()} />);
  focus(edit("Role", baseline.company!));
  key("Enter");
  const editor = screen.getByRole("textbox", { name: "Role" });
  expect(editor).toHaveFocus();
  fireEvent.change(editor, { target: { value: "Unsaved fixture draft" } });
  key("ArrowDown");
  expect(editor).toHaveFocus();
  key("Escape");
  expect(edit("Role", baseline.company!)).toHaveTextContent(baseline.role!);
  expect(edit("Role", baseline.company!)).toHaveFocus();
  expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
  focus(edit("Role", baseline.company!));
  key("Enter");
  expect(screen.getByRole("textbox", { name: "Role" })).toHaveValue(baseline.role);
  key("Escape");
  expect(updateApplication).not.toHaveBeenCalled();
});

it("Tab is unhandled in navigation mode; while editing it saves once and moves forward/back through cells", async () => {
  vi.mocked(updateApplication).mockResolvedValue({ ...baseline, role: "Saved fixture draft", version: 2 });
  render(<SheetGrid {...gridProps()} />);
  focus(edit("Role", baseline.company!));
  // jsdom does not implement browser Tab traversal. A true result means the grid left it to the browser.
  expect(key("Tab")).toBe(true);
  expect(edit("Role", baseline.company!)).toHaveFocus();
  key("Enter");
  fireEvent.change(screen.getByRole("textbox", { name: "Role" }), { target: { value: "Saved fixture draft" } });
  expect(key("Tab")).toBe(false);
  expect(edit("Cycle", baseline.company!)).toHaveFocus();
  await waitFor(() => expect(screen.queryByRole("textbox")).not.toBeInTheDocument());
  expect(vi.mocked(updateApplication).mock.calls).toEqual([["baseline", { expected_version: 1, role: "Saved fixture draft" }]]);
  key("Enter");
  expect(screen.getByRole("combobox", { name: "Season" })).toHaveFocus();
  key("Tab");
  expect(screen.getByRole("spinbutton", { name: "Year" })).toHaveFocus();
  key("Tab", true);
  expect(screen.getByRole("combobox", { name: "Season" })).toHaveFocus();
  key("Tab", true);
  expect(edit("Role", baseline.company!)).toHaveFocus();
  await waitFor(() => expect(screen.queryByRole("combobox", { name: "Season" })).not.toBeInTheDocument());
  expect(updateApplication).toHaveBeenCalledTimes(1);
});

it("Enter-save followed by a reload in the same group restores focus to the saved cell", async () => {
  const props = gridProps();
  const view = render(<SheetGrid {...props} />);
  const saved = { ...baseline, role: "Saved fixture draft", version: 2 };
  vi.mocked(updateApplication).mockResolvedValue(saved);
  props.onReload.mockImplementation(() => view.rerender(<SheetGrid {...props} applications={[saved, active]} />));
  focus(edit("Role", baseline.company!));
  key("Enter");
  fireEvent.change(screen.getByRole("textbox", { name: "Role" }), { target: { value: saved.role } });
  key("Enter");
  await waitFor(() => expect(edit("Role", baseline.company!)).toHaveTextContent(saved.role!));
  expect(edit("Role", baseline.company!)).toHaveFocus();
  expect(document.body).not.toHaveFocus();
});

it("saving the last active status must retain grid focus when the pinned groups collapse", async () => {
  const props = gridProps();
  const view = render(<SheetGrid {...props} />);
  const saved = { ...active, status: "rejected" as const, version: 2 };
  vi.mocked(updateApplication).mockResolvedValue(saved);
  props.onReload.mockImplementation(() => view.rerender(<SheetGrid {...props} applications={[baseline, saved]} />));
  focus(edit("Status", active.company!));
  key("Enter");
  fireEvent.change(screen.getByRole("combobox", { name: "Status" }), { target: { value: "rejected" } });
  key("Enter");
  await waitFor(() => expect(screen.queryByText("Active pipeline")).not.toBeInTheDocument());
  expect(vi.mocked(updateApplication).mock.calls).toEqual([["active", { expected_version: 1, status: "rejected" }]]);
  expect(screen.getByRole("table")).toContainElement(document.activeElement as HTMLElement);
});

it("a reload that keeps the two pinned groups preserves an unrelated unsaved edit", () => {
  const props = gridProps();
  const view = render(<SheetGrid {...props} />);
  focus(edit("Role", baseline.company!));
  key("Enter");
  fireEvent.change(screen.getByRole("textbox", { name: "Role" }), { target: { value: "Keep this draft" } });
  view.rerender(<SheetGrid {...props} applications={[baseline, { ...active, version: 2, status: "offer" }]} />);
  expect(screen.getByRole("textbox", { name: "Role" })).toHaveValue("Keep this draft");
  expect(screen.getByRole("textbox", { name: "Role" })).toHaveFocus();
  expect(updateApplication).not.toHaveBeenCalled();
});

it("an unrelated unsaved draft must survive a reload that removes the last pinned active row", async () => {
  const props = { applications: [baseline, active], reviews: [], mode: "off" as const, onReload: vi.fn() };
  const view = render(<Sheet {...props} />);
  await waitFor(() => expect(listAiChanges).toHaveBeenCalledOnce());
  focus(edit("Role", baseline.company!));
  key("Enter");
  fireEvent.change(screen.getByRole("textbox", { name: "Role" }), { target: { value: "Keep this draft" } });
  view.rerender(<Sheet {...props} applications={[baseline, { ...active, version: 2, status: "rejected" }]} />);
  expect(screen.queryByText("Active pipeline")).not.toBeInTheDocument();
  expect(updateApplication).not.toHaveBeenCalled();
  expect(screen.getByRole("textbox", { name: "Role" })).toHaveValue("Keep this draft");
});

// Fixed seeds make failures replayable without introducing a property-testing dependency.
function random(seed: number) {
  let state = seed;
  return (n: number) => { state ^= state << 13; state ^= state >>> 17; state ^= state << 5; return (state >>> 0) % n; };
}
const statuses = ["applied", "oa_received", "interviewing", "offer", "offer_accepted", "offer_declined", "rejected", "withdrawn", "unknown"] as const;
const labels = ["Applied", "OA received", "Interviewing", "Offer", "Accepted offer", "Declined offer", "Rejected", "Withdrawn", "Unknown"];
const activeStatuses = ["oa_received", "interviewing", "offer"];

it.each([17, 41, 97, 257, 4099, 65537])("filter property: DOM rows and totals equal an independent reference after random toggles (seed %i)", async (seed) => {
  const pick = random(seed);
  localStorage.setItem(LAST_VISIT_STORAGE_KEY, lastVisit);
  const rows: Application[] = Array.from({ length: 21 }, (_, index) => makeApplication({
    application_id: `fixture-${index}`, company: index % 5 === 0 ? null : `Fixture Company ${pick(4)}`,
    role: index % 4 === 0 ? null : `Fixture Role ${pick(3)}`,
    status: statuses[index % statuses.length] === "unknown" ? null : statuses[index % statuses.length] as Application["status"],
    season: pick(2) ? "summer" : null, year: pick(2) ? 2027 : null,
    updated_at: ["2026-11-30T12:00:00Z", lastVisit, "2026-12-02T12:00:00Z"][pick(3)],
  }));
  // Always include a fully unknown row and a fully known row; neither may borrow the other's values.
  rows.push(makeApplication({ application_id: "unknown", company: "Fixture Unknown", role: null, status: null, season: null, year: null, updated_at: lastVisit }));
  rows.push(makeApplication({ application_id: "known", company: "Fixture Known", status: "offer", season: "summer", year: 2027, updated_at: "2026-12-02T12:00:00Z" }));
  render(<Sheet applications={rows} reviews={[]} onReload={vi.fn()} mode="off" />);
  await waitFor(() => expect(listAiChanges).toHaveBeenCalledOnce());
  let selected: string[] = [];
  let fresh = false;
  let missing = false;
  let search = "";
  let season = "all";
  let year = "all";
  const quick = () => within(screen.getByRole("group", { name: "Quick filters" }));
  const totals = () => within(screen.getByRole("group", { name: "Status" }));
  function reference(row: Application, withStatus: boolean) {
    return (!withStatus || selected.length === 0 || selected.includes(row.status === null ? "unknown" : row.status))
      && (!fresh || new Date(row.updated_at).getTime() > new Date(lastVisit).getTime())
      && (!missing || row.season === null || row.year === null)
      && (season === "all" || (season === "unknown" ? row.season === null : row.season === season))
      && (year === "all" || (year === "unknown" ? row.year === null : row.year === Number(year)))
      && (!search.trim() || [row.company, row.role].some((value) => value?.toLowerCase().includes(search.trim().toLowerCase())));
  }
  function verify(step: number) {
    const actual = Array.from(document.querySelectorAll<HTMLElement>("tr[data-application-id]")).map((row) => row.dataset.applicationId).sort();
    expect(actual, `seed=${seed}, step=${step}`).toEqual(rows.filter((row) => reference(row, true)).map((row) => row.application_id).sort());
    const eligible = rows.filter((row) => reference(row, false));
    statuses.forEach((status, index) => {
      const count = eligible.filter((row) => status === "unknown" ? row.status === null : row.status === status).length;
      expect(totals().getByRole("button", { name: `${labels[index]} ${count}` })).toHaveAttribute("aria-pressed", String(selected.includes(status)));
    });
  }
  verify(-1);
  // First seven operations guarantee every control participates; later operations explore combinations.
  for (let step = 0; step < 28; step++) {
    const operation = step < 7 ? step : pick(7);
    if (operation === 0) {
      const index = pick(statuses.length);
      fireEvent.click(totals().getAllByRole("button")[index]);
      const value = statuses[index];
      selected = selected.includes(value) ? selected.filter((item) => item !== value) : [...selected, value];
    } else if (operation === 1) {
      fireEvent.click(quick().getByRole("button", { name: /^Active / }));
      selected = selected.length === 3 && activeStatuses.every((value) => selected.includes(value)) ? [] : [...activeStatuses];
    } else if (operation === 2) {
      fireEvent.click(quick().getByRole("button", { name: /^New since last visit / })); fresh = !fresh;
    } else if (operation === 3) {
      fireEvent.click(quick().getByRole("button", { name: /^Missing cycle / })); missing = !missing;
    } else if (operation === 4) {
      search = ["", "  FIXTURE COMPANY 1 ", "role 2", "absent", "unknown"][pick(5)];
      fireEvent.change(screen.getByLabelText("Search"), { target: { value: search } });
    } else if (operation === 5) {
      season = ["all", "summer", "unknown"][pick(3)];
      fireEvent.change(screen.getByLabelText("Season"), { target: { value: season } });
    } else {
      year = ["all", "2027", "unknown"][pick(3)];
      fireEvent.change(screen.getByLabelText("Year"), { target: { value: year } });
    }
    verify(step);
  }
}, 20000);
