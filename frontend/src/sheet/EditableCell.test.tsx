import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";

import { ApiError, updateApplication } from "../api/client";
import { makeApplication } from "../test/fixtures";
import { SheetGrid } from "./SheetGrid";

vi.mock("../api/client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../api/client")>();
  return { ...actual, updateApplication: vi.fn() };
});

const application = makeApplication({ version: 7 });

function renderGrid(row = application, onSaveError?: () => void) {
  const onReload = vi.fn().mockResolvedValue(undefined);
  const onSelect = vi.fn();
  const { rerender } = render(
    <SheetGrid
      applications={[row]}
      sortKey="updated_at"
      direction="desc"
      onSort={vi.fn()}
      onSelect={onSelect}
      onReload={onReload}
      onSaveError={onSaveError}
    />,
  );
  const cells = within(screen.getByRole("table")).getAllByRole("row")[1].querySelectorAll("td");
  return { cells, onReload, onSelect, rerenderRow: (nextRow: typeof row) => rerender(
    <SheetGrid applications={[nextRow]} sortKey="updated_at" direction="desc" onSort={vi.fn()} onSelect={onSelect} onReload={onReload} />,
  ) };
}

afterEach(() => vi.resetAllMocks());

test("cell names include the edit action, current value and row context", () => {
  renderGrid();
  expect(screen.getByRole("button", { name: "Edit Company: Acme (Software Engineer Intern)" })).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Edit Role: Software Engineer Intern (Acme)" })).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Edit Status: Applied (Acme · Software Engineer Intern)" })).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Edit Cycle: Summer 2027 (Acme · Software Engineer Intern)" })).toBeInTheDocument();
});

test("test_enter_saves_with_expected_version", async () => {
  vi.mocked(updateApplication).mockResolvedValue(makeApplication({ role: "Platform Engineer", version: 8 }));
  const { cells, onReload } = renderGrid();
  fireEvent.click(within(cells[1]).getByRole("button"));
  const editor = within(cells[1]).getByRole("textbox", { name: "Role" });
  fireEvent.change(editor, { target: { value: "Platform Engineer" } });
  fireEvent.keyDown(editor, { key: "Enter" });

  await waitFor(() => expect(updateApplication).toHaveBeenCalledWith("app-1", {
    expected_version: 7,
    role: "Platform Engineer",
  }));
  await waitFor(() => expect(onReload).toHaveBeenCalledOnce());
});

test("test_escape_cancels", () => {
  const { cells } = renderGrid();
  fireEvent.click(within(cells[1]).getByRole("button"));
  const editor = within(cells[1]).getByRole("textbox", { name: "Role" });
  fireEvent.change(editor, { target: { value: "Different role" } });
  fireEvent.keyDown(editor, { key: "Escape" });

  expect(within(cells[1]).getByRole("button")).toHaveTextContent("Software Engineer Intern");
  expect(updateApplication).not.toHaveBeenCalled();
});

test("test_unchanged_value_sends_nothing", () => {
  const { cells, onReload } = renderGrid(makeApplication({ company: null, version: 7 }));
  fireEvent.click(within(cells[0]).getByRole("button", { name: /^Edit Company:/ }));
  fireEvent.keyDown(within(cells[0]).getByRole("textbox", { name: "Company" }), { key: "Enter" });

  expect(updateApplication).not.toHaveBeenCalled();
  expect(onReload).not.toHaveBeenCalled();
});

test("test_clearing_sends_null", async () => {
  vi.mocked(updateApplication).mockResolvedValue(makeApplication({ role: null, version: 8 }));
  const { cells } = renderGrid();
  fireEvent.click(within(cells[1]).getByRole("button"));
  const editor = within(cells[1]).getByLabelText("Role");
  fireEvent.change(editor, { target: { value: "" } });
  fireEvent.keyDown(editor, { key: "Enter" });

  await waitFor(() => expect(updateApplication).toHaveBeenCalledWith("app-1", {
    expected_version: 7,
    role: null,
  }));
});

