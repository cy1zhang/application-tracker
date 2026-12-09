import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ComponentProps } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import {
  ApiError,
  getAiQueueStatus,
  getGmailConnection,
  getLatestSync,
  startGmailConnection,
  startSync,
} from "../api/client";
import type { SyncRun } from "../api/types";
import { GmailSyncProvider } from "../gmail/GmailSyncContext";
import { navigateToGoogle } from "../gmail/navigation";
import { applyStyles, removeStyles } from "../test/mediaStyles";
import { AutomationStatus } from "./AutomationStatus";

vi.mock("../api/client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../api/client")>();
  return {
    ...actual,
    getAiQueueStatus: vi.fn(),
    getGmailConnection: vi.fn(),
    getLatestSync: vi.fn(),
    startGmailConnection: vi.fn(),
    startSync: vi.fn(),
  };
});
vi.mock("../gmail/navigation", () => ({ navigateToGoogle: vi.fn() }));

const NOW = new Date("2026-11-30T12:00:00Z");
const run: SyncRun = {
  run_id: "run-1", mode: "incremental", status: "completed", processed_count: 2,
  started_at: "2026-11-30T11:56:00Z", import_after: null, completed_at: "2026-11-30T11:57:00Z",
  last_success_at: "2026-11-30T11:57:00Z",
};
const queue = { waiting: 0, requests_today: 12, daily_limit: 50, provider_ready: true };

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  vi.mocked(getGmailConnection).mockResolvedValue({ connected: true, email: "owner@example.test" });
  vi.mocked(getLatestSync).mockResolvedValue(run);
  vi.mocked(getAiQueueStatus).mockResolvedValue(queue);
});

afterEach(() => {
  vi.useRealTimers();
  vi.resetAllMocks();
  removeStyles();
});

function renderStatus(props: Partial<ComponentProps<typeof AutomationStatus>> = {}) {
  return render(
    <GmailSyncProvider>
      <AutomationStatus mode="off" revision={0} {...props} />
    </GmailSyncProvider>,
  );
}

/** In the top bar, whose layout rules (see styles.css) apply to the status as its child. */
function renderStatusInTopBar(props: Partial<ComponentProps<typeof AutomationStatus>> = {}) {
  return render(
    <GmailSyncProvider>
      <header className="top-bar"><AutomationStatus mode="off" revision={0} {...props} /></header>
    </GmailSyncProvider>,
  );
}

const syncStatus = () => screen.findByRole("status", { name: "Sync status" });

test("connected with a recent sync shows relative time and Sync now", async () => {
  renderStatus();
  expect(await syncStatus()).toHaveTextContent("Synced 3 min ago");
  expect(screen.getByRole("button", { name: "Sync now" })).toBeEnabled();
});

