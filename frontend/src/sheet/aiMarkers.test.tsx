import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { ApiError, listAiChanges, listApplicationEvents, getApplication, undoAiChange } from "../api/client";
import type { Application, ApplicationEvent } from "../api/types";
import { makeApplication } from "../test/fixtures";
import { Sheet } from "./Sheet";

vi.mock("../api/client", async (importOriginal) => ({
  ...await importOriginal<typeof import("../api/client")>(),
  listAiChanges: vi.fn(), undoAiChange: vi.fn(), listApplicationEvents: vi.fn(), getApplication: vi.fn(),
}));

const application = makeApplication({ application_id: "app-1", company: "Acme", status: "interviewing" });
const older = {
  message_id: "old", received_at: "2026-10-20T12:00:00Z", action: "updated" as const,
  reason: "ai_update", application_id: "app-1", changes: { status: { before: "applied", after: "oa_received" } },
  subject: "Synthetic update", sender: "sender@example.test", source_url: "https://mail.google.com/mail/u/0/#all/old", undone_at: null,
};
const latest = {
  ...older, message_id: "new", received_at: "2026-10-21T12:00:00Z",
  changes: { status: { before: "oa_received", after: "interviewing" } },
  source_url: "https://mail.google.com/mail/u/0/#all/new",
};
const LEGEND = "Changed by AI in the last 7 days";

beforeEach(() => {
  // Two days after the latest change.
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-10-23T12:00:00Z") });
});

afterEach(() => {
  vi.resetAllMocks();
  vi.useRealTimers();
});

function cellFor(field: string) {
  return screen.getByRole("button", { name: new RegExp(`^Edit ${field}:`) }).closest("td")!;
}

function renderSheet(applications = [application]) {
  render(<Sheet applications={applications} reviews={[]} onReload={vi.fn()} mode="live" />);
}

test("a cell the AI changed in the last 7 days is tinted and described by the legend, with no marker controls", async () => {
  vi.mocked(listAiChanges).mockResolvedValue({ items: [latest, older], next_cursor: null });
  renderSheet();

  await waitFor(() => expect(cellFor("Status")).toHaveAttribute("data-recent-change", "ai"));
  expect(cellFor("Company")).not.toHaveAttribute("data-recent-change");
  const edit = screen.getByRole("button", { name: /^Edit Status:/ });
  expect(edit).toHaveAccessibleDescription(LEGEND);
  expect(screen.getByRole("button", { name: /^Edit Company:/ })).not.toHaveAccessibleDescription(LEGEND);
  expect(screen.getByText(LEGEND)).toBeVisible();
  // The tint replaces the triangle marker: the cell's only control is its edit button.
  expect(within(cellFor("Status")).getAllByRole("button")).toEqual([edit]);
  expect(within(cellFor("Status")).queryByRole("link")).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: /AI change for/ })).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Undo" })).not.toBeInTheDocument();
});

test("an AI change older than 7 days is not tinted", async () => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-10-28T12:00:01Z") });
  vi.mocked(listAiChanges).mockResolvedValue({ items: [latest], next_cursor: null });
  renderSheet();

  await waitFor(() => expect(listAiChanges).toHaveBeenCalled());
  expect(cellFor("Status")).not.toHaveAttribute("data-recent-change");
});

test("an undone AI change is not tinted", async () => {
  vi.mocked(listAiChanges).mockResolvedValue({ items: [{ ...latest, undone_at: "2026-10-22T12:00:00Z" }], next_cursor: null });
  renderSheet();

  await waitFor(() => expect(listAiChanges).toHaveBeenCalled());
  expect(cellFor("Status")).not.toHaveAttribute("data-recent-change");
});

test("a later hand edit to a different value removes the tint", async () => {
  vi.mocked(listAiChanges).mockResolvedValue({ items: [latest], next_cursor: null });
  renderSheet([makeApplication({ ...application, status: "offer", updated_at: "2026-10-22T12:00:00Z" })]);

  await waitFor(() => expect(listAiChanges).toHaveBeenCalled());
  expect(cellFor("Status")).not.toHaveAttribute("data-recent-change");
});

test("Cycle is tinted when the AI set its season or year", async () => {
  vi.mocked(listAiChanges).mockResolvedValue({ items: [{ ...latest, changes: { year: { before: null, after: 2027 } } }], next_cursor: null });
  renderSheet();

  await waitFor(() => expect(cellFor("Cycle")).toHaveAttribute("data-recent-change", "ai"));
  expect(cellFor("Status")).not.toHaveAttribute("data-recent-change");
});

test("Undo moved to the row history: the drawer undoes the AI change next to its entry", async () => {
  const aiEvent: ApplicationEvent = {
    event_id: "gmail#new", application_id: "app-1", event_type: "updated", origin: "ai",
    occurred_at: latest.received_at, changes: latest.changes, source_message_id: "new", thread_id: "thread-new",
  };
  vi.mocked(listAiChanges).mockResolvedValue({ items: [latest], next_cursor: null });
  vi.mocked(getApplication).mockResolvedValue(application);
  vi.mocked(listApplicationEvents).mockResolvedValue([aiEvent]);
  vi.mocked(undoAiChange).mockRejectedValue(new ApiError(409, "changed_since"));
  renderSheet();

  await waitFor(() => expect(cellFor("Status")).toHaveAttribute("data-recent-change", "ai"));
  fireEvent.click(screen.getByRole("button", { name: "Row actions for Acme · Software Engineer Intern" }));
  fireEvent.click(screen.getByRole("button", { name: "History" }));
  const drawer = await screen.findByRole("dialog", { name: "Application history" });
  const entry = (await within(drawer).findByText("Status: OA received → Interviewing")).closest("li.history-entry") as HTMLElement;
  fireEvent.click(within(entry).getByRole("button", { name: "Undo" }));
  await waitFor(() => expect(undoAiChange).toHaveBeenCalledWith("new"));
  expect(await within(drawer).findByRole("alert")).toHaveTextContent("This cell changed after the AI set it.");
});

