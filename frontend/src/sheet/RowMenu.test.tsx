import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { getAiQueueStatus, listAiChanges, listApplicationEvents, listRecentChanges } from "../api/client";
import type { ReviewItem } from "../api/types";
import { makeApplication } from "../test/fixtures";
import { Sheet } from "./Sheet";

vi.mock("../api/client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../api/client")>();
  return {
    ...actual,
    getAiQueueStatus: vi.fn(),
    listAiChanges: vi.fn(),
    listApplicationEvents: vi.fn(),
    listRecentChanges: vi.fn(),
  };
});

const acme = makeApplication({ application_id: "app/1", company: "Acme", role: "Engineer", version: 7 });
const globex = makeApplication({ application_id: "app-2", company: "Globex", role: "Engineer" });

beforeEach(() => {
  vi.mocked(getAiQueueStatus).mockResolvedValue({ waiting: 0, requests_today: 0, daily_limit: 50, provider_ready: true });
  vi.mocked(listAiChanges).mockResolvedValue({ items: [], next_cursor: null });
  vi.mocked(listRecentChanges).mockResolvedValue([]);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

function openRowMenu() {
  fireEvent.click(screen.getByRole("button", { name: "Row actions for Acme · Engineer" }));
}

test("test_delete_confirms_and_sends_expected_version", async () => {
  const confirm = vi.spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValueOnce(true);
  const fetchMock = vi.fn().mockResolvedValue({ ok: true, status: 204 });
  vi.stubGlobal("fetch", fetchMock);
  const onReload = vi.fn().mockResolvedValue(undefined);
  render(<Sheet applications={[acme]} reviews={[]} onReload={onReload} mode="live" />);

  openRowMenu();
  fireEvent.click(screen.getByRole("button", { name: "Delete row" }));
  expect(confirm).toHaveBeenCalledWith("Delete Acme · Engineer?");
  expect(fetchMock).not.toHaveBeenCalled();
  // Task 8.2 (app-use p8): cancelling closes the menu and hands focus back to its trigger.
  expect(screen.queryByRole("button", { name: "Delete row" })).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Row actions for Acme · Engineer" })).toHaveFocus();

  openRowMenu();
  fireEvent.click(screen.getByRole("button", { name: "Delete row" }));
  await waitFor(() => expect(fetchMock).toHaveBeenCalledWith(
    "/api/applications/app%2F1?expected_version=7",
    { method: "DELETE", headers: undefined },
  ));
  await waitFor(() => expect(onReload).toHaveBeenCalledOnce());
});

test("delete reports a stale version and reloads the row", async () => {
  vi.spyOn(window, "confirm").mockReturnValue(true);
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue({
    ok: false, status: 409, json: async () => ({ detail: "Application version is stale" }),
  }));
  const onReload = vi.fn().mockResolvedValue(undefined);
  render(<Sheet applications={[acme]} reviews={[]} onReload={onReload} mode="live" />);

  openRowMenu();
  fireEvent.click(screen.getByRole("button", { name: "Delete row" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Changed elsewhere. Reload latest");
  expect(onReload).toHaveBeenCalledOnce();
});

test("delete reports a completed deletion when the follow-up reload fails", async () => {
  vi.spyOn(window, "confirm").mockReturnValue(true);
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, status: 204 }));
  const onReload = vi.fn().mockRejectedValue(new Error("Offline"));
  render(<Sheet applications={[acme]} reviews={[]} onReload={onReload} mode="live" />);

  openRowMenu();
  fireEvent.click(screen.getByRole("button", { name: "Delete row" }));

  expect(await screen.findByRole("alert")).toHaveTextContent("Deleted. Reload to refresh");
  expect(onReload).toHaveBeenCalledOnce();
});

test("Details and history opens the row inspector beside the grid", async () => {
  vi.mocked(listApplicationEvents).mockResolvedValue([]);
  render(<Sheet applications={[acme]} reviews={[]} onReload={vi.fn()} mode="live" />);

  openRowMenu();
  fireEvent.click(screen.getByRole("button", { name: "Details and history" }));
  const panel = screen.getByRole("complementary", { name: "Acme Engineer" });
  expect(panel).toContainElement(document.activeElement as HTMLElement);
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  expect(screen.getByRole("table")).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Details and history" })).not.toBeInTheDocument();
});

test("Escape closes the merge drawer and restores focus to its row action", () => {
  render(<Sheet applications={[acme, globex]} reviews={[]} onReload={vi.fn()} mode="live" />);

  openRowMenu();
  fireEvent.click(screen.getByRole("button", { name: "Merge duplicate" }));
  const drawer = screen.getByRole("dialog", { name: "Merge duplicate" });
  fireEvent.keyDown(drawer, { key: "Escape" });

  expect(screen.queryByRole("dialog", { name: "Merge duplicate" })).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Row actions for Acme · Engineer" })).toHaveFocus();
});

test("Tab and Shift+Tab stay inside the merge drawer", () => {
  render(<Sheet applications={[acme, globex]} reviews={[]} onReload={vi.fn()} mode="live" />);

  openRowMenu();
  fireEvent.click(screen.getByRole("button", { name: "Merge duplicate" }));
  const drawer = screen.getByRole("dialog", { name: "Merge duplicate" });
  const close = within(drawer).getByRole("button", { name: "Close" });
  const focusable = drawer.querySelectorAll<HTMLElement>("button:not([disabled]), select:not([disabled])");
  const last = focusable[focusable.length - 1];
  expect(close).toHaveFocus();

  fireEvent.keyDown(close, { key: "Tab", shiftKey: true });
  expect(last).toHaveFocus();
  fireEvent.keyDown(last, { key: "Tab" });
  expect(close).toHaveFocus();

  screen.getByRole("button", { name: "Row actions for Acme · Engineer" }).focus();
  fireEvent.keyDown(document, { key: "Tab" });
  expect(close).toHaveFocus();
});

test("test_merge_opens_existing_form", () => {
  render(<Sheet applications={[acme, globex]} reviews={[]} onReload={vi.fn()} mode="live" />);

  openRowMenu();
  fireEvent.click(screen.getByRole("button", { name: "Merge duplicate" }));
  const drawer = screen.getByRole("dialog", { name: "Merge duplicate" });
  expect(within(drawer).getByRole("heading", { name: "Merge duplicate" })).toBeInTheDocument();
  fireEvent.change(within(drawer).getByRole("searchbox", { name: "Find the duplicate row" }), { target: { value: "globex" } });
  expect(within(drawer).getByRole("button", { name: "Choose Globex · Engineer as the duplicate" })).toBeInTheDocument();
  expect(screen.getByRole("table")).toBeInTheDocument();
});

test("Escape closes the row action list and returns focus to its trigger", () => {
  render(<Sheet applications={[acme]} reviews={[]} onReload={vi.fn()} mode="live" />);

  openRowMenu();
  expect(screen.getByRole("button", { name: "Details and history" })).toBeInTheDocument();
  fireEvent.keyDown(document, { key: "Escape" });

  expect(screen.queryByRole("button", { name: "Details and history" })).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Row actions for Acme · Engineer" })).toHaveFocus();
});

test("clicking outside closes the row action list", () => {
  render(<Sheet applications={[acme]} reviews={[]} onReload={vi.fn()} mode="live" />);

  openRowMenu();
  fireEvent.click(screen.getByRole("table"));

  expect(screen.queryByRole("button", { name: "Details and history" })).not.toBeInTheDocument();
});

test("opening another row action list closes the previous one", () => {
  render(<Sheet applications={[acme, globex]} reviews={[]} onReload={vi.fn()} mode="live" />);

  openRowMenu();
  fireEvent.click(screen.getByRole("button", { name: "Row actions for Globex · Engineer" }));

  expect(screen.getByRole("button", { name: "Row actions for Acme · Engineer" })).toHaveAttribute("aria-expanded", "false");
  expect(screen.getByRole("button", { name: "Row actions for Globex · Engineer" })).toHaveAttribute("aria-expanded", "true");
  expect(screen.getAllByRole("button", { name: "Details and history" })).toHaveLength(1);
});

test("Needs you shows the review queue", () => {
  const review: ReviewItem = {
    message_id: "synthetic-review", reason: "ambiguous_application", evidence: "Synthetic evidence",
    received_at: null, thread_id: null, source_url: "https://example.test/email", subject: null, sender: null,
    application_id: acme.application_id, proposed_status: "interviewing", proposed_season: null, proposed_year: null,
  };
  render(<Sheet applications={[acme]} reviews={[review]} onReload={vi.fn()} mode="live" page="needs-you" />);

  expect(screen.getByRole("heading", { name: "Needs you" })).toBeInTheDocument();
  expect(screen.getByText("Synthetic evidence")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Yes, set Interviewing" })).toBeInTheDocument();
  expect(screen.getByRole("link", { name: "Open email" })).toHaveAttribute("href", "https://example.test/email");
  expect(screen.queryByRole("button", { name: "Analyze with Ollama" })).not.toBeInTheDocument();
});
