import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { listAiChanges } from "../api/client";
import { makeApplication } from "../test/fixtures";
import { GRID_COLUMNS, HIDDEN_COLUMNS_STORAGE_KEY, readHiddenColumns, writeHiddenColumns } from "./columns";
import { Sheet } from "./Sheet";
import { SheetGrid } from "./SheetGrid";

vi.mock("../api/client", async (importOriginal) => ({
  ...await importOriginal<typeof import("../api/client")>(),
  listAiChanges: vi.fn(),
}));

beforeEach(() => {
  vi.mocked(listAiChanges).mockResolvedValue({ items: [], next_cursor: null });
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  localStorage.clear();
});

function headers() {
  return screen.getAllByRole("columnheader").map((cell) => cell.getAttribute("aria-label") ?? cell.textContent);
}

test("the grid shows the mockup's columns behind a row-number gutter", () => {
  render(<SheetGrid applications={[makeApplication()]} sortKey="updated_at" direction="desc" onSort={vi.fn()} onSelect={vi.fn()} onReload={vi.fn()} />);
  expect(headers()).toEqual(["Row", "Company", "Role", "Cycle", "Status", "Round", "Role type", "Applied", "Last update", "Actions"]);
  expect(screen.getByRole("rowheader", { name: "1" })).toBeInTheDocument();
});

test("role type and application date render labels, and unknown stays Unknown", () => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date(2026, 11, 6, 15, 0) });
  render(<SheetGrid
    applications={[
      makeApplication({ application_id: "known", role_type: "co_op", application_date: "2026-09-20" }),
      makeApplication({ application_id: "unknown", company: "Globex", role_type: null, application_date: null }),
    ]}
    sortKey="updated_at" direction="desc" onSort={vi.fn()} onSelect={vi.fn()} onReload={vi.fn()} />);
  const [known, unknown] = within(screen.getByRole("table")).getAllByRole("row").slice(1);
  expect(within(known).getByRole("button", { name: /^Edit Role type: Co-op/ })).toHaveTextContent("Co-op");
  expect(within(known).getByRole("button", { name: /^Edit Applied: Sep 20/ })).toHaveTextContent("Sep 20");
  expect(within(unknown).getByRole("button", { name: /^Edit Role type: Unknown/ })).toHaveTextContent("Unknown");
  expect(within(unknown).getByRole("button", { name: /^Edit Applied: Unknown/ })).toHaveTextContent("Unknown");
});

test("last update is relative, with the full date and time on hover", () => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date(2026, 11, 6, 15, 0) });
  const updated = new Date(2026, 11, 6, 12, 0).toISOString();
  render(<SheetGrid applications={[makeApplication({ updated_at: updated })]} sortKey="updated_at" direction="desc" onSort={vi.fn()} onSelect={vi.fn()} onReload={vi.fn()} />);
  const time = screen.getByText("3 hr ago");
  expect(time.tagName).toBe("TIME");
  expect(time).toHaveAttribute("dateTime", updated);
  expect(time).toHaveAttribute("title", "Dec 6, 12:00 PM");
});

test("last update is sortable and shows the current direction", () => {
  const onSort = vi.fn();
  render(<SheetGrid applications={[makeApplication()]} sortKey="updated_at" direction="desc" onSort={onSort} onSelect={vi.fn()} onReload={vi.fn()} />);
  expect(screen.getByRole("columnheader", { name: "Last update" })).toHaveAttribute("aria-sort", "descending");
  fireEvent.click(screen.getByRole("button", { name: "Last update" }));
  expect(onSort).toHaveBeenCalledWith("updated_at");
});

test("the grid renders only the columns it is given", () => {
  const columns = GRID_COLUMNS.filter((column) => column.key === "company" || column.key === "status");
  render(<SheetGrid columns={columns} applications={[makeApplication()]} sortKey="updated_at" direction="desc" onSort={vi.fn()} onSelect={vi.fn()} onReload={vi.fn()} />);
  expect(headers()).toEqual(["Row", "Company", "Status", "Actions"]);
  expect(within(screen.getByRole("table")).getAllByRole("row")[1].querySelectorAll("td")).toHaveLength(3);
});

