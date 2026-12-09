import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { ApiError, listAiChanges, listApplicationEvents, resolveReview, undoAiChange, updateApplication } from "../api/client";
import type { AiChange, Application, ApplicationEvent, ReviewItem } from "../api/types";
import { makeApplication } from "../test/fixtures";
import { Sheet } from "./Sheet";

vi.mock("../api/client", async (importOriginal) => ({
  ...await importOriginal<typeof import("../api/client")>(),
  listAiChanges: vi.fn(), listApplicationEvents: vi.fn(), resolveReview: vi.fn(), undoAiChange: vi.fn(), updateApplication: vi.fn(),
}));

const acme = makeApplication({ application_id: "app-1", company: "Acme", role: "Engineer", status: "interviewing", season: null, version: 2 });
const globex = makeApplication({ application_id: "app-2", company: "Globex", role: "Analyst", status: "applied" });

const created: ApplicationEvent = {
  event_id: "e1", application_id: "app-1", event_type: "created", origin: "user", occurred_at: "2026-09-20T12:00:00+00:00",
  changes: { company: { before: null, after: "Acme" }, status: { before: null, after: "applied" }, season: { before: null, after: null } },
};
const aiChange: AiChange = {
  message_id: "msg-1", received_at: "2026-09-22T12:00:00Z", action: "updated", reason: "ai_update",
  application_id: "app-1", changes: { status: { before: "applied", after: "interviewing" } },
  subject: "Synthetic update", sender: "sender@example.test", source_url: null, undone_at: null,
};
const aiEvent: ApplicationEvent = {
  event_id: "gmail#msg-1", application_id: "app-1", event_type: "updated", origin: "ai", occurred_at: "2026-09-22T12:00:00+00:00",
  changes: aiChange.changes, source_message_id: "msg-1", thread_id: "thread-1",
};
const rulesEvent: ApplicationEvent = { ...aiEvent, event_id: "gmail#msg-0", origin: "rules", source_message_id: "msg-0", thread_id: null };

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-10-01T12:00:00Z") });
  vi.mocked(listAiChanges).mockResolvedValue({ items: [], next_cursor: null });
  vi.mocked(listApplicationEvents).mockImplementation(async (id) => id === "app-1" ? [created, aiEvent] : []);
});