test("test_409_shows_reload_message_and_reloads", async () => {
  vi.mocked(updateApplication).mockRejectedValue(new ApiError(409, "Stale version"));
  const { cells, onReload } = renderGrid();
  fireEvent.click(within(cells[1]).getByRole("button"));
  const editor = within(cells[1]).getByRole("textbox", { name: "Role" });
  fireEvent.change(editor, { target: { value: "Platform Engineer" } });
  fireEvent.keyDown(editor, { key: "Enter" });

  expect(await screen.findByRole("alert")).toHaveTextContent("Changed elsewhere. Latest loaded; press Enter to save your edit again");
  await waitFor(() => expect(onReload).toHaveBeenCalledOnce());
});

test("test_keyboard_tab_moves_between_cells", () => {
  const { cells } = renderGrid();
  const company = within(cells[0]).getByRole("button", { name: /^Edit Company:/ });
  company.focus();
  fireEvent.keyDown(company, { key: "Enter" });
  const editor = within(cells[0]).getByRole("textbox", { name: "Company" });
  fireEvent.keyDown(editor, { key: "Tab" });

  expect(within(cells[1]).getByRole("button")).toHaveFocus();
});

test("Tab and Shift+Tab skip a cell hidden with display: none", () => {
  const { cells } = renderGrid();
  cells[2].style.display = "none";
  fireEvent.click(within(cells[1]).getByRole("button"));
  fireEvent.keyDown(within(cells[1]).getByRole("textbox", { name: "Role" }), { key: "Tab" });
  const status = within(cells[3]).getByRole("button");
  expect(status).toHaveFocus();

  fireEvent.keyDown(status, { key: "Enter" });
  fireEvent.keyDown(within(cells[3]).getByRole("combobox"), { key: "Tab", shiftKey: true });
  expect(within(cells[1]).getByRole("button")).toHaveFocus();
});

