import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { listAiChanges } from "../api/client";
import { StatusChip } from "../applications/StatusChip";
import { makeApplication } from "../test/fixtures";
import { Sheet } from "./Sheet";
import { LAST_VISIT_STORAGE_KEY, resetVisitSession } from "./visits";

vi.mock("../api/client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../api/client")>();
  return { ...actual, listAiChanges: vi.fn(), updateApplication: vi.fn() };
});

// Synthetic companies from the redesign brief. Default order is Last update, newest first.
const tessellate = makeApplication({ application_id: "tess", company: "Tessellate AI", status: "interviewing", updated_at: "2026-12-06T09:12:00Z" });
const halcyon = makeApplication({ application_id: "halc", company: "Halcyon Bio", status: "oa_received", updated_at: "2026-12-05T10:00:00Z" });
const vantage = makeApplication({ application_id: "vant", company: "Vantage Orbital", status: "offer", updated_at: "2026-11-30T08:00:00Z" });
const larkspur = makeApplication({ application_id: "lark", company: "Larkspur Capital", status: "rejected", updated_at: "2026-12-06T06:40:00Z" });
const brightwater = makeApplication({ application_id: "brig", company: "Brightwater Health", status: "applied", updated_at: "2026-11-30T12:00:00Z" });
const fernhill = makeApplication({ application_id: "fern", company: "Fernhill Systems", status: "applied", season: null, year: null, updated_at: "2026-11-29T12:00:00Z" });
const stonebridge = makeApplication({ application_id: "ston", company: "Stonebridge Analytics", status: "applied", year: null, updated_at: "2026-11-20T12:00:00Z" });
const saltmarsh = makeApplication({ application_id: "salt", company: "Saltmarsh Energy", status: null, season: null, year: null, role_type: "unknown", application_date: null, updated_at: "2026-11-15T12:00:00Z" });
const all = [saltmarsh, brightwater, vantage, larkspur, fernhill, tessellate, stonebridge, halcyon];

function renderSheet(applications = all) {
  return render(<Sheet applications={applications} reviews={[]} onReload={vi.fn()} mode="live" />);
}

function dataRows() {
  return within(screen.getByRole("table")).getAllByRole("row").filter((row) => row.querySelector("td") !== null);
}

function companies() {
  return dataRows().map((row) => within(row).getAllByRole("cell")[0].textContent);
}

function totals() {
  return within(screen.getByRole("group", { name: "Status" }));
}

function quickFilters() {
  return within(screen.getByRole("group", { name: "Quick filters" }));
}

beforeEach(() => {
  localStorage.clear();
  resetVisitSession();
  vi.mocked(listAiChanges).mockResolvedValue({ items: [], next_cursor: null });
});

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

test.each([
  ["applied", "Applied"],
  ["oa_received", "OA received"],
  ["interviewing", "Interviewing"],
  ["offer", "Offer"],
  ["rejected", "Rejected"],
  ["withdrawn", "Withdrawn"],
] as const)("status chip for %s shows its label in its own style", (status, label) => {
  render(<StatusChip status={status} />);
  expect(screen.getByText(label)).toHaveClass("status-chip", `status-chip--${status}`);
});

test("an unknown status renders the dashed needs-input chip, never a guessed status", () => {
  render(<StatusChip status={null} />);
  expect(screen.getByText("Unknown")).toHaveClass("status-chip", "status-chip--unknown");
});

test("grid status cells render chips; unknown status and unknown cycle cells are marked as needing input", () => {
  renderSheet();
  const row = (company: string) => dataRows().find((item) => within(item).getAllByRole("cell")[0].textContent === company)!;
  const cells = (company: string) => row(company).querySelectorAll("td");

  expect(within(cells("Tessellate AI")[3]).getByText("Interviewing")).toHaveClass("status-chip--interviewing");
  expect(within(cells("Saltmarsh Energy")[3]).getByText("Unknown")).toHaveClass("status-chip--unknown");
  expect(cells("Saltmarsh Energy")[3]).toHaveAttribute("data-status", "unknown");
  expect(cells("Saltmarsh Energy")[3]).toHaveAttribute("data-needs-input");
  expect(cells("Saltmarsh Energy")[2]).toHaveAttribute("data-needs-input");
  expect(cells("Fernhill Systems")[2]).toHaveAttribute("data-needs-input");
  // A partly known cycle shows what is known and is not flagged.
  expect(cells("Stonebridge Analytics")[2]).not.toHaveAttribute("data-needs-input");
  expect(cells("Tessellate AI")[3]).not.toHaveAttribute("data-needs-input");
  // Unknown role type and applied date read as missing values.
  expect(cells("Saltmarsh Energy")[5]).toHaveAttribute("data-unknown");
  expect(cells("Saltmarsh Energy")[6]).toHaveAttribute("data-unknown");
  expect(cells("Tessellate AI")[5]).not.toHaveAttribute("data-unknown");
});