afterEach(() => {
  vi.resetAllMocks();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

function inspector() {
  return screen.getByRole("complementary", { name: /Acme/ });
}

function openFromMenu(name = "Acme · Engineer") {
  fireEvent.click(screen.getByRole("button", { name: `Row actions for ${name}` }));
  fireEvent.click(screen.getByRole("button", { name: "Details and history" }));
}

function entryFor(text: RegExp) {
  return within(inspector()).getAllByRole("listitem").find((item) => item.matches("li.inspector-event") && text.test(item.textContent ?? ""))!;
}

/** A sheet whose reload swaps in the given rows, like the app does after a fetch. */
function ReloadingSheet({ initial, reloaded, onReload = vi.fn(), reviews = [] }: { initial: Application[]; reloaded: Application[]; onReload?: () => void; reviews?: ReviewItem[] }) {
  const [applications, setApplications] = useState(initial);
  return <Sheet applications={applications} reviews={reviews} mode="live" onReload={async () => { onReload(); setApplications(reloaded); }} />;
}

test("the row actions menu opens the inspector beside the grid, with focus inside it", async () => {
  render(<Sheet applications={[acme, globex]} reviews={[]} onReload={vi.fn()} mode="live" />);
  openFromMenu();

  const panel = inspector();
  expect(screen.getByRole("table")).toBeInTheDocument();
  expect(screen.getByRole("table").contains(panel)).toBe(false);
  expect(panel).toContainElement(document.activeElement as HTMLElement);
  expect(within(panel).getByRole("heading", { level: 2, name: "Acme" })).toBeInTheDocument();
  // Editable fields use the cells' editors; a missing value stays Unknown.
  expect(within(panel).getByRole("button", { name: /^Edit Cycle: 2027 \(season unknown\)/ })).toBeInTheDocument();
  expect(within(panel).getByRole("button", { name: /^Edit Status: Interviewing/ })).toBeInTheDocument();
  expect(within(panel).getByRole("button", { name: /^Edit Applied:/ })).toBeInTheDocument();
});

test("the inspector edits the interview round and names a known round on the status chip", async () => {
  const rounded = { ...acme, interview_round: 2 };
  vi.mocked(updateApplication).mockResolvedValue({ ...rounded, interview_round: 3, version: 3 });
  const roundEvent: ApplicationEvent = {
    event_id: "e2", application_id: "app-1", event_type: "updated", origin: "user", occurred_at: "2026-09-25T12:00:00+00:00",
    changes: { interview_round: { before: null, after: 2 } },
  };
  vi.mocked(listApplicationEvents).mockResolvedValue([created, roundEvent]);
  render(<Sheet applications={[rounded]} reviews={[]} onReload={vi.fn()} mode="live" />);
  openFromMenu();

  const panel = inspector();
  expect(panel.querySelector(".inspector-head .status-chip")).toHaveTextContent("Interview · round 2");
  const timeline = await within(panel).findByRole("list", { name: "History" });
  await waitFor(() => expect(timeline).toHaveTextContent("Interview round: Unknown → 2"));
  fireEvent.click(within(panel).getByRole("button", { name: /^Edit Interview round: 2/ }));
  const editor = within(panel).getByRole("spinbutton", { name: "Interview round" });
  fireEvent.change(editor, { target: { value: "3" } });
  fireEvent.keyDown(editor, { key: "Enter" });
  await waitFor(() => expect(updateApplication).toHaveBeenCalledWith("app-1", { expected_version: 2, interview_round: 3 }));
});

test("the timeline lists events newest first with origin badges, before → after, and Open email", async () => {
  vi.mocked(listApplicationEvents).mockResolvedValue([created, rulesEvent, aiEvent]);
  render(<Sheet applications={[acme]} reviews={[]} onReload={vi.fn()} mode="live" />);
  openFromMenu();

  const timeline = await within(inspector()).findByRole("list", { name: "History" });
  await waitFor(() => expect(within(timeline).getAllByText(/ by /)).toHaveLength(3));
  const entries = Array.from(timeline.querySelectorAll("li.inspector-event"));
  expect(entries.map((entry) => entry.querySelector(".inspector-badge")?.textContent)).toEqual(["AI", "Rules", "You"]);
  expect(entries[0]).toHaveTextContent("Updated by AI");
  expect(entries[0]).toHaveTextContent("Status: Applied → Interviewing");
  expect(within(entries[0] as HTMLElement).getByRole("link", { name: "Open email" })).toHaveAttribute("href", "https://mail.google.com/mail/u/0/#all/thread-1");
  expect(entries[1]).toHaveTextContent("Updated by email rules");
  expect(entries[1]).toHaveTextContent("Linked to email");
  expect(entries[2]).toHaveTextContent("Created by you");
  expect(entries[2]).toHaveTextContent("Company: Acme");
  // A field that stayed empty on creation isn't listed.
  expect(entries[2]).not.toHaveTextContent("Season");
  expect(within(inspector()).getByText("3 events")).toBeInTheDocument();
  expect(within(inspector()).getByText("Added by you")).toBeInTheDocument();
});

test("shows explicit merge choices in history", async () => {
  vi.mocked(listApplicationEvents).mockResolvedValue([{
    event_id: "merge-1", application_id: "app-1", event_type: "merged", origin: "user",
    occurred_at: "2026-09-22T12:00:00+00:00", changes: {},
    merged_application_id: "app-3", merge_resolutions: { status: "keep" },
  }]);
  render(<Sheet applications={[acme]} reviews={[]} onReload={vi.fn()} mode="live" />);
  openFromMenu();

  expect(await within(inspector()).findByText("Status: chose retained application")).toBeInTheDocument();
  expect(within(inspector()).getByText("Includes the duplicate application’s history.")).toBeInTheDocument();
});

test("Shift+Enter on the active row opens the inspector without adding controls to grid cells", async () => {
  render(<Sheet applications={[acme, globex]} reviews={[]} onReload={vi.fn()} mode="live" />);
  const company = screen.getByRole("button", { name: /^Edit Company: Globex/ });
  // The company cell's only control is its edit button (the old Open details button is gone).
  expect(within(company.closest("td")!).getAllByRole("button")).toEqual([company]);
  // The shortcut is announced on the grid's one Tab stop and on the row actions, and shown in the menu.
  expect(screen.getByRole("button", { name: /^Edit Company: Acme/ })).toHaveAttribute("aria-keyshortcuts", "Shift+Enter");
  expect(company).not.toHaveAttribute("aria-keyshortcuts");
  const actions = screen.getByRole("button", { name: "Row actions for Globex · Analyst" });
  expect(actions).toHaveAttribute("aria-keyshortcuts", "Shift+Enter");
  fireEvent.click(actions);
  expect(screen.getByRole("button", { name: "Details and history" })).toHaveTextContent("Details and history Shift+Enter");
  fireEvent.click(actions);
  moveFocusTo(company);
  expect(company).toHaveAttribute("aria-keyshortcuts", "Shift+Enter");
  fireEvent.keyDown(company, { key: "Enter", shiftKey: true });

  const panel = screen.getByRole("complementary", { name: /Globex/ });
  expect(panel).toContainElement(document.activeElement as HTMLElement);
  // Shift+Enter opened the panel rather than the cell editor.
  expect(screen.queryByRole("textbox", { name: "Company" })).not.toBeInTheDocument();
});

test("Escape closes the inspector and returns focus to the row's actions control", async () => {
  render(<Sheet applications={[acme, globex]} reviews={[]} onReload={vi.fn()} mode="live" />);
  openFromMenu();
  fireEvent.keyDown(document.activeElement!, { key: "Escape" });

  expect(screen.queryByRole("complementary", { name: /Acme/ })).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Row actions for Acme · Engineer" })).toHaveFocus();
});

test("Escape in a field editor cancels the edit, not the panel; the close button closes it", async () => {
  render(<Sheet applications={[acme]} reviews={[]} onReload={vi.fn()} mode="live" />);
  openFromMenu();
  fireEvent.click(within(inspector()).getByRole("button", { name: /^Edit Role:/ }));
  const editor = within(inspector()).getByRole("textbox", { name: "Role" });
  fireEvent.keyDown(editor, { key: "Escape" });

  expect(within(inspector()).queryByRole("textbox", { name: "Role" })).not.toBeInTheDocument();
  fireEvent.click(within(inspector()).getByRole("button", { name: "Close inspector" }));
  expect(screen.queryByRole("complementary", { name: /Acme/ })).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Row actions for Acme · Engineer" })).toHaveFocus();
});

test("a field edit sends only that field with the row's version, and null stays null", async () => {
  const onReload = vi.fn();
  vi.mocked(updateApplication).mockResolvedValue({ ...acme, role: "Platform Engineer", version: 3 });
  render(<Sheet applications={[acme]} reviews={[]} onReload={onReload} mode="live" />);
  openFromMenu();

  fireEvent.click(within(inspector()).getByRole("button", { name: /^Edit Role:/ }));
  const editor = within(inspector()).getByRole("textbox", { name: "Role" });
  fireEvent.change(editor, { target: { value: "Platform Engineer" } });
  fireEvent.keyDown(editor, { key: "Enter" });

  await waitFor(() => expect(updateApplication).toHaveBeenCalledWith("app-1", { expected_version: 2, role: "Platform Engineer" }));
  await waitFor(() => expect(onReload).toHaveBeenCalled());
  expect(vi.mocked(updateApplication).mock.calls[0][1]).not.toHaveProperty("season");
});

test("a stale field edit shows the cells' conflict copy and keeps the draft", async () => {
  vi.mocked(updateApplication).mockRejectedValue(new ApiError(409, "Application version is stale"));
  render(<Sheet applications={[acme]} reviews={[]} onReload={vi.fn()} mode="live" />);
  openFromMenu();

  fireEvent.click(within(inspector()).getByRole("button", { name: /^Edit Role:/ }));
  const editor = within(inspector()).getByRole("textbox", { name: "Role" });
  fireEvent.change(editor, { target: { value: "Platform Engineer" } });
  fireEvent.keyDown(editor, { key: "Enter" });

  expect(await screen.findByRole("alert")).toHaveTextContent("Couldn't save Role for Acme: Changed elsewhere. Latest loaded; press Enter to save your edit again");
  expect(within(inspector()).getByRole("textbox", { name: "Role" })).toHaveValue("Platform Engineer");
});

/** Moves focus the way a click or Tab does first in a browser, so an open editor blurs (and saves) before the click. */
function moveFocusTo(element: HTMLElement) {
  act(() => element.focus());
}

test("closing with an edit open saves it first, as leaving a cell does", async () => {
  const confirm = vi.spyOn(window, "confirm");
  const onReload = vi.fn();
  vi.mocked(updateApplication).mockResolvedValue({ ...acme, role: "Draft role", version: 3 });
  render(<Sheet applications={[acme]} reviews={[]} onReload={onReload} mode="live" />);
  openFromMenu();
  fireEvent.click(within(inspector()).getByRole("button", { name: /^Edit Role:/ }));
  fireEvent.change(within(inspector()).getByRole("textbox", { name: "Role" }), { target: { value: "Draft role" } });

  const close = within(inspector()).getByRole("button", { name: "Close inspector" });
  moveFocusTo(close);
  fireEvent.click(close);

  await waitFor(() => expect(updateApplication).toHaveBeenCalledWith("app-1", { expected_version: 2, role: "Draft role" }));
  // The panel closes once the save lands.
  await waitFor(() => expect(screen.queryByRole("complementary", { name: /Acme/ })).not.toBeInTheDocument());
  expect(confirm).not.toHaveBeenCalled();
  expect(onReload).toHaveBeenCalled();
});

test("switching rows with an edit open saves it first", async () => {
  const confirm = vi.spyOn(window, "confirm");
  vi.mocked(updateApplication).mockResolvedValue({ ...acme, role: "Draft role", version: 3 });
  render(<Sheet applications={[acme, globex]} reviews={[]} onReload={vi.fn()} mode="live" />);
  openFromMenu();
  fireEvent.click(within(inspector()).getByRole("button", { name: /^Edit Role:/ }));
  fireEvent.change(within(inspector()).getByRole("textbox", { name: "Role" }), { target: { value: "Draft role" } });

  const globexActions = screen.getByRole("button", { name: "Row actions for Globex · Analyst" });
  moveFocusTo(globexActions);
  fireEvent.click(globexActions);
  fireEvent.click(screen.getByRole("button", { name: "Details and history" }));

  await waitFor(() => expect(updateApplication).toHaveBeenCalledWith("app-1", { expected_version: 2, role: "Draft role" }));
  // The switch waits for the save to land.
  expect(await screen.findByRole("complementary", { name: /Globex/ })).toBeInTheDocument();
  expect(confirm).not.toHaveBeenCalled();
});

/** Opens the Cycle editor in the panel and types a year that can't be saved; focus then moves to Close. */
function typeInvalidYear() {
  fireEvent.click(within(inspector()).getByRole("button", { name: /^Edit Cycle:/ }));
  fireEvent.change(within(inspector()).getByRole("spinbutton", { name: "Year" }), { target: { value: "2027.5" } });
  const close = within(inspector()).getByRole("button", { name: "Close inspector" });
  moveFocusTo(close);
  return close;
}

test("a draft that can't be saved asks before closing: Cancel keeps it, OK discards it", async () => {
  const confirm = vi.spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValueOnce(true);
  render(<Sheet applications={[acme]} reviews={[]} onReload={vi.fn()} mode="live" />);
  openFromMenu();
  const close = typeInvalidYear();
  expect(within(inspector()).getByText("Year must be a whole number.")).toBeInTheDocument();

  fireEvent.click(close);
  expect(confirm).toHaveBeenLastCalledWith("Your change to Cycle can't be saved as typed. Discard it?");
  expect(within(inspector()).getByRole("spinbutton", { name: "Year" })).toHaveValue(2027.5);

  fireEvent.click(close);
  expect(confirm).toHaveBeenCalledTimes(2);
  expect(screen.queryByRole("complementary", { name: /Acme/ })).not.toBeInTheDocument();
  expect(updateApplication).not.toHaveBeenCalled();
});

test("a draft that can't be saved asks before switching rows", () => {
  const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
  render(<Sheet applications={[acme, globex]} reviews={[]} onReload={vi.fn()} mode="live" />);
  openFromMenu();
  typeInvalidYear();
  openFromMenu("Globex · Analyst");

  expect(confirm).toHaveBeenCalledTimes(1);
  expect(inspector()).toBeInTheDocument();
});

test("once the row is gone, its leftover draft no longer asks before closing", () => {
  const confirm = vi.spyOn(window, "confirm");
  const view = render(<Sheet applications={[acme, globex]} reviews={[]} onReload={vi.fn()} mode="live" />);
  openFromMenu();
  const close = typeInvalidYear();

  view.rerender(<Sheet applications={[globex]} reviews={[]} onReload={vi.fn()} mode="live" />);
  expect(within(inspector()).getByText("This row is no longer in your sheet.")).toBeInTheDocument();
  fireEvent.click(close);

  expect(confirm).not.toHaveBeenCalled();
  expect(screen.queryByRole("complementary")).not.toBeInTheDocument();
});

/** Opens the Role editor in the panel, types a valid draft, and moves focus to `target` (which saves it on blur). */
function typeRoleThenFocus(target: () => HTMLElement) {
  fireEvent.click(within(inspector()).getByRole("button", { name: /^Edit Role:/ }));
  fireEvent.change(within(inspector()).getByRole("textbox", { name: "Role" }), { target: { value: "Draft role" } });
  const element = target();
  moveFocusTo(element);
  return element;
}

function deferredSave() {
  let settle: { resolve: (value: Application) => void; reject: (error: unknown) => void } = { resolve: () => {}, reject: () => {} };
  vi.mocked(updateApplication).mockImplementationOnce(() => new Promise<Application>((resolve, reject) => { settle = { resolve, reject }; }));
  return () => settle;
}

test("closing while the blur save is in flight waits for it, then closes", async () => {
  const confirm = vi.spyOn(window, "confirm");
  const settle = deferredSave();
  render(<Sheet applications={[acme]} reviews={[]} onReload={vi.fn()} mode="live" />);
  openFromMenu();
  const close = typeRoleThenFocus(() => within(inspector()).getByRole("button", { name: "Close inspector" }));

  fireEvent.click(close);
  expect(updateApplication).toHaveBeenCalledWith("app-1", { expected_version: 2, role: "Draft role" });
  expect(inspector()).toBeInTheDocument();

  await act(async () => settle().resolve({ ...acme, role: "Draft role", version: 3 }));
  await waitFor(() => expect(screen.queryByRole("complementary", { name: /Acme/ })).not.toBeInTheDocument());
  expect(confirm).not.toHaveBeenCalled();
});

test("closing while the blur save fails keeps the draft and asks before discarding it", async () => {
  const confirm = vi.spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValueOnce(true);
  const settle = deferredSave();
  render(<Sheet applications={[acme]} reviews={[]} onReload={vi.fn()} mode="live" />);
  openFromMenu();
  const close = typeRoleThenFocus(() => within(inspector()).getByRole("button", { name: "Close inspector" }));

  fireEvent.click(close);
  await act(async () => settle().reject(new ApiError(500, "Server unavailable")));

  await waitFor(() => expect(confirm).toHaveBeenCalledWith("Your change to Role couldn't be saved. Discard it?"));
  expect(within(inspector()).getByRole("textbox", { name: "Role" })).toHaveValue("Draft role");
  expect(screen.getByRole("alert")).toHaveTextContent("Couldn't save Role for Acme: Server unavailable");

  // The failed draft stays protected on a later close too; OK discards it.
  fireEvent.click(close);
  expect(confirm).toHaveBeenCalledTimes(2);
  expect(screen.queryByRole("complementary", { name: /Acme/ })).not.toBeInTheDocument();
});

test("switching rows while the blur save conflicts stays on the row with the draft", async () => {
  const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
  const settle = deferredSave();
  render(<Sheet applications={[acme, globex]} reviews={[]} onReload={vi.fn()} mode="live" />);
  openFromMenu();
  const globexActions = typeRoleThenFocus(() => screen.getByRole("button", { name: "Row actions for Globex · Analyst" }));

  fireEvent.click(globexActions);
  fireEvent.click(screen.getByRole("button", { name: "Details and history" }));
  await act(async () => settle().reject(new ApiError(409, "Application version is stale")));

  await waitFor(() => expect(confirm).toHaveBeenCalledWith("Your change to Role couldn't be saved. Discard it?"));
  expect(inspector()).toBeInTheDocument();
  expect(screen.queryByRole("complementary", { name: /Globex/ })).not.toBeInTheDocument();
  expect(within(inspector()).getByRole("textbox", { name: "Role" })).toHaveValue("Draft role");
});

test("reopening the row while a close waits on its save keeps the panel open", async () => {
  const settle = deferredSave();
  render(<Sheet applications={[acme, globex]} reviews={[]} onReload={vi.fn()} mode="live" />);
  openFromMenu();
  const close = typeRoleThenFocus(() => within(inspector()).getByRole("button", { name: "Close inspector" }));

  fireEvent.click(close);
  openFromMenu();
  await act(async () => settle().resolve({ ...acme, role: "Draft role", version: 3 }));

  await waitFor(() => expect(within(inspector()).queryByRole("textbox", { name: "Role" })).not.toBeInTheDocument());
  expect(inspector()).toBeInTheDocument();
});

test("a failed draft asks before closing until a retry saves it", async () => {
  const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
  vi.mocked(updateApplication).mockRejectedValueOnce(new ApiError(500, "Server unavailable"));
  render(<Sheet applications={[acme]} reviews={[]} onReload={vi.fn()} mode="live" />);
  openFromMenu();
  fireEvent.click(within(inspector()).getByRole("button", { name: /^Edit Role:/ }));
  const editor = within(inspector()).getByRole("textbox", { name: "Role" });
  fireEvent.change(editor, { target: { value: "Draft role" } });
  fireEvent.keyDown(editor, { key: "Enter" });
  expect(await screen.findByRole("alert")).toHaveTextContent("Server unavailable");

  const close = within(inspector()).getByRole("button", { name: "Close inspector" });
  fireEvent.click(close);
  expect(confirm).toHaveBeenLastCalledWith("Your change to Role couldn't be saved. Discard it?");
  expect(within(inspector()).getByRole("textbox", { name: "Role" })).toHaveValue("Draft role");

  vi.mocked(updateApplication).mockResolvedValueOnce({ ...acme, role: "Draft role", version: 3 });
  fireEvent.keyDown(within(inspector()).getByRole("textbox", { name: "Role" }), { key: "Enter" });
  await waitFor(() => expect(within(inspector()).queryByRole("textbox", { name: "Role" })).not.toBeInTheDocument());
  fireEvent.click(within(inspector()).getByRole("button", { name: "Close inspector" }));

  expect(confirm).toHaveBeenCalledTimes(1);
  expect(screen.queryByRole("complementary", { name: /Acme/ })).not.toBeInTheDocument();
});

test("the inspector and its draft survive visiting another page", async () => {
  const view = render(<Sheet applications={[acme]} reviews={[]} onReload={vi.fn()} mode="live" />);
  openFromMenu();
  fireEvent.click(within(inspector()).getByRole("button", { name: /^Edit Role:/ }));
  fireEvent.change(within(inspector()).getByRole("textbox", { name: "Role" }), { target: { value: "Draft role" } });

  view.rerender(<Sheet applications={[acme]} reviews={[]} onReload={vi.fn()} mode="live" page={null} />);
  expect(screen.queryByRole("complementary")).not.toBeInTheDocument();
  view.rerender(<Sheet applications={[acme]} reviews={[]} onReload={vi.fn()} mode="live" />);
  expect(within(inspector()).getByRole("textbox", { name: "Role" })).toHaveValue("Draft role");
});

test("Undo is offered only next to an AI change that still holds, and reloads the grid at once", async () => {
  const onReload = vi.fn();
  const undone = { ...acme, status: "applied" as const, version: 3 };
  const other = makeApplication({ application_id: "app-2", company: "Globex", role: "Analyst", status: "applied" });
  vi.mocked(listAiChanges).mockResolvedValue({ items: [aiChange], next_cursor: null });
  vi.mocked(listApplicationEvents).mockResolvedValue([created, rulesEvent, aiEvent]);
  vi.mocked(undoAiChange).mockResolvedValue({ undone: true });
  render(<ReloadingSheet initial={[acme, other]} reloaded={[undone, other]} onReload={onReload} />);
  expect(screen.getByText("Active pipeline")).toBeInTheDocument();
  openFromMenu();

  const undo = await within(inspector()).findByRole("button", { name: "Undo" });
  expect(within(inspector()).getAllByRole("button", { name: "Undo" })).toHaveLength(1);
  expect(entryFor(/Updated by AI/)).toContainElement(undo);
  expect(undo).toHaveAccessibleDescription(/^Updated by AI/);
  const loads = vi.mocked(listApplicationEvents).mock.calls.length;
  fireEvent.click(undo);

  await waitFor(() => expect(undoAiChange).toHaveBeenCalledWith("msg-1"));
  // The grid reloads straight away (the row leaves the Active pipeline); the panel stays open and refreshes.
  await waitFor(() => expect(onReload).toHaveBeenCalledTimes(1));
  await waitFor(() => expect(screen.queryByText("Active pipeline")).not.toBeInTheDocument());
  expect(inspector()).toBeInTheDocument();
  await waitFor(() => expect(vi.mocked(listApplicationEvents).mock.calls.length).toBeGreaterThan(loads));
  await waitFor(() => expect(within(inspector()).queryByRole("button", { name: "Undo" })).not.toBeInTheDocument());
  // The Undo button is gone, so focus moves to the outcome rather than dropping to the page.
  expect(within(inspector()).getByRole("status")).toHaveTextContent("Undid the AI change: Status back to Applied.");
  expect(within(inspector()).getByRole("status")).toHaveFocus();
});

test("no Undo for an undone AI change or an AI value changed since", async () => {
  vi.mocked(listAiChanges).mockResolvedValue({ items: [{ ...aiChange, undone_at: "2026-09-23T12:00:00Z" }], next_cursor: null });
  const view = render(<Sheet applications={[acme]} reviews={[]} onReload={vi.fn()} mode="live" />);
  openFromMenu();
  await within(inspector()).findByText("Updated by AI", { exact: false });
  await waitFor(() => expect(listAiChanges).toHaveBeenCalled());
  expect(within(inspector()).queryByRole("button", { name: "Undo" })).not.toBeInTheDocument();
  view.unmount();

  vi.mocked(listAiChanges).mockResolvedValue({ items: [aiChange], next_cursor: null });
  render(<Sheet applications={[{ ...acme, status: "offer", version: 3 }]} reviews={[]} onReload={vi.fn()} mode="live" />);
  openFromMenu();
  await within(inspector()).findByText("Updated by AI", { exact: false });
  await waitFor(() => expect(listAiChanges).toHaveBeenCalledTimes(2));
  expect(within(inspector()).queryByRole("button", { name: "Undo" })).not.toBeInTheDocument();
});

test("a failed Undo keeps the undo failure copy", async () => {
  vi.mocked(listAiChanges).mockResolvedValue({ items: [aiChange], next_cursor: null });
  vi.mocked(undoAiChange).mockRejectedValue(new ApiError(409, "changed_since"));
  render(<Sheet applications={[acme]} reviews={[]} onReload={vi.fn()} mode="live" />);
  openFromMenu();

  fireEvent.click(await within(inspector()).findByRole("button", { name: "Undo" }));
  expect(await within(entryFor(/Updated by AI/)).findByRole("alert")).toHaveTextContent("This cell changed after the AI set it.");
});

test("undoing a row the AI created closes the inspector and focuses the grid's Tab stop", async () => {
  const createdByAi: AiChange = { ...aiChange, action: "created", changes: { company: { before: null, after: "Acme" } } };
  const fresh = { ...acme, version: 1 };
  vi.mocked(listAiChanges).mockResolvedValue({ items: [createdByAi], next_cursor: null });
  vi.mocked(listApplicationEvents).mockResolvedValue([{ ...created, event_id: "gmail#msg-1", origin: "ai", source_message_id: "msg-1" }]);
  vi.mocked(undoAiChange).mockResolvedValue({ undone: true });
  const onReload = vi.fn();
  render(<ReloadingSheet initial={[fresh, globex]} reloaded={[globex]} onReload={onReload} />);
  openFromMenu();

  fireEvent.click(await within(inspector()).findByRole("button", { name: "Undo" }));
  await waitFor(() => expect(onReload).toHaveBeenCalledTimes(1));
  await waitFor(() => expect(screen.queryByRole("complementary")).not.toBeInTheDocument());
  expect(screen.getByRole("table")).toContainElement(document.activeElement as HTMLElement);
  expect(document.activeElement).toHaveAttribute("tabindex", "0");
});

test("a row that a filter hides stays in the inspector with a note", async () => {
  render(<Sheet applications={[acme, globex]} reviews={[]} onReload={vi.fn()} mode="live" />);
  openFromMenu();
  fireEvent.change(screen.getByLabelText("Search"), { target: { value: "globex" } });

  expect(inspector()).toBeInTheDocument();
  expect(within(inspector()).getByText("Your filters hide this row in the grid.")).toBeInTheDocument();
  fireEvent.keyDown(within(inspector()).getByRole("button", { name: "Close inspector" }), { key: "Escape" });
  // The row isn't in the grid, so focus goes to the grid's Tab stop.
  expect(screen.getByRole("table")).toContainElement(document.activeElement as HTMLElement);
  expect(document.activeElement).toHaveAttribute("tabindex", "0");
});

test("a row deleted while inspected keeps the panel open with a note", async () => {
  render(<ReloadingSheet initial={[acme, globex]} reloaded={[globex]} />);
  vi.spyOn(window, "confirm").mockReturnValue(true);
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, status: 204 }));
  try {
    openFromMenu();
    fireEvent.click(screen.getByRole("button", { name: "Row actions for Acme · Engineer" }));
    fireEvent.click(screen.getByRole("button", { name: "Delete row" }));

    expect(await within(inspector()).findByText("This row is no longer in your sheet.")).toBeInTheDocument();
    expect(within(inspector()).queryByRole("button", { name: /^Edit / })).not.toBeInTheDocument();
  } finally {
    vi.unstubAllGlobals();
  }
});