test("the sheet sorts by last update, newest first, by default", () => {
  const older = makeApplication({ application_id: "older", company: "Older", updated_at: "2026-10-01T12:00:00Z" });
  const newer = makeApplication({ application_id: "newer", company: "Newer", updated_at: "2026-11-01T12:00:00Z" });
  render(<Sheet applications={[older, newer]} reviews={[]} onReload={vi.fn()} mode="live" />);
  expect(screen.getByRole("columnheader", { name: "Last update" })).toHaveAttribute("aria-sort", "descending");
  const companies = within(screen.getByRole("table")).getAllByRole("row").slice(1).map((row) => within(row).getAllByRole("cell")[0].textContent);
  expect(companies).toEqual(["Newer", "Older"]);
});

test("the column chooser hides columns and remembers them", async () => {
  const view = render(<Sheet applications={[makeApplication()]} reviews={[]} onReload={vi.fn()} mode="live" />);
  const trigger = screen.getByRole("button", { name: "Columns 8 of 8" });
  expect(trigger).toHaveAttribute("aria-expanded", "false");
  fireEvent.click(trigger);
  expect(trigger).toHaveAttribute("aria-expanded", "true");

  expect(screen.getByRole("checkbox", { name: "Company" })).toBeDisabled();
  expect(screen.getByRole("checkbox", { name: "Company" })).toBeChecked();
  fireEvent.click(screen.getByRole("checkbox", { name: "Role type" }));
  expect(screen.getByRole("checkbox", { name: "Role type" })).not.toBeChecked();
  expect(screen.queryByRole("columnheader", { name: "Role type" })).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Columns 7 of 8" })).toBe(trigger);
  expect(JSON.parse(localStorage.getItem(HIDDEN_COLUMNS_STORAGE_KEY)!)).toEqual(["role_type"]);

  fireEvent.keyDown(screen.getByRole("checkbox", { name: "Role" }), { key: "Escape" });
  expect(screen.queryByRole("checkbox", { name: "Role" })).not.toBeInTheDocument();
  expect(trigger).toHaveFocus();

  view.unmount();
  render(<Sheet applications={[makeApplication()]} reviews={[]} onReload={vi.fn()} mode="live" />);
  await act(async () => {});
  expect(screen.queryByRole("columnheader", { name: "Role type" })).not.toBeInTheDocument();
  expect(screen.getByRole("columnheader", { name: "Role" })).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Columns 7 of 8" }));
  fireEvent.click(screen.getByRole("checkbox", { name: "Role type" }));
  expect(screen.getByRole("columnheader", { name: "Role type" })).toBeInTheDocument();
  expect(JSON.parse(localStorage.getItem(HIDDEN_COLUMNS_STORAGE_KEY)!)).toEqual([]);
});

test("the column chooser closes on an outside click", () => {
  render(<Sheet applications={[makeApplication()]} reviews={[]} onReload={vi.fn()} mode="live" />);
  fireEvent.click(screen.getByRole("button", { name: "Columns 8 of 8" }));
  expect(screen.getByRole("checkbox", { name: "Role" })).toBeInTheDocument();
  fireEvent.mouseDown(screen.getByRole("heading", { name: "Applications" }));
  expect(screen.queryByRole("checkbox", { name: "Role" })).not.toBeInTheDocument();
});

test("the sheet works when storage throws", () => {
  vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => { throw new Error("blocked"); });
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("blocked"); });
  render(<Sheet applications={[makeApplication()]} reviews={[]} onReload={vi.fn()} mode="live" />);
  fireEvent.click(screen.getByRole("button", { name: "Columns 8 of 8" }));
  fireEvent.click(screen.getByRole("checkbox", { name: "Cycle" }));
  expect(screen.queryByRole("columnheader", { name: "Cycle" })).not.toBeInTheDocument();
});

test("stored hidden columns ignore bad data, unknown keys and the frozen Company column", () => {
  localStorage.setItem(HIDDEN_COLUMNS_STORAGE_KEY, "not json");
  expect(readHiddenColumns()).toEqual([]);
  localStorage.setItem(HIDDEN_COLUMNS_STORAGE_KEY, JSON.stringify({ role: true }));
  expect(readHiddenColumns()).toEqual([]);
  localStorage.setItem(HIDDEN_COLUMNS_STORAGE_KEY, JSON.stringify(["company", "nope", "cycle", 3, "cycle"]));
  expect(readHiddenColumns()).toEqual(["cycle"]);
  writeHiddenColumns(["status"]);
  expect(readHiddenColumns()).toEqual(["status"]);
});
