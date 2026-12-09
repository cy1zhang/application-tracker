import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { ApiError, listAiChanges, listApplicationEvents, listRecentChanges, undoAiChange } from "../api/client";
import type { ApplicationEvent, RecentChange } from "../api/types";
import { makeApplication } from "../test/fixtures";
import { aiChangeError } from "./aiMarkers";
import { Sheet } from "./Sheet";

vi.mock("../api/client", async (importOriginal) => ({
  ...await importOriginal<typeof import("../api/client")>(),
  listAiChanges: vi.fn(), listApplicationEvents: vi.fn(), listRecentChanges: vi.fn(), undoAiChange: vi.fn(),
}));

const application = makeApplication({ application_id: "app-1", company: "Acme", role: "Engineer", status: "interviewing" });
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
const byRules: RecentChange = {
  application_id: "app-1", field: "status", origin: "rules", changed_at: "2026-10-21T12:00:00Z", after: "interviewing", source_message_id: "m-rules",
};
const byAi: RecentChange = { ...byRules, field: "role", origin: "ai", after: "Engineer", source_message_id: "new" };
const LEGEND = "Changed by automation in the last 7 days";

beforeEach(() => {
  // Two days after the latest change.
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-10-23T12:00:00Z") });
  vi.mocked(listAiChanges).mockResolvedValue({ items: [], next_cursor: null });
  vi.mocked(listRecentChanges).mockResolvedValue([]);
});

afterEach(() => {
  vi.resetAllMocks();
  vi.useRealTimers();
});

function cellFor(field: string) {
  return within(screen.getByRole("table")).getByRole("button", { name: new RegExp(`^Edit ${field}:`) }).closest("td")!;
}

function renderSheet(applications = [application]) {
  return render(<Sheet applications={applications} reviews={[]} onReload={vi.fn()} mode="live" />);
}

test("cells rules or the AI changed in the last 7 days are tinted and described by the legend, with no extra controls", async () => {
  vi.mocked(listRecentChanges).mockResolvedValue([byRules, byAi]);
  renderSheet();

  await waitFor(() => expect(cellFor("Status")).toHaveAttribute("data-recent-change"));
  expect(cellFor("Role")).toHaveAttribute("data-recent-change");
  expect(cellFor("Company")).not.toHaveAttribute("data-recent-change");
  const edit = screen.getByRole("button", { name: /^Edit Status:/ });
  expect(edit).toHaveAccessibleDescription(LEGEND);
  expect(screen.getByRole("button", { name: /^Edit Role:/ })).toHaveAccessibleDescription(LEGEND);
  expect(screen.getByRole("button", { name: /^Edit Company:/ })).not.toHaveAccessibleDescription(LEGEND);
  expect(screen.getByText(LEGEND)).toBeVisible();
  // The tint is decoration: the cell's only control is its edit button, and the grid keeps one Tab stop.
  expect(within(cellFor("Status")).getAllByRole("button")).toEqual([edit]);
  expect(within(cellFor("Status")).queryByRole("link")).not.toBeInTheDocument();
  expect(screen.getByRole("table").querySelectorAll('[tabindex="0"]')).toHaveLength(1);
});

test("tints come from the recent changes alone, not from the AI change list", async () => {
  vi.mocked(listAiChanges).mockResolvedValue({ items: [latest, older], next_cursor: null });
  renderSheet();

  await waitFor(() => expect(listAiChanges).toHaveBeenCalled());
  await waitFor(() => expect(listRecentChanges).toHaveBeenCalled());
  expect(cellFor("Status")).not.toHaveAttribute("data-recent-change");
});

test("a change older than 7 days is not tinted", async () => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-10-28T12:00:01Z") });
  vi.mocked(listRecentChanges).mockResolvedValue([byRules]);
  renderSheet();

  await waitFor(() => expect(listRecentChanges).toHaveBeenCalled());
  expect(cellFor("Status")).not.toHaveAttribute("data-recent-change");
});

test("a later hand edit to a different value removes the tint", async () => {
  vi.mocked(listRecentChanges).mockResolvedValue([byRules]);
  renderSheet([makeApplication({ ...application, status: "offer", updated_at: "2026-10-22T12:00:00Z" })]);

  await waitFor(() => expect(listRecentChanges).toHaveBeenCalled());
  expect(cellFor("Status")).not.toHaveAttribute("data-recent-change");
});

test("Cycle is tinted when automation set its season or year", async () => {
  vi.mocked(listRecentChanges).mockResolvedValue([{ ...byRules, field: "year", after: 2027 }]);
  renderSheet([makeApplication({ ...application, year: 2027 })]);

  await waitFor(() => expect(cellFor("Cycle")).toHaveAttribute("data-recent-change"));
  expect(cellFor("Status")).not.toHaveAttribute("data-recent-change");
});

test("a finished sync reloads the tints", async () => {
  const view = renderSheet();
  await waitFor(() => expect(listRecentChanges).toHaveBeenCalledTimes(1));
  vi.mocked(listRecentChanges).mockResolvedValue([byRules]);

  view.rerender(<Sheet applications={[application]} reviews={[]} onReload={vi.fn()} mode="live" syncRevision={1} />);

  await waitFor(() => expect(cellFor("Status")).toHaveAttribute("data-recent-change"));
  expect(listRecentChanges).toHaveBeenCalledTimes(2);
});

test("undoing an AI change in the inspector reloads the tints", async () => {
  const aiEvent: ApplicationEvent = {
    event_id: "gmail#new", application_id: "app-1", event_type: "updated", origin: "ai", occurred_at: latest.received_at,
    changes: latest.changes, source_message_id: "new", thread_id: "thread-new",
  };
  vi.mocked(listAiChanges).mockResolvedValue({ items: [latest], next_cursor: null });
  vi.mocked(listApplicationEvents).mockResolvedValue([aiEvent]);
  vi.mocked(listRecentChanges).mockResolvedValue([{ ...byRules, origin: "ai", source_message_id: "new" }]);
  vi.mocked(undoAiChange).mockResolvedValue({ undone: true });
  renderSheet();
  await waitFor(() => expect(cellFor("Status")).toHaveAttribute("data-recent-change"));
  vi.mocked(listRecentChanges).mockResolvedValue([]);

  fireEvent.click(screen.getByRole("button", { name: "Row actions for Acme · Engineer" }));
  fireEvent.click(screen.getByRole("button", { name: "Details and history" }));
  fireEvent.click(await screen.findByRole("button", { name: "Undo" }));

  await waitFor(() => expect(undoAiChange).toHaveBeenCalledWith("new"));
  await waitFor(() => expect(cellFor("Status")).not.toHaveAttribute("data-recent-change"));
});

test("created-row undo conflict names the row", async () => {
  vi.mocked(listAiChanges).mockResolvedValue({ items: [{ ...latest, action: "created" }], next_cursor: null });
  vi.mocked(undoAiChange).mockRejectedValue(new ApiError(409, "changed_since"));
  render(<Sheet applications={[application]} reviews={[]} onReload={vi.fn()} mode="live" page="change-log" />);
  fireEvent.click(await screen.findByRole("button", { name: "Undo" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("This row changed after the AI added it.");
});

test("an AI change the server says can't be undone reads as plain copy, not its error code (Task 8.2)", () => {
  expect(aiChangeError(new ApiError(409, "not_undoable"))).toBe("This change can't be undone.");
});