test("the totals bar has one count per status, in status order, with Unknown last", () => {
  renderSheet();
  expect(totals().getAllByRole("button").map((button) => button.textContent)).toEqual([
    "Applied 3", "OA received 1", "Interviewing 1", "Offer 1", "Accepted offer 0", "Declined offer 0", "Rejected 1", "Withdrawn 0", "Unknown 1",
  ]);
  expect(totals().getAllByRole("button").every((button) => button.getAttribute("aria-pressed") === "false")).toBe(true);
  // The old status dropdown is replaced by the totals bar.
  expect(screen.queryByRole("combobox", { name: "Status" })).not.toBeInTheDocument();
});

test("status counts multi-select, and the status chip in the filter bar clears them all", () => {
  renderSheet();
  fireEvent.click(totals().getByRole("button", { name: "Applied 3" }));
  expect(totals().getByRole("button", { name: "Applied 3" })).toHaveAttribute("aria-pressed", "true");
  expect(companies()).toEqual(["Brightwater Health", "Fernhill Systems", "Stonebridge Analytics"]);

  fireEvent.click(totals().getByRole("button", { name: "Unknown 1" }));
  expect(companies()).toEqual(["Brightwater Health", "Fernhill Systems", "Stonebridge Analytics", "Saltmarsh Energy"]);
  expect(screen.getByText("4 of 8 applications")).toBeInTheDocument();

  // Pressing a selected count again removes just that status.
  fireEvent.click(totals().getByRole("button", { name: "Applied 3" }));
  expect(companies()).toEqual(["Saltmarsh Energy"]);
  fireEvent.click(totals().getByRole("button", { name: "Applied 3" }));

  fireEvent.click(quickFilters().getByRole("button", { name: "Status is Applied or Unknown, clear filter" }));
  expect(companies()).toHaveLength(8);
  expect(totals().getAllByRole("button").some((button) => button.getAttribute("aria-pressed") === "true")).toBe(false);
  expect(quickFilters().queryByRole("button", { name: /clear filter/ })).not.toBeInTheDocument();
});

test("status counts follow the other filters", () => {
  renderSheet();
  fireEvent.change(screen.getByLabelText("Search"), { target: { value: "halcyon" } });
  expect(totals().getByRole("button", { name: "OA received 1" })).toBeInTheDocument();
  expect(totals().getByRole("button", { name: "Applied 0" })).toBeInTheDocument();

  fireEvent.change(screen.getByLabelText("Search"), { target: { value: "" } });
  fireEvent.change(screen.getByLabelText("Year"), { target: { value: "unknown" } });
  expect(totals().getByRole("button", { name: "Applied 2" })).toBeInTheDocument();
  expect(totals().getByRole("button", { name: "Unknown 1" })).toBeInTheDocument();
  expect(quickFilters().getByRole("button", { name: "Missing cycle 3" })).toBeInTheDocument();
});

test("Active selects OA received, Interviewing and Offer in the totals bar; pressing it again clears them", () => {
  renderSheet();
  const active = quickFilters().getByRole("button", { name: "Active 3" });
  expect(active).toHaveAttribute("aria-pressed", "false");

  fireEvent.click(active);
  expect(active).toHaveAttribute("aria-pressed", "true");
  expect(companies()).toEqual(["Tessellate AI", "Halcyon Bio", "Vantage Orbital"]);
  expect(totals().getAllByRole("button", { pressed: true }).map((button) => button.textContent)).toEqual(["OA received 1", "Interviewing 1", "Offer 1"]);

  // Changing the selection by hand means it is no longer exactly the Active set.
  fireEvent.click(totals().getByRole("button", { name: "Offer 1" }));
  expect(active).toHaveAttribute("aria-pressed", "false");
  fireEvent.click(active);
  expect(companies()).toHaveLength(3);
  fireEvent.click(active);
  expect(companies()).toHaveLength(8);
});