test("a pending review for the row shows inline with its resolution buttons", async () => {
  const review: ReviewItem = {
    message_id: "review-1", reason: "ambiguous_application", evidence: "Synthetic interview note",
    received_at: null, thread_id: null, source_url: null, subject: null, sender: null,
    application_id: "app-1", proposed_status: "offer", proposed_season: null, proposed_year: null, review_version: 4,
  };
  const elsewhere: ReviewItem = { ...review, message_id: "review-2", application_id: "app-2", evidence: "Other row" };
  const unparsed: ReviewItem = { ...review, message_id: "review-3", reason: "unparseable_message", evidence: "Unreadable" };
  vi.mocked(resolveReview).mockRejectedValue(new ApiError(409, "Review changed"));
  const onReload = vi.fn();
  render(<ReloadingSheet initial={[acme, globex]} reloaded={[acme, globex]} reviews={[review, elsewhere, unparsed]} onReload={onReload} />);
  openFromMenu();

  const panel = inspector();
  expect(within(panel).getByText("Synthetic interview note")).toBeInTheDocument();
  expect(within(panel).queryByText("Other row")).not.toBeInTheDocument();
  expect(within(panel).queryByText("Unreadable")).not.toBeInTheDocument();
  fireEvent.click(within(panel).getByRole("button", { name: "Yes, set Offer" }));

  await waitFor(() => expect(resolveReview).toHaveBeenCalledWith("review-1", { action: "accept", expected_version: 2, expected_review_version: 4 }));
  expect(await within(panel).findByRole("alert")).toHaveTextContent("The review or application changed. The latest data is loaded.");
  expect(onReload).toHaveBeenCalled();
});