test("test_edit_uses_version_from_start_even_after_row_refresh", async () => {
  vi.mocked(updateApplication).mockRejectedValue(new ApiError(409, "Stale version"));
  const { cells, rerenderRow } = renderGrid();
  fireEvent.click(within(cells[1]).getByRole("button"));
  const editor = within(cells[1]).getByRole("textbox", { name: "Role" });
  fireEvent.change(editor, { target: { value: "Platform Engineer" } });
  rerenderRow(makeApplication({ role: "Staff Engineer", version: 8 }));
  fireEvent.keyDown(editor, { key: "Enter" });

  await waitFor(() => expect(updateApplication).toHaveBeenCalledWith("app-1", {
    expected_version: 7,
    role: "Platform Engineer",
  }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Changed elsewhere. Latest loaded; press Enter to save your edit again");
});

test("test_enter_returns_focus_to_cell_after_save", async () => {
  vi.mocked(updateApplication).mockResolvedValue(makeApplication({ role: "Platform Engineer", version: 8 }));
  const { cells } = renderGrid();
  fireEvent.click(within(cells[1]).getByRole("button"));
  const editor = within(cells[1]).getByRole("textbox", { name: "Role" });
  fireEvent.change(editor, { target: { value: "Platform Engineer" } });
  fireEvent.keyDown(editor, { key: "Enter" });

  await waitFor(() => expect(within(cells[1]).getByRole("button")).toHaveFocus());
});

test("test_escape_returns_focus_without_blur_save", () => {
  const { cells } = renderGrid();
  fireEvent.click(within(cells[1]).getByRole("button"));
  const editor = within(cells[1]).getByRole("textbox", { name: "Role" });
  fireEvent.change(editor, { target: { value: "Platform Engineer" } });
  act(() => {
    fireEvent.keyDown(editor, { key: "Escape" });
    fireEvent.blur(editor, { relatedTarget: null });
  });

  expect(within(cells[1]).getByRole("button")).toHaveFocus();
  expect(updateApplication).not.toHaveBeenCalled();
});

test("test_blur_saves_changed_value", async () => {
  vi.mocked(updateApplication).mockResolvedValue(makeApplication({ role: "Platform Engineer", version: 8 }));
  const { cells } = renderGrid();
  fireEvent.click(within(cells[1]).getByRole("button"));
  const editor = within(cells[1]).getByRole("textbox", { name: "Role" });
  fireEvent.change(editor, { target: { value: "Platform Engineer" } });
  fireEvent.blur(editor, { relatedTarget: null });

  await waitFor(() => expect(updateApplication).toHaveBeenCalledWith("app-1", {
    expected_version: 7,
    role: "Platform Engineer",
  }));
  await waitFor(() => expect(within(cells[1]).getByRole("button")).toHaveFocus());
});

test("test_status_edit_sends_selected_status", async () => {
  vi.mocked(updateApplication).mockResolvedValue(makeApplication({ status: "offer", version: 8 }));
  const { cells } = renderGrid();
  fireEvent.click(within(cells[3]).getByRole("button"));
  const editor = within(cells[3]).getByRole("combobox", { name: "Status" });
  fireEvent.change(editor, { target: { value: "offer" } });
  fireEvent.keyDown(editor, { key: "Enter" });

  await waitFor(() => expect(updateApplication).toHaveBeenCalledWith("app-1", {
    expected_version: 7,
    status: "offer",
  }));
});

// Task 8.2 (app-use p8): a mouse choice in the open Status list saved only on blur, with no sign it was pending.
test("choosing a status with the mouse saves at once and closes the editor, as Enter does", async () => {
  vi.mocked(updateApplication).mockResolvedValue(makeApplication({ status: "interviewing", version: 8 }));
  const { cells, onReload } = renderGrid();
  fireEvent.click(within(cells[3]).getByRole("button"));
  const editor = within(cells[3]).getByRole("combobox", { name: "Status" });
  fireEvent.mouseDown(editor);
  fireEvent.change(editor, { target: { value: "interviewing" } });

  await waitFor(() => expect(updateApplication).toHaveBeenCalledWith("app-1", { expected_version: 7, status: "interviewing" }));
  expect(updateApplication).toHaveBeenCalledOnce();
  await waitFor(() => expect(within(cells[3]).queryByRole("combobox")).not.toBeInTheDocument());
  expect(onReload).toHaveBeenCalledOnce();
  expect(within(cells[3]).getByRole("button")).toHaveFocus();
});

test("keyboard type-ahead in the Status select waits for Enter; Escape still cancels it", async () => {
  vi.mocked(updateApplication).mockResolvedValue(makeApplication({ status: "offer_accepted", version: 8 }));
  const { cells } = renderGrid();
  const status = within(cells[3]).getByRole("button");
  status.focus();
  fireEvent.keyDown(status, { key: "Enter" });
  let editor = within(cells[3]).getByRole("combobox", { name: "Status" });
  // Type-ahead "Acc": each key changes the value; none of them saves.
  fireEvent.keyDown(editor, { key: "A" });
  fireEvent.change(editor, { target: { value: "applied" } });
  fireEvent.keyDown(editor, { key: "c" });
  fireEvent.change(editor, { target: { value: "offer_accepted" } });
  expect(updateApplication).not.toHaveBeenCalled();
  expect(editor).toBeInTheDocument();
  fireEvent.keyDown(editor, { key: "Escape" });
  expect(within(cells[3]).queryByRole("combobox")).not.toBeInTheDocument();
  expect(updateApplication).not.toHaveBeenCalled();

  fireEvent.keyDown(within(cells[3]).getByRole("button"), { key: "Enter" });
  editor = within(cells[3]).getByRole("combobox", { name: "Status" });
  fireEvent.keyDown(editor, { key: "ArrowDown" });
  fireEvent.change(editor, { target: { value: "offer_accepted" } });
  expect(updateApplication).not.toHaveBeenCalled();
  fireEvent.keyDown(editor, { key: "Enter" });
  await waitFor(() => expect(updateApplication).toHaveBeenCalledWith("app-1", { expected_version: 7, status: "offer_accepted" }));
});

test("a mouse choice after keyboard browsing still saves at once", async () => {
  vi.mocked(updateApplication).mockResolvedValue(makeApplication({ status: "offer", version: 8 }));
  const { cells } = renderGrid();
  fireEvent.click(within(cells[3]).getByRole("button"));
  const editor = within(cells[3]).getByRole("combobox", { name: "Status" });
  fireEvent.keyDown(editor, { key: "ArrowDown" });
  fireEvent.change(editor, { target: { value: "oa_received" } });
  fireEvent.pointerDown(editor);
  fireEvent.change(editor, { target: { value: "offer" } });
  await waitFor(() => expect(updateApplication).toHaveBeenCalledWith("app-1", { expected_version: 7, status: "offer" }));
  expect(updateApplication).toHaveBeenCalledOnce();
});

test("the Role type select, the same kind of editor, also saves a mouse choice at once", async () => {
  vi.mocked(updateApplication).mockResolvedValue(makeApplication({ role_type: "co_op", version: 8 }));
  const { cells } = renderGrid();
  fireEvent.click(within(cells[5]).getByRole("button"));
  const editor = within(cells[5]).getByRole("combobox", { name: "Role type" });
  fireEvent.mouseDown(editor);
  fireEvent.change(editor, { target: { value: "co_op" } });
  await waitFor(() => expect(updateApplication).toHaveBeenCalledWith("app-1", { expected_version: 7, role_type: "co_op" }));
  await waitFor(() => expect(within(cells[5]).queryByRole("combobox")).not.toBeInTheDocument());
});

test("test_cycle_edit_sends_season_and_year", async () => {
  vi.mocked(updateApplication).mockResolvedValue(makeApplication({ season: "fall", year: 2028, version: 8 }));
  const { cells } = renderGrid();
  fireEvent.click(within(cells[2]).getByRole("button"));
  fireEvent.change(within(cells[2]).getByRole("combobox", { name: "Season" }), { target: { value: "fall" } });
  const year = within(cells[2]).getByRole("spinbutton", { name: "Year" });
  fireEvent.change(year, { target: { value: "2028" } });
  fireEvent.keyDown(year, { key: "Enter" });

  await waitFor(() => expect(updateApplication).toHaveBeenCalledWith("app-1", {
    expected_version: 7,
    season: "fall",
    year: 2028,
  }));
});

test("cycle keyboard tab reaches year before leaving the cell and saving", async () => {
  vi.mocked(updateApplication).mockResolvedValue(makeApplication({ season: "fall", year: 2028, version: 8 }));
  const { cells } = renderGrid();
  fireEvent.click(within(cells[2]).getByRole("button"));
  const season = within(cells[2]).getByRole("combobox", { name: "Season" });
  fireEvent.change(season, { target: { value: "fall" } });
  fireEvent.keyDown(season, { key: "Tab" });
  expect(within(cells[2]).getByRole("spinbutton", { name: "Year" })).toHaveFocus();
  const year = within(cells[2]).getByRole("spinbutton", { name: "Year" });
  fireEvent.change(year, { target: { value: "2028" } });
  fireEvent.keyDown(year, { key: "Tab", shiftKey: true });
  expect(season).toHaveFocus();
  fireEvent.keyDown(season, { key: "Tab" });
  fireEvent.keyDown(year, { key: "Tab" });
  expect(within(cells[3]).getByRole("button")).toHaveFocus();
  await waitFor(() => expect(updateApplication).toHaveBeenCalledWith("app-1", {
    expected_version: 7, season: "fall", year: 2028,
  }));
});

test("test_conflict_message_clears_on_next_edit", async () => {
  vi.mocked(updateApplication).mockRejectedValue(new ApiError(409, "Stale version"));
  const { cells } = renderGrid();
  fireEvent.click(within(cells[1]).getByRole("button"));
  const editor = within(cells[1]).getByRole("textbox", { name: "Role" });
  fireEvent.change(editor, { target: { value: "Platform Engineer" } });
  fireEvent.keyDown(editor, { key: "Enter" });
  expect(await screen.findByRole("alert")).toHaveTextContent("Changed elsewhere. Latest loaded; press Enter to save your edit again");

  expect(editor).toHaveValue("Platform Engineer");
  fireEvent.keyDown(editor, { key: "Escape" });
  fireEvent.click(within(cells[1]).getByRole("button"));
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
});

test("disables the busy editor and ignores Escape until Enter save settles", async () => {
  let finish!: (saved: typeof application) => void;
  vi.mocked(updateApplication).mockImplementation(() => new Promise((resolve) => { finish = resolve; }));
  const { cells } = renderGrid();
  fireEvent.click(within(cells[1]).getByRole("button"));
  const editor = within(cells[1]).getByRole("textbox", { name: "Role" });
  fireEvent.change(editor, { target: { value: "Platform Engineer" } });
  fireEvent.keyDown(editor, { key: "Enter" });
  expect(editor).toBeDisabled();
  expect(editor).toHaveAttribute("aria-busy", "true");
  fireEvent.keyDown(editor, { key: "Escape" });
  expect(editor).toBeInTheDocument();
  await act(async () => { finish(makeApplication({ role: "Platform Engineer", version: 8 })); });
  expect(within(cells[1]).queryByRole("textbox")).not.toBeInTheDocument();
});

test("serializes Company and Role saves using the first response version", async () => {
  let finish!: (saved: typeof application) => void;
  vi.mocked(updateApplication)
    .mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }))
    .mockResolvedValueOnce(makeApplication({ company: "New company", role: "New role", version: 9 }));
  const { cells } = renderGrid();
  fireEvent.click(within(cells[0]).getByRole("button", { name: /^Edit Company:/ }));
  const company = within(cells[0]).getByRole("textbox", { name: "Company" });
  fireEvent.change(company, { target: { value: "New company" } });
  fireEvent.keyDown(company, { key: "Tab" });
  fireEvent.click(within(cells[1]).getByRole("button"));
  const role = within(cells[1]).getByRole("textbox", { name: "Role" });
  fireEvent.change(role, { target: { value: "New role" } });
  fireEvent.keyDown(role, { key: "Enter" });
  expect(updateApplication).toHaveBeenCalledTimes(1);
  await act(async () => { finish(makeApplication({ company: "New company", version: 8 })); });
  await waitFor(() => expect(updateApplication).toHaveBeenNthCalledWith(2, "app-1", {
    expected_version: 8, role: "New role",
  }));
});