test("Missing cycle keeps rows without a season or a year", () => {
  renderSheet();
  fireEvent.click(quickFilters().getByRole("button", { name: "Missing cycle 3" }));
  expect(quickFilters().getByRole("button", { name: "Missing cycle 3" })).toHaveAttribute("aria-pressed", "true");
  expect(companies()).toEqual(["Fernhill Systems", "Stonebridge Analytics", "Saltmarsh Energy"]);
  fireEvent.click(quickFilters().getByRole("button", { name: "Missing cycle 3" }));
  expect(companies()).toHaveLength(8);
});

test("New since last visit uses the timestamp stored by the previous visit and stores this visit's start", () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-06T12:00:00Z"));
  try {
    localStorage.setItem(LAST_VISIT_STORAGE_KEY, "2026-12-01T00:00:00.000Z");
    const view = renderSheet();
    expect(localStorage.getItem(LAST_VISIT_STORAGE_KEY)).toBe("2026-12-06T12:00:00.000Z");
    expect(screen.getAllByRole("img", { name: "New since last visit" })).toHaveLength(3);

    fireEvent.click(quickFilters().getByRole("button", { name: "New since last visit 3" }));
    expect(companies()).toEqual(["Tessellate AI", "Halcyon Bio", "Larkspur Capital"]);

    // The previous visit stays fixed for the rest of this page load, even if the sheet mounts again.
    view.unmount();
    renderSheet();
    expect(quickFilters().getByRole("button", { name: "New since last visit 3" })).toBeInTheDocument();
  } finally {
    vi.useRealTimers();
  }
});

test("on a first visit nothing is new and the filter is unavailable", () => {
  renderSheet();
  expect(quickFilters().getByRole("button", { name: "New since last visit 0" })).toBeDisabled();
  expect(screen.queryByRole("img", { name: "New since last visit" })).not.toBeInTheDocument();
  expect(Date.parse(localStorage.getItem(LAST_VISIT_STORAGE_KEY) ?? "")).not.toBeNaN();
});

test("a stored value that is not a timestamp counts as a first visit", () => {
  localStorage.setItem(LAST_VISIT_STORAGE_KEY, "yesterday");
  renderSheet();
  expect(quickFilters().getByRole("button", { name: "New since last visit 0" })).toBeDisabled();
});

test("blocked storage does not break the sheet", () => {
  vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => { throw new Error("blocked"); });
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("blocked"); });
  renderSheet();
  expect(quickFilters().getByRole("button", { name: "New since last visit 0" })).toBeDisabled();
  expect(companies()).toHaveLength(8);
});

test("active pipeline rows are pinned above the rest in a labeled group, each group in the current order", () => {
  renderSheet();
  expect(companies()).toEqual([
    "Tessellate AI", "Halcyon Bio", "Vantage Orbital",
    "Larkspur Capital", "Brightwater Health", "Fernhill Systems", "Stonebridge Analytics", "Saltmarsh Energy",
  ]);
  // Both groups share one body (so rows keep their state when the grouping changes); a label row opens each group.
  const bodies = screen.getByRole("table").querySelectorAll("tbody");
  expect(bodies).toHaveLength(1);
  const rows = within(bodies[0]).getAllByRole("row");
  expect(rows[0]).toHaveTextContent("Active pipeline3OA, interviewing and offer · pinned above the rest");
  expect(rows[4]).toHaveTextContent("Everything else5");
  // Row numbers run on across the groups.
  expect(rows[5].querySelector("th")).toHaveTextContent("4");
  expect(screen.getByText("Sorted by Last update")).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Default order" })).not.toBeInTheDocument();
});