test("a resolved review leaves the panel at once, even while the reload that follows is slow; the notice stays", async () => {
  const review: ReviewItem = {
    message_id: "review-1", reason: "ambiguous_application", evidence: "Synthetic interview note",
    received_at: null, thread_id: null, source_url: null, subject: null, sender: null,
    application_id: "app-1", proposed_status: "offer", proposed_season: null, proposed_year: null, review_version: 4,
  };
  vi.mocked(resolveReview).mockResolvedValue(undefined as never);
  // The reload never finishes: the review prop still lists the review, as on a slow connection.
  render(<Sheet applications={[acme, globex]} reviews={[review]} onReload={() => new Promise<void>(() => undefined)} mode="live" />);
  openFromMenu();
  const panel = inspector();
  fireEvent.click(within(panel).getByRole("button", { name: "Dismiss" }));
  expect(await within(panel).findByText("Dismissed. Your sheet was not changed.")).toHaveFocus();
  await waitFor(() => expect(within(panel).queryByText("Synthetic interview note")).not.toBeInTheDocument());
  expect(within(panel).queryByRole("button", { name: "Dismiss" })).not.toBeInTheDocument();
  expect(within(panel).getByText("Dismissed. Your sheet was not changed.")).toBeInTheDocument();
});

test("a review whose resolution failed stays on the panel", async () => {
  const review: ReviewItem = {
    message_id: "review-1", reason: "ambiguous_application", evidence: "Synthetic interview note",
    received_at: null, thread_id: null, source_url: null, subject: null, sender: null,
    application_id: "app-1", proposed_status: "offer", proposed_season: null, proposed_year: null, review_version: 4,
  };
  vi.mocked(resolveReview).mockRejectedValue(new ApiError(500, "Server error"));
  render(<Sheet applications={[acme, globex]} reviews={[review]} onReload={vi.fn()} mode="live" />);
  openFromMenu();
  fireEvent.click(within(inspector()).getByRole("button", { name: "Dismiss" }));
  expect(await within(inspector()).findByRole("alert")).toHaveTextContent("Server error");
  expect(within(inspector()).getByText("Synthetic interview note")).toBeInTheDocument();
});