test("reconnect_required warns with the last sync date and reconnects through Google", async () => {
  vi.mocked(getLatestSync).mockResolvedValue({
    ...run, status: "reconnect_required", last_success_at: "2026-11-27T08:14:00Z",
  });
  vi.mocked(startGmailConnection).mockResolvedValue({ authorization_url: "https://accounts.google.test/consent" });
  renderStatus();

  const status = await syncStatus();
  expect(status).toHaveTextContent("Gmail access expired · last sync Nov 27");
  expect(status.closest(".automation-sync")).toHaveClass("automation-sync--warn");
  expect(screen.queryByRole("button", { name: "Sync now" })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Reconnect Gmail, access expired" }));
  await waitFor(() => expect(navigateToGoogle).toHaveBeenCalledWith("https://accounts.google.test/consent"));
});

test("reconnect_required without a successful sync leaves the date out", async () => {
  vi.mocked(getLatestSync).mockResolvedValue({ ...run, status: "reconnect_required", last_success_at: null });
  renderStatus();
  const status = await syncStatus();
  expect(status).toHaveTextContent(/^Gmail access expired$/);
});

test.each(["pending", "running"] as const)("a %s run shows Syncing… and disables Sync now", async (state) => {
  vi.mocked(getLatestSync).mockResolvedValue({ ...run, status: state });
  renderStatus();
  expect(await syncStatus()).toHaveTextContent("Syncing…");
  expect(screen.getByRole("button", { name: "Sync now" })).toBeDisabled();
});

test("Sync now starts a sync and shows Syncing…", async () => {
  vi.mocked(startSync).mockResolvedValue({ ...run, run_id: "run-2", status: "pending" });
  renderStatus();
  fireEvent.click(await screen.findByRole("button", { name: "Sync now" }));
  await waitFor(() => expect(screen.getByRole("status", { name: "Sync status" })).toHaveTextContent("Syncing…"));
  expect(startSync).toHaveBeenCalledOnce();
});

test("a sync that fails to start is reported", async () => {
  vi.mocked(startSync).mockRejectedValue(new Error("offline"));
  renderStatus();
  fireEvent.click(await screen.findByRole("button", { name: "Sync now" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Could not start sync. Try again.");
});

test.each([
  ["partial", "Sync incomplete · synced 3 min ago"],
  ["failed", "Sync failed · synced 3 min ago"],
] as const)("a %s run warns and still offers Sync now", async (state, text) => {
  vi.mocked(getLatestSync).mockResolvedValue({ ...run, status: state, last_success_at: "2026-11-30T11:57:00Z" });
  renderStatus();
  const status = await syncStatus();
  expect(status).toHaveTextContent(text);
  expect(status.closest(".automation-sync")).toHaveClass("automation-sync--warn");
  expect(screen.getByRole("button", { name: "Sync now" })).toBeEnabled();
});

test("connected without any sync yet says so", async () => {
  vi.mocked(getLatestSync).mockRejectedValue(new ApiError(404, "not found"));
  renderStatus();
  expect(await syncStatus()).toHaveTextContent("No sync yet");
  expect(screen.getByRole("button", { name: "Sync now" })).toBeEnabled();
});

test("never connected offers Connect Gmail and does not load sync runs", async () => {
  vi.mocked(getGmailConnection).mockResolvedValue({ connected: false, email: null });
  vi.mocked(startGmailConnection).mockResolvedValue({ authorization_url: "https://accounts.google.test/consent" });
  renderStatus();
  expect(await syncStatus()).toHaveTextContent("Gmail not connected");
  expect(getLatestSync).not.toHaveBeenCalled();
  expect(screen.queryByRole("button", { name: "Sync now" })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Connect Gmail" }));
  await waitFor(() => expect(navigateToGoogle).toHaveBeenCalledOnce());
});

test("a failed connection lookup is shown without sync controls", async () => {
  vi.mocked(getGmailConnection).mockRejectedValue(new Error("network"));
  renderStatus();
  expect(await syncStatus()).toHaveTextContent("Gmail status unavailable");
  expect(screen.queryByRole("button", { name: "Sync now" })).not.toBeInTheDocument();
});

test("a failed connection lookup offers a retry that loads the Gmail and sync status", async () => {
  vi.mocked(getGmailConnection).mockRejectedValueOnce(new Error("network"));
  renderStatus();
  expect(await syncStatus()).toHaveTextContent("Gmail status unavailable");
  fireEvent.click(screen.getByRole("button", { name: "Retry Gmail status" }));
  await waitFor(() => expect(screen.getByRole("status", { name: "Sync status" })).toHaveTextContent("Synced 3 min ago"));
  expect(getGmailConnection).toHaveBeenCalledTimes(2);
  expect(screen.queryByRole("button", { name: "Retry Gmail status" })).not.toBeInTheDocument();
});

test("a failed Reconnect start is reported", async () => {
  vi.mocked(getLatestSync).mockResolvedValue({ ...run, status: "reconnect_required" });
  vi.mocked(startGmailConnection).mockRejectedValue(new Error("offline"));
  renderStatus();
  fireEvent.click(await screen.findByRole("button", { name: "Reconnect Gmail, access expired" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Could not start Gmail connection. Try again.");
});

const aiSummary = () => screen.findByRole("status", { name: "AI queue" });

test.each([
  [{ ...queue, waiting: 4 }, "4 waiting for AI · 12 of 50 requests today"],
  [{ ...queue, waiting: 1, provider_ready: false }, "1 waiting for AI · AI can't run, see Settings"],
  [{ ...queue, waiting: 4, requests_today: 50 }, "4 waiting for AI · limit of 50 reached, resumes tomorrow (UTC)"],
  [queue, "AI 12 of 50 today"],
])("summarizes the AI queue while automatic tracking runs", async (status, text) => {
  vi.mocked(getAiQueueStatus).mockResolvedValue(status);
  renderStatus({ mode: "on" });
  expect(await aiSummary()).toHaveTextContent(text);
});

test("when AI can't run, the hint links to Settings, where the reason is shown", async () => {
  vi.mocked(getAiQueueStatus).mockResolvedValue({ ...queue, waiting: 6, provider_ready: false });
  renderStatus({ mode: "on" });
  const summary = await aiSummary();
  expect(summary).toHaveClass("automation-ai--warn");
  expect(summary).not.toHaveTextContent(/key/i);
  expect(screen.getByRole("link", { name: "AI can't run, see Settings" })).toHaveAttribute("href", "#/settings");
});

test("waiting mail is flagged when AI cannot run", async () => {
  vi.mocked(getAiQueueStatus).mockResolvedValue({ ...queue, waiting: 4, requests_today: 50 });
  renderStatus({ mode: "plan" });
  expect(await aiSummary()).toHaveClass("automation-ai--warn");
});

test("does not load the AI queue while automatic tracking is off", async () => {
  renderStatus({ mode: "off" });
  await syncStatus();
  expect(getAiQueueStatus).not.toHaveBeenCalled();
  expect(screen.queryByRole("status", { name: "AI queue" })).not.toBeInTheDocument();
});

test("hides the AI summary when the queue status fails to load", async () => {
  vi.mocked(getAiQueueStatus).mockRejectedValue(new Error("offline"));
  renderStatus({ mode: "on" });
  await waitFor(() => expect(getAiQueueStatus).toHaveBeenCalledOnce());
  expect(screen.queryByRole("status", { name: "AI queue" })).not.toBeInTheDocument();
});

test("reloads the AI queue when the revision changes", async () => {
  vi.mocked(getAiQueueStatus).mockResolvedValueOnce({ ...queue, waiting: 3 }).mockResolvedValueOnce({ ...queue, waiting: 2 });
  const view = renderStatus({ mode: "on" });
  expect(await aiSummary()).toHaveTextContent("3 waiting for AI");
  view.rerender(
    <GmailSyncProvider>
      <AutomationStatus mode="on" revision={1} />
    </GmailSyncProvider>,
  );
  await waitFor(() => expect(screen.getByRole("status", { name: "AI queue" })).toHaveTextContent("2 waiting for AI"));
});

test("polls the latest sync on the existing schedule and notifies when a run finishes", async () => {
  vi.useRealTimers();
  vi.useFakeTimers();
  try {
    const finished = vi.fn();
    vi.mocked(getLatestSync).mockResolvedValueOnce({ ...run, status: "running" }).mockResolvedValue(run);
    render(
      <GmailSyncProvider onSyncFinished={finished}>
        <AutomationStatus mode="off" revision={0} />
      </GmailSyncProvider>,
    );
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(getLatestSync).toHaveBeenCalledOnce();
    await act(async () => { await vi.advanceTimersByTimeAsync(14_999); });
    expect(getLatestSync).toHaveBeenCalledOnce();
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    expect(getLatestSync).toHaveBeenCalledTimes(2);
    expect(finished).toHaveBeenCalledOnce();
    // Idle after completion: next poll waits a full minute and does not notify again.
    await act(async () => { await vi.advanceTimersByTimeAsync(59_999); });
    expect(getLatestSync).toHaveBeenCalledTimes(2);
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    expect(getLatestSync).toHaveBeenCalledTimes(3);
    expect(finished).toHaveBeenCalledOnce();
  } finally {
    vi.useRealTimers();
  }
});

test("reloads the AI queue when automatic tracking moves from plan to on", async () => {
  vi.mocked(getAiQueueStatus).mockResolvedValueOnce({ ...queue, waiting: 3 }).mockResolvedValueOnce({ ...queue, waiting: 0 });
  const view = renderStatus({ mode: "plan" });
  expect(await aiSummary()).toHaveTextContent("3 waiting for AI");
  view.rerender(
    <GmailSyncProvider>
      <AutomationStatus mode="on" revision={0} />
    </GmailSyncProvider>,
  );
  await waitFor(() => expect(screen.getByRole("status", { name: "AI queue" })).toHaveTextContent("AI 12 of 50 today"));
  expect(getAiQueueStatus).toHaveBeenCalledTimes(2);
});

/** Shown on screen: not inside an element the stylesheet hides visually (a clipped 1px box) or removes. */
function shownText(root: Element): string {
  const parts: string[] = [];
  const walk = (node: Node) => {
    if (node.nodeType === Node.TEXT_NODE) { parts.push(node.textContent ?? ""); return; }
    if (!(node instanceof Element)) return;
    const style = getComputedStyle(node);
    // jsdom reports `clip` as auto, so the visually-hidden pattern is recognised by its 1px absolute box.
    if (style.display === "none" || style.position === "absolute" && style.width === "1px" && style.overflow === "hidden") return;
    node.childNodes.forEach(walk);
  };
  walk(root);
  return parts.join("").replace(/\s+/g, " ").trim();
}

test.each([
  [{ ...queue, waiting: 6, provider_ready: false }, "6 waiting · Settings", "6 waiting for AI · AI can't run, see Settings"],
  [{ ...queue, waiting: 4, requests_today: 50 }, "4 waiting · limit reached", "4 waiting for AI · limit of 50 reached, resumes tomorrow (UTC)"],
  [{ ...queue, waiting: 3 }, "3 waiting · 12 of 50 today", "3 waiting for AI · 12 of 50 requests today"],
])("at 375px the AI notice is one short line and keeps its full text for screen readers (%#)", async (status, short, full) => {
  applyStyles(375);
  vi.mocked(getLatestSync).mockResolvedValue({ ...run, status: "reconnect_required", last_success_at: "2026-11-27T08:14:00Z" });
  vi.mocked(getAiQueueStatus).mockResolvedValue(status);
  renderStatusInTopBar({ mode: "on" });
  const summary = await aiSummary();
  expect(shownText(summary)).toBe(short);
  expect(summary).toHaveTextContent(full);
  // The status row wraps rather than scrolling sideways, so nothing is clipped at the edge.
  const row = summary.closest(".automation-status")!;
  expect(getComputedStyle(row).overflowX).not.toBe("auto");
  expect(getComputedStyle(row).flexWrap).toBe("wrap");
  // Gmail: short headline beside Reconnect on screen; the full words, last sync date included, stay readable by screen readers.
  const sync = await syncStatus();
  expect(shownText(sync)).toBe("Gmail");
  expect(sync).toHaveTextContent("Gmail access expired · last sync Nov 27");
});

// One-row layout (≥ 1440 px): the AI notice drops " for AI", and while it warns the Gmail pill drops its last-sync
// detail, so the bar stays ≤ 56 px tall. The full sentences stay in the DOM for screen readers.
test.each([
  [{ ...queue, waiting: 6, provider_ready: false }, "6 waiting · AI can't run, see Settings", "Gmail access expired"],
  [{ ...queue, waiting: 4, requests_today: 50 }, "4 waiting · limit of 50 reached, resumes tomorrow (UTC)", "Gmail access expired"],
  [{ ...queue, waiting: 3 }, "3 waiting · 12 of 50 requests today", "Gmail access expired · last sync Nov 27"],
])("at 1440px the status is shortened to fit one slim row (%#)", async (status, ai, gmail) => {
  applyStyles(1440);
  vi.mocked(getLatestSync).mockResolvedValue({ ...run, status: "reconnect_required", last_success_at: "2026-11-27T08:14:00Z" });
  vi.mocked(getAiQueueStatus).mockResolvedValue(status);
  renderStatusInTopBar({ mode: "on" });
  const summary = await aiSummary();
  expect(shownText(summary)).toBe(ai);
  expect(summary).toHaveTextContent(/^\d+ waiting for AI · /);
  const sync = await syncStatus();
  expect(shownText(sync)).toBe(gmail);
  expect(sync).toHaveTextContent("Gmail access expired · last sync Nov 27");
});

test("at 1024px (two-row layout) the AI notice and Gmail status show their full text", async () => {
  applyStyles(1024);
  vi.mocked(getLatestSync).mockResolvedValue({ ...run, status: "reconnect_required", last_success_at: "2026-11-27T08:14:00Z" });
  vi.mocked(getAiQueueStatus).mockResolvedValue({ ...queue, waiting: 6, provider_ready: false });
  renderStatusInTopBar({ mode: "on" });
  expect(shownText(await aiSummary())).toBe("6 waiting for AI · AI can't run, see Settings");
  expect(shownText(await syncStatus())).toBe("Gmail access expired · last sync Nov 27");
});

test("the Reconnect button keeps why it is needed in its name, even where the compact bar hides the words", async () => {
  vi.mocked(getLatestSync).mockResolvedValue({ ...run, status: "reconnect_required", last_success_at: null });
  renderStatusInTopBar({ mode: "off" });
  const button = await screen.findByRole("button", { name: /access expired/ });
  // The visible label stays the first words of the name.
  expect(button).toHaveTextContent("Reconnect");
  expect(button).toHaveAccessibleName(/^Reconnect/);
});