test("sorting by a column header unpins the group until Default order restores it", () => {
  renderSheet();
  fireEvent.click(screen.getByRole("button", { name: "Company" }));
  expect(screen.queryByText("Active pipeline")).not.toBeInTheDocument();
  expect(screen.getByRole("table").querySelectorAll("tbody")).toHaveLength(1);
  expect(companies()).toEqual([
    "Brightwater Health", "Fernhill Systems", "Halcyon Bio", "Larkspur Capital",
    "Saltmarsh Energy", "Stonebridge Analytics", "Tessellate AI", "Vantage Orbital",
  ]);
  expect(screen.getByText("Sorted by Company")).toBeInTheDocument();

  // Sorting back to Last update by hand is still an explicit sort.
  fireEvent.click(screen.getByRole("button", { name: "Last update" }));
  fireEvent.click(screen.getByRole("button", { name: "Last update" }));
  expect(screen.queryByText("Active pipeline")).not.toBeInTheDocument();

  fireEvent.click(screen.getByRole("button", { name: "Default order" }));
  expect(screen.getByText("Active pipeline")).toBeInTheDocument();
  expect(screen.getByRole("columnheader", { name: "Last update" })).toHaveAttribute("aria-sort", "descending");
  expect(companies()[0]).toBe("Tessellate AI");
});

test("no group labels when only one group has rows", () => {
  renderSheet([brightwater, larkspur]);
  expect(screen.queryByText("Active pipeline")).not.toBeInTheDocument();
  expect(screen.queryByText("Everything else")).not.toBeInTheDocument();
  renderSheet([tessellate, halcyon]);
  expect(screen.queryByText("Active pipeline")).not.toBeInTheDocument();
});

test("filters combine: search, season, year, statuses and quick filters all apply", () => {
  renderSheet();
  fireEvent.change(screen.getByLabelText("Season"), { target: { value: "unknown" } });
  expect(companies()).toEqual(["Fernhill Systems", "Saltmarsh Energy"]);
  fireEvent.click(totals().getByRole("button", { name: "Applied 1" }));
  expect(companies()).toEqual(["Fernhill Systems"]);
  fireEvent.change(screen.getByLabelText("Search"), { target: { value: "saltmarsh" } });
  expect(screen.getByText("No applications match these filters.")).toBeInTheDocument();
  // The totals bar stays so a status can be deselected.
  fireEvent.click(totals().getByRole("button", { name: "Applied 0" }));
  expect(companies()).toEqual(["Saltmarsh Energy"]);
});