test("Merge stays reachable from the inspector", async () => {
  render(<Sheet applications={[acme, globex]} reviews={[]} onReload={vi.fn()} mode="live" />);
  openFromMenu();
  fireEvent.click(within(inspector()).getByRole("button", { name: "Merge with another row" }));

  expect(within(inspector()).getByRole("heading", { name: "Merge duplicate" })).toBeInTheDocument();
  fireEvent.change(within(inspector()).getByRole("searchbox", { name: "Find the duplicate row" }), { target: { value: "analyst" } });
  expect(within(inspector()).getByRole("button", { name: "Choose Globex · Analyst as the duplicate" })).toBeInTheDocument();
});

test("Escape in a pending review's form cancels that form only; the panel stays open with focus on the card", async () => {
  const review: ReviewItem = {
    message_id: "review-1", reason: "ambiguous_application", evidence: "Synthetic interview note",
    received_at: null, thread_id: null, source_url: null, subject: null, sender: null,
    application_id: "app-1", proposed_status: "offer", proposed_season: null, proposed_year: null, review_version: 4,
  };
  render(<Sheet applications={[acme, globex]} reviews={[review]} onReload={vi.fn()} mode="live" />);
  openFromMenu();
  fireEvent.click(within(inspector()).getByRole("button", { name: "Edit first" }));
  const role = within(inspector()).getByRole("textbox", { name: "Role" });
  fireEvent.change(role, { target: { value: "Typed in the review form" } });
  fireEvent.keyDown(role, { key: "Escape" });

  expect(inspector()).toBeInTheDocument();
  expect(within(inspector()).queryByRole("button", { name: "Save review changes" })).not.toBeInTheDocument();
  expect(document.activeElement).toHaveClass("triage-card");
  expect(inspector()).toContainElement(document.activeElement as HTMLElement);
});

