import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";

import { updateApplication } from "../api/client";
import { makeApplication } from "../test/fixtures";
import { Sheet } from "./Sheet";
import { SheetGrid } from "./SheetGrid";

vi.mock("../api/client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../api/client")>();
  return {
    ...actual,
    updateApplication: vi.fn(),
    listAiChanges: vi.fn().mockResolvedValue({ items: [], next_cursor: null }),
    listApplicationEvents: vi.fn().mockResolvedValue([]),
  };
});

// Input order puts the applied row first; the pinned active pipeline renders Interviewing first.
const applied = makeApplication({ application_id: "a", company: "Acme", status: "applied" });
const interviewing = makeApplication({ application_id: "b", company: "Globex", status: "interviewing" });
const rejected = makeApplication({ application_id: "c", company: "Initech", status: "rejected" });

function renderGrid(onActiveCellChange = vi.fn()) {
  render(
    <SheetGrid applications={[applied, interviewing, rejected]} pinActive sortKey="updated_at" direction="desc"
      onSort={vi.fn()} onSelect={vi.fn()} onReload={vi.fn()} onActiveCellChange={onActiveCellChange} />,
  );
  return { onActiveCellChange };
}

function editButton(field: string, company: string) {
  return screen.getByRole("button", { name: new RegExp(`^Edit ${field}: .*${company}`) });
}

/** Elements a real Tab key would stop on, in document order (no positive tabindex in this app). */
function tabOrder() {
  return Array.from(document.body.querySelectorAll<HTMLElement>("button, a[href], input, select, textarea, [tabindex]"))
    .filter((element) => element.tabIndex >= 0 && !(element as HTMLButtonElement).disabled && !element.closest("[hidden]"));
}

function tabbableCells() {
  const body = screen.getByRole("table").querySelectorAll("tbody");
  const tabbable = Array.from(body).flatMap((tbody) => Array.from(tbody.querySelectorAll<HTMLElement>("button, a[href], input, select, td")))
    .filter((element) => element.tabIndex >= 0);
  return new Set(tabbable.map((element) => element.closest("td")));
}

afterEach(() => {
  vi.mocked(updateApplication).mockReset();
  localStorage.clear();
});

test("the grid body is one Tab stop: only the first rendered cell is tabbable before any cell is active", () => {
  renderGrid();
  const cells = tabbableCells();
  expect(cells.size).toBe(1);
  // Pinned active pipeline renders first, so the stop is Globex's Company cell, not the first input row.
  expect([...cells][0]).toBe(editButton("Company", "Globex").closest("td"));
});

test("focusing a cell makes it the active cell, the only Tab stop, and reports it", () => {
  const { onActiveCellChange } = renderGrid();
  const status = editButton("Status", "Initech");
  fireEvent.focus(status);

  expect(status.closest("td")).toHaveAttribute("data-active");
  expect([...tabbableCells()]).toEqual([status.closest("td")]);
  expect(status.closest("tr")!.querySelector("th")).toHaveAttribute("data-active-row");
  expect(onActiveCellChange).toHaveBeenLastCalledWith({ applicationId: "c", column: "status" });
});

test("arrow keys move the active cell in rendered order, clamping at the edges", () => {
  renderGrid();
  const globexCompany = editButton("Company", "Globex");
  globexCompany.focus();

  fireEvent.keyDown(globexCompany, { key: "ArrowDown" });
  expect(editButton("Company", "Acme")).toHaveFocus();
  fireEvent.keyDown(document.activeElement!, { key: "ArrowDown" });
  expect(editButton("Company", "Initech")).toHaveFocus();
  fireEvent.keyDown(document.activeElement!, { key: "ArrowDown" });
  expect(editButton("Company", "Initech")).toHaveFocus();

  fireEvent.keyDown(document.activeElement!, { key: "ArrowRight" });
  expect(editButton("Role", "Initech")).toHaveFocus();
  fireEvent.keyDown(document.activeElement!, { key: "ArrowUp" });
  expect(editButton("Role", "Acme")).toHaveFocus();
  fireEvent.keyDown(document.activeElement!, { key: "ArrowLeft" });
  expect(editButton("Company", "Acme")).toHaveFocus();
  fireEvent.keyDown(document.activeElement!, { key: "ArrowLeft" });
  expect(editButton("Company", "Acme")).toHaveFocus();
});