test("the totals bar sits under the quick filters, above the grid, so progress shows on the first screen", () => {
  renderSheet();
  const quick = screen.getByRole("group", { name: "Quick filters" });
  const status = screen.getByRole("group", { name: "Status" });
  const grid = screen.getByRole("region", { name: "Applications grid" });
  expect(quick.compareDocumentPosition(status) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(status.compareDocumentPosition(grid) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
});

test("the empty filter state clears every filter, the Journey pick included, and focuses Search", async () => {
  window.history.replaceState({ journeyFilter: { id: "1", ids: ["tess", "halc", "salt"], label: "Interviewing" } }, "", "/#/applications");
  try {
    renderSheet();
    await act(async () => {});
    fireEvent.change(screen.getByLabelText("Season"), { target: { value: "unknown" } });
    fireEvent.click(quickFilters().getByRole("button", { name: /^Missing cycle/ }));
    fireEvent.click(totals().getByRole("button", { name: "Unknown 1" }));
    fireEvent.change(screen.getByLabelText("Search"), { target: { value: "no such company" } });
    expect(screen.getByText("No applications match these filters.")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Clear filters" }));
    expect(companies()).toHaveLength(all.length);
    expect(screen.getByLabelText("Search")).toHaveValue("");
    expect(screen.getByLabelText("Season")).toHaveValue("all");
    expect(quickFilters().getByRole("button", { name: /^Missing cycle/ })).toHaveAttribute("aria-pressed", "false");
    expect(totals().getAllByRole("button").filter((button) => button.getAttribute("aria-pressed") === "true")).toEqual([]);
    expect(screen.queryByText(/from Journey/)).not.toBeInTheDocument();
    expect(screen.getByLabelText("Search")).toHaveFocus();
  } finally {
    window.history.replaceState(null, "", "/");
  }
});

test("with no applications at all there is nothing to clear", () => {
  renderSheet([]);
  expect(screen.getByText("No applications yet.")).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Clear filters" })).not.toBeInTheDocument();
});

// Rule: while focus is inside the grid, rows keep the order they had when focus entered it (a reload after an edit
// bumps Last update, which would otherwise move the row to the top of its group). Focus leaving the grid, or a
// column sort / Default order, applies the current order again. Grouping still follows each row's status.
function editRole(company: string) {
  return screen.getByRole("button", { name: new RegExp(`^Edit Role: .*${company}`) });
}

test("a row edited in the grid keeps its place until focus leaves the grid", () => {
  const view = renderSheet();
  const before = companies();
  expect(before.slice(0, 3)).toEqual(["Tessellate AI", "Halcyon Bio", "Vantage Orbital"]);
  act(() => editRole("Vantage Orbital").focus());

  // The save's reload: Vantage now has the newest Last update.
  const edited = [...all.filter((application) => application !== vantage), { ...vantage, role: "Edited", version: 2, updated_at: "2026-12-07T10:00:00Z" }];
  view.rerender(<Sheet applications={edited} reviews={[]} onReload={vi.fn()} mode="live" />);
  expect(companies()).toEqual(before);
  expect(editRole("Vantage Orbital")).toHaveFocus();

  // Moving within the grid keeps the order too.
  act(() => editRole("Halcyon Bio").focus());
  expect(companies()).toEqual(before);

  act(() => screen.getByLabelText("Search").focus());
  expect(companies().slice(0, 3)).toEqual(["Vantage Orbital", "Tessellate AI", "Halcyon Bio"]);
});

test("focus dropped to the page (a click outside any control) also releases the kept order", () => {
  const view = renderSheet();
  act(() => editRole("Vantage Orbital").focus());
  const edited = [...all.filter((application) => application !== vantage), { ...vantage, version: 2, updated_at: "2026-12-07T10:00:00Z" }];
  view.rerender(<Sheet applications={edited} reviews={[]} onReload={vi.fn()} mode="live" />);
  expect(companies()[2]).toBe("Vantage Orbital");
  act(() => (document.activeElement as HTMLElement).blur());
  expect(companies()[0]).toBe("Vantage Orbital");
});

test("a column sort applies the new order at once, then keeps it while focus stays in the grid", () => {
  const view = renderSheet();
  act(() => editRole("Vantage Orbital").focus());
  const sortButton = screen.getByRole("button", { name: "Company" });
  act(() => sortButton.focus());
  fireEvent.click(sortButton);
  const sorted = companies();
  expect(sorted[0]).toBe("Brightwater Health");

  act(() => editRole("Brightwater Health").focus());
  const renamed = [...all.filter((application) => application !== brightwater), { ...brightwater, company: "Zephyr Health", version: 2 }];
  view.rerender(<Sheet applications={renamed} reviews={[]} onReload={vi.fn()} mode="live" />);
  expect(companies()[0]).toBe("Zephyr Health");
});

test("a kept order doesn't outlive the grid: an edit that empties it under a filter releases it", () => {
  const view = renderSheet();
  fireEvent.click(totals().getByRole("button", { name: "Interviewing 1" }));
  act(() => editRole("Tessellate AI").focus());
  // The edit's reload: Tessellate is now Rejected, so the Interviewing filter empties the grid (and drops its focus).
  const edited = [...all.filter((application) => application !== tessellate), { ...tessellate, status: "rejected" as const, version: 2, updated_at: "2026-11-01T00:00:00Z" }];
  view.rerender(<Sheet applications={edited} reviews={[]} onReload={vi.fn()} mode="live" />);
  fireEvent.click(screen.getByRole("button", { name: "Clear filters" }));
  expect(companies().at(-1)).toBe("Tessellate AI");
});

test("the inspector counts as part of the grid: opening it and editing there keep the order behind the panel", () => {
  const view = renderSheet();
  const before = companies();
  fireEvent.click(screen.getByRole("button", { name: /^Row actions for Vantage Orbital/ }));
  fireEvent.click(screen.getByRole("button", { name: "Details and history" }));
  const panel = screen.getByRole("complementary", { name: /Vantage Orbital/ });
  expect(panel).toContainElement(document.activeElement as HTMLElement);

  // An edit saved in the inspector reloads the row with the newest Last update.
  const edited = [...all.filter((application) => application !== vantage), { ...vantage, role: "Edited", version: 2, updated_at: "2026-12-07T10:00:00Z" }];
  view.rerender(<Sheet applications={edited} reviews={[]} onReload={vi.fn()} mode="live" />);
  expect(companies()).toEqual(before);
  // Back from the panel to the grid: still kept.
  act(() => editRole("Halcyon Bio").focus());
  expect(companies()).toEqual(before);

  act(() => screen.getByLabelText("Search").focus());
  expect(companies()[0]).toBe("Vantage Orbital");
});