test("Escape in the merge form closes the merge form only and returns focus to Merge", () => {
  render(<Sheet applications={[acme, globex]} reviews={[]} onReload={vi.fn()} mode="live" />);
  openFromMenu();
  fireEvent.click(within(inspector()).getByRole("button", { name: "Merge with another row" }));
  // Task 8.2: opening the form moves focus into it (its row search).
  const search = within(inspector()).getByRole("searchbox", { name: "Find the duplicate row" });
  expect(search).toHaveFocus();
  fireEvent.keyDown(search, { key: "Escape" });

  expect(inspector()).toBeInTheDocument();
  expect(within(inspector()).queryByRole("heading", { name: "Merge duplicate" })).not.toBeInTheDocument();
  expect(within(inspector()).getByRole("button", { name: "Merge with another row" })).toHaveFocus();
});

test("a grid edit and an inspector edit to the same row are sent one after the other, the second with the new version", async () => {
  let finishFirst: (saved: Application) => void = () => {};
  vi.mocked(updateApplication)
    .mockImplementationOnce(() => new Promise((resolve) => { finishFirst = resolve; }))
    .mockResolvedValueOnce({ ...acme, role: "Grid role", company: "Inspector Co", version: 4 });
  render(<Sheet applications={[acme, globex]} reviews={[]} onReload={vi.fn()} mode="live" />);
  openFromMenu();

  const grid = within(screen.getByRole("table"));
  fireEvent.click(grid.getByRole("button", { name: /^Edit Role: .*Acme/ }));
  const gridEditor = grid.getByRole("textbox", { name: "Role" });
  fireEvent.change(gridEditor, { target: { value: "Grid role" } });
  fireEvent.keyDown(gridEditor, { key: "Enter" });
  await waitFor(() => expect(updateApplication).toHaveBeenCalledTimes(1));

  fireEvent.click(within(inspector()).getByRole("button", { name: /^Edit Company:/ }));
  const panelEditor = within(inspector()).getByRole("textbox", { name: "Company" });
  fireEvent.change(panelEditor, { target: { value: "Inspector Co" } });
  fireEvent.keyDown(panelEditor, { key: "Enter" });
  await act(async () => {});
  expect(updateApplication).toHaveBeenCalledTimes(1);

  await act(async () => finishFirst({ ...acme, role: "Grid role", version: 3 }));
  await waitFor(() => expect(updateApplication).toHaveBeenCalledTimes(2));
  expect(vi.mocked(updateApplication).mock.calls).toEqual([
    ["app-1", { expected_version: 2, role: "Grid role" }],
    ["app-1", { expected_version: 3, company: "Inspector Co" }],
  ]);
});