test("arrow keys reach the read-only Last update cell and the row actions", () => {
  renderGrid();
  editButton("Applied", "Globex").focus();
  fireEvent.keyDown(document.activeElement!, { key: "ArrowRight" });
  const updated = document.activeElement as HTMLElement;
  expect(updated.tagName).toBe("TD");
  expect(updated).toHaveClass("sheet-col-updated_at");
  fireEvent.keyDown(updated, { key: "ArrowRight" });
  expect(screen.getByRole("button", { name: "Row actions for Globex · Software Engineer Intern" })).toHaveFocus();
});

test("Home, End, Ctrl+Home and Ctrl+End jump to the row and grid edges", () => {
  renderGrid();
  editButton("Status", "Acme").focus();
  fireEvent.keyDown(document.activeElement!, { key: "Home" });
  expect(editButton("Company", "Acme")).toHaveFocus();
  fireEvent.keyDown(document.activeElement!, { key: "End" });
  expect(screen.getByRole("button", { name: /^Row actions for Acme/ })).toHaveFocus();
  fireEvent.keyDown(document.activeElement!, { key: "Home", ctrlKey: true });
  expect(editButton("Company", "Globex")).toHaveFocus();
  fireEvent.keyDown(document.activeElement!, { key: "End", ctrlKey: true });
  expect(screen.getByRole("button", { name: /^Row actions for Initech/ })).toHaveFocus();
});

test("arrow keys inside an open editor are left to the editor", () => {
  renderGrid();
  const role = editButton("Role", "Acme");
  role.focus();
  fireEvent.keyDown(role, { key: "Enter" });
  const editor = screen.getByRole("textbox", { name: "Role" });
  fireEvent.keyDown(editor, { key: "ArrowDown" });
  fireEvent.keyDown(editor, { key: "ArrowLeft" });
  expect(screen.getByRole("textbox", { name: "Role" })).toBeInTheDocument();
  expect(editButton("Role", "Initech")).not.toHaveFocus();
});

test("Tab while editing saves and skips a column hidden with the column chooser", async () => {
  vi.mocked(updateApplication).mockResolvedValue(makeApplication({ role: "Platform Engineer", version: 2 }));
  render(<Sheet applications={[applied]} reviews={[]} onReload={vi.fn()} mode="off" />);
  fireEvent.click(screen.getByRole("button", { name: "Columns 8 of 8" }));
  fireEvent.click(screen.getByRole("checkbox", { name: "Cycle" }));
  expect(screen.queryByRole("button", { name: /^Edit Cycle:/ })).not.toBeInTheDocument();

  const role = editButton("Role", "Acme");
  role.focus();
  fireEvent.keyDown(role, { key: "Enter" });
  const editor = screen.getByRole("textbox", { name: "Role" });
  fireEvent.change(editor, { target: { value: "Platform Engineer" } });
  fireEvent.keyDown(editor, { key: "Tab" });

  expect(editButton("Status", "Acme")).toHaveFocus();
  await waitFor(() => expect(updateApplication).toHaveBeenCalledWith("a", { expected_version: 1, role: "Platform Engineer" }));
  expect(within(editButton("Status", "Acme").closest("td")!).getByRole("button")).toHaveAttribute("tabindex", "0");
});