test("created-row undo conflict names the row", async () => {
  vi.mocked(listAiChanges).mockResolvedValue({ items: [{ ...latest, action: "created" }], next_cursor: null });
  vi.mocked(undoAiChange).mockRejectedValue(new ApiError(409, "changed_since"));
  render(<Sheet applications={[application]} reviews={[]} onReload={vi.fn()} mode="live" page="change-log" />);
  fireEvent.click(await screen.findByRole("button", { name: "Undo" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("This row changed after the AI added it.");
});

const applyEvent = (changes: ApplicationEvent["changes"], type: ApplicationEvent["event_type"] = "updated"): ApplicationEvent => ({
  event_id: "gmail#move", application_id: "app-1", event_type: type, origin: "ai",
  occurred_at: "2026-10-22T12:00:00Z", changes, source_message_id: "move",
});

/** A sheet whose reload swaps in the given rows, like the app does after a fetch. */
function ReloadingSheet({ initial, reloaded, onReload }: { initial: Application[]; reloaded: Application[]; onReload: () => void }) {
  const [applications, setApplications] = useState(initial);
  return <Sheet applications={applications} reviews={[]} mode="live" onReload={async () => { onReload(); setApplications(reloaded); }} />;
}

async function openHistory(name: string) {
  fireEvent.click(screen.getByRole("button", { name: `Row actions for ${name}` }));
  fireEvent.click(screen.getByRole("button", { name: "History" }));
  return screen.findByRole("dialog", { name: "Application history" });
}

test("a drawer Undo that moves the row out of the Active pipeline keeps the drawer open and reloads the grid on close", async () => {
  const other = makeApplication({ application_id: "app-2", company: "Globex", status: "applied" });
  const change = { ...latest, message_id: "move", received_at: "2026-10-22T12:00:00Z", changes: { status: { before: "applied", after: "interviewing" } } };
  const undone = makeApplication({ ...application, status: "applied", version: 3 });
  vi.mocked(listAiChanges).mockResolvedValue({ items: [change], next_cursor: null });
  vi.mocked(getApplication).mockResolvedValueOnce(application).mockResolvedValue(undone);
  vi.mocked(listApplicationEvents).mockResolvedValue([applyEvent(change.changes)]);
  vi.mocked(undoAiChange).mockResolvedValue({ undone: true });
  const onReload = vi.fn();
  render(<ReloadingSheet initial={[application, other]} reloaded={[undone, other]} onReload={onReload} />);
  expect(screen.getByText("Active pipeline")).toBeInTheDocument();

  const drawer = await openHistory("Acme · Software Engineer Intern");
  fireEvent.click(await within(drawer).findByRole("button", { name: "Undo" }));
  await waitFor(() => expect(undoAiChange).toHaveBeenCalledWith("move"));
  // The drawer refreshes its own history at once; the grid waits, so the row (and its drawer) stays put.
  await waitFor(() => expect(within(drawer).queryByRole("button", { name: "Undo" })).not.toBeInTheDocument());
  expect(getApplication).toHaveBeenCalledTimes(2);
  expect(drawer).toBeInTheDocument();
  expect(drawer).toContainElement(document.activeElement as HTMLElement);
  expect(onReload).not.toHaveBeenCalled();

  const aiLoads = vi.mocked(listAiChanges).mock.calls.length;
  fireEvent.click(within(drawer).getByRole("button", { name: "Close" }));
  await waitFor(() => expect(onReload).toHaveBeenCalledTimes(1));
  await waitFor(() => expect(screen.queryByText("Active pipeline")).not.toBeInTheDocument());
  await waitFor(() => expect(vi.mocked(listAiChanges).mock.calls.length).toBeGreaterThan(aiLoads));
  await waitFor(() => expect(screen.getByRole("button", { name: "Row actions for Acme · Software Engineer Intern" })).toHaveFocus());
});

test("when the undone row leaves the grid, closing the drawer focuses the grid's Tab stop", async () => {
  const other = makeApplication({ application_id: "app-2", company: "Globex", status: "applied" });
  const created = { ...latest, message_id: "move", action: "created" as const, received_at: "2026-10-22T12:00:00Z", changes: { company: { before: null, after: "Acme" } } };
  vi.mocked(listAiChanges).mockResolvedValue({ items: [created], next_cursor: null });
  vi.mocked(getApplication).mockResolvedValue(application);
  vi.mocked(listApplicationEvents).mockResolvedValue([applyEvent(created.changes, "created")]);
  vi.mocked(undoAiChange).mockResolvedValue({ undone: true });
  const onReload = vi.fn();
  render(<ReloadingSheet initial={[application, other]} reloaded={[other]} onReload={onReload} />);

  const drawer = await openHistory("Acme · Software Engineer Intern");
  fireEvent.click(await within(drawer).findByRole("button", { name: "Undo" }));
  // Undoing a created row deletes it: the drawer closes itself, then the grid reloads.
  await waitFor(() => expect(onReload).toHaveBeenCalledTimes(1));
  await waitFor(() => expect(screen.queryByRole("button", { name: /Row actions for Acme/ })).not.toBeInTheDocument());
  await waitFor(() => expect(screen.getByRole("table")).toContainElement(document.activeElement as HTMLElement));
  expect(document.activeElement).toHaveAttribute("tabindex", "0");
});