test.each([409, 422, 503])("keeps the draft and error open after a %i save failure", async (status) => {
  vi.mocked(updateApplication).mockRejectedValue(new ApiError(status, "Save rejected"));
  const onSaveError = vi.fn();
  const { cells } = renderGrid(application, onSaveError);
  fireEvent.click(within(cells[1]).getByRole("button"));
  const editor = within(cells[1]).getByRole("textbox", { name: "Role" });
  fireEvent.change(editor, { target: { value: "Draft role" } });
  fireEvent.keyDown(editor, { key: "Enter" });
  await waitFor(() => expect(onSaveError).toHaveBeenCalledOnce());
  // The sheet owns the visible message; the cell does not repeat it.
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  expect(editor).toBeInTheDocument();
  expect(editor).toHaveValue("Draft role");
  expect(editor).toBeEnabled();
});

test.each([0, 1])("inline text cell %i limits pasted input to 200 characters", (index) => {
  const { cells } = renderGrid();
  fireEvent.click(within(cells[index]).getByRole("button", { name: index === 0 ? /^Edit Company:/ : /^Edit Role:/ }));
  expect(within(cells[index]).getByRole("textbox")).toHaveAttribute("maxlength", "200");
});

test("after a conflict the open draft saves against the reloaded version", async () => {
  vi.mocked(updateApplication)
    .mockRejectedValueOnce(new ApiError(409, "Stale version"))
    .mockResolvedValueOnce(makeApplication({ role: "Platform Engineer", version: 9 }));
  const { cells, rerenderRow } = renderGrid();
  fireEvent.click(within(cells[1]).getByRole("button"));
  const editor = within(cells[1]).getByRole("textbox", { name: "Role" });
  fireEvent.change(editor, { target: { value: "Platform Engineer" } });
  fireEvent.keyDown(editor, { key: "Enter" });
  expect(await screen.findByRole("alert")).toHaveTextContent("Changed elsewhere");
  rerenderRow(makeApplication({ company: "Acme Corp", version: 8 }));
  await waitFor(() => expect(editor).not.toBeDisabled());
  fireEvent.keyDown(editor, { key: "Enter" });
  await waitFor(() => expect(updateApplication).toHaveBeenLastCalledWith("app-1", {
    expected_version: 8,
    role: "Platform Engineer",
  }));
});