test("Escape cancels only the card whose action is open; on another card it closes the panel as usual", () => {
  const first: ReviewItem = {
    message_id: "review-1", reason: "ambiguous_application", evidence: "First synthetic note",
    received_at: null, thread_id: null, source_url: null, subject: null, sender: null,
    application_id: "app-1", proposed_status: "offer", proposed_season: null, proposed_year: null, review_version: 4,
  };
  const second: ReviewItem = { ...first, message_id: "review-2", evidence: "Second synthetic note" };
  render(<Sheet applications={[acme, globex]} reviews={[first, second]} onReload={vi.fn()} mode="live" />);
  openFromMenu();
  const [firstCard, secondCard] = within(inspector()).getAllByRole("article");
  fireEvent.click(within(firstCard).getByRole("button", { name: "Edit first" }));
  expect(within(firstCard).getByRole("button", { name: "Save review changes" })).toBeInTheDocument();

  fireEvent.keyDown(within(secondCard).getByRole("button", { name: "Edit first" }), { key: "Escape" });
  expect(screen.queryByRole("complementary", { name: /Acme/ })).not.toBeInTheDocument();
});

test("the inspector header labels the cycle beside the status chip (Task 8.2)", () => {
  const summer = makeApplication({ application_id: "app-3", company: "Quarry Labs", role: "Intern", season: "summer", year: 2027 });
  const unknown = makeApplication({ application_id: "app-4", company: "Cobalt Ridge", role: "Intern", season: null, year: null });
  render(<Sheet applications={[acme, summer, unknown]} reviews={[]} onReload={vi.fn()} mode="live" />);
  const cycle = () => document.querySelector(".inspector-head .inspector-cycle");
  openFromMenu();
  expect(cycle()).toHaveTextContent(/^Cycle: 2027 \(season unknown\)$/);
  openFromMenu("Quarry Labs · Intern");
  expect(cycle()).toHaveTextContent(/^Cycle: Summer 2027$/);
  openFromMenu("Cobalt Ridge · Intern");
  expect(cycle()).toHaveTextContent(/^Cycle unknown$/);
});