test("Tab passes through the grid in one stop: header sort buttons and the scroll box are not Tab stops", () => {
  render(<Sheet applications={[applied, interviewing, rejected]} reviews={[]} onReload={vi.fn()} mode="off" />);
  const order = tabOrder();
  const table = screen.getByRole("table");
  const inGrid = order.map((element, index) => [element, index] as const).filter(([element]) => screen.getByRole("region", { name: "Applications grid" }).contains(element));
  // Exactly one tabbable element in the whole grid: the active (here, first) cell's edit button.
  expect(inGrid.map(([element]) => element)).toEqual([editButton("Company", "Globex")]);
  expect(table.contains(order[inGrid[0][1] - 1])).toBe(false);
  expect(table.contains(order[inGrid[0][1] + 1] ?? null)).toBe(false);
  // Focusable from Skip to sheet when no cell is a Tab stop (Task 8.2 follow-up), but never in the Tab order.
  expect(screen.getByRole("region", { name: "Applications grid" })).toHaveAttribute("tabindex", "-1");
  for (const header of screen.getAllByRole("columnheader")) {
    const sort = header.querySelector("button");
    if (sort) expect(sort.tabIndex).toBe(-1);
  }
});

test("ArrowUp from the first row reaches the header, which moves sideways, holds the Tab stop and returns down", () => {
  const onSort = vi.fn();
  render(
    <SheetGrid applications={[applied, interviewing, rejected]} pinActive sortKey="updated_at" direction="desc"
      onSort={onSort} onSelect={vi.fn()} onReload={vi.fn()} />,
  );
  editButton("Status", "Globex").focus();
  fireEvent.keyDown(document.activeElement!, { key: "ArrowUp" });
  const statusSort = screen.getByRole("button", { name: "Status" });
  expect(statusSort).toHaveFocus();
  // The focused sort button is now the grid's only Tab stop.
  expect(statusSort.tabIndex).toBe(0);
  expect([...tabbableCells()]).toEqual([]);

  fireEvent.keyDown(statusSort, { key: "ArrowUp" });
  expect(statusSort).toHaveFocus();
  fireEvent.keyDown(statusSort, { key: "ArrowRight" });
  expect(screen.getByRole("button", { name: "Round" })).toHaveFocus();
  fireEvent.keyDown(document.activeElement!, { key: "End" });
  const lastSort = screen.getByRole("button", { name: "Last update" });
  expect(lastSort).toHaveFocus();
  fireEvent.keyDown(lastSort, { key: "ArrowRight" });
  expect(lastSort).toHaveFocus();
  fireEvent.click(lastSort);
  expect(onSort).toHaveBeenCalledWith("updated_at");

  fireEvent.keyDown(lastSort, { key: "ArrowDown" });
  const updated = document.activeElement as HTMLElement;
  expect(updated).toHaveClass("sheet-col-updated_at");
  expect(updated.closest("tr")).toHaveTextContent("Globex");
  expect(lastSort.tabIndex).toBe(-1);
  expect(updated.tabIndex).toBe(0);
});

test("ArrowUp from the first row's actions cell stays put (the actions header has no control)", () => {
  renderGrid();
  const menu = screen.getByRole("button", { name: /^Row actions for Globex/ });
  menu.focus();
  fireEvent.keyDown(menu, { key: "ArrowUp" });
  expect(menu).toHaveFocus();
});

test("an unsaved edit survives a reload that changes the grouping", () => {
  const { rerender } = render(
    <SheetGrid applications={[applied, interviewing]} pinActive sortKey="updated_at" direction="desc" onSort={vi.fn()} onSelect={vi.fn()} onReload={vi.fn()} />,
  );
  expect(screen.getByText("Active pipeline")).toBeInTheDocument();
  fireEvent.click(editButton("Role", "Acme"));
  fireEvent.change(screen.getByRole("textbox", { name: "Role" }), { target: { value: "Unsaved role" } });

  // A sync moves the only active-pipeline row to Rejected: the groups collapse into one list.
  rerender(
    <SheetGrid applications={[applied, { ...interviewing, status: "rejected", version: 2 }]} pinActive sortKey="updated_at" direction="desc" onSort={vi.fn()} onSelect={vi.fn()} onReload={vi.fn()} />,
  );
  expect(screen.queryByText("Active pipeline")).not.toBeInTheDocument();
  expect(screen.getByRole("textbox", { name: "Role" })).toHaveValue("Unsaved role");
  expect(updateApplication).not.toHaveBeenCalled();
});
