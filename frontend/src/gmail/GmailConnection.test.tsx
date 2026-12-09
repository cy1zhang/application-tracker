import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import {
  ApiError,
  disconnectGmail,
  getGmailConnection,
  getLatestSync,
  startGmailConnection,
} from "../api/client";
import { GmailConnection } from "./GmailConnection";
import { GmailSyncProvider } from "./GmailSyncContext";
import { navigateToGoogle } from "./navigation";

vi.mock("../api/client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../api/client")>();
  return {
    ...actual,
    getGmailConnection: vi.fn(),
    startGmailConnection: vi.fn(),
    disconnectGmail: vi.fn(),
    getLatestSync: vi.fn(),
  };
});
vi.mock("./navigation", () => ({ navigateToGoogle: vi.fn() }));

beforeEach(() => {
  vi.mocked(getLatestSync).mockRejectedValue(new ApiError(404, "not found"));
});

function renderConnection() {
  return render(<GmailSyncProvider><GmailConnection /></GmailSyncProvider>);
}

afterEach(() => {
  vi.resetAllMocks();
  window.history.replaceState({}, "", "/");
  vi.unstubAllGlobals();
});

test("shows disconnected status and starts Google consent", async () => {
  vi.mocked(getGmailConnection).mockResolvedValue({ connected: false, email: null });
  vi.mocked(startGmailConnection).mockResolvedValue({
    authorization_url: "https://accounts.google.test/consent?state=opaque",
  });
  renderConnection();

  expect(await screen.findByText("Gmail is not connected.")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Connect Gmail" }));

  await waitFor(() => {
    expect(navigateToGoogle).toHaveBeenCalledWith(
      "https://accounts.google.test/consent?state=opaque",
    );
  });
});

test("canceling disconnect leaves connection intact", async () => {
  vi.mocked(getGmailConnection).mockResolvedValue({
    connected: true,
    email: "alex@example.test",
  });
  vi.stubGlobal("confirm", vi.fn().mockReturnValue(false));
  renderConnection();

  fireEvent.click(await screen.findByRole("button", { name: "Disconnect Gmail" }));

  expect(disconnectGmail).not.toHaveBeenCalled();
  expect(screen.getByText("alex@example.test")).toBeInTheDocument();
});

test("disconnect clears displayed connection", async () => {
  vi.mocked(getGmailConnection)
    .mockResolvedValueOnce({ connected: true, email: "alex@example.test" })
    .mockResolvedValueOnce({ connected: false, email: null });
  vi.mocked(disconnectGmail).mockResolvedValue();
  vi.stubGlobal("confirm", vi.fn().mockReturnValue(true));
  renderConnection();

  fireEvent.click(await screen.findByRole("button", { name: "Disconnect Gmail" }));

  expect(await screen.findByText("Gmail is not connected.")).toBeInTheDocument();
  expect(disconnectGmail).toHaveBeenCalledOnce();
});

test("failed consent message appears and result query is cleared", async () => {
  window.history.replaceState({}, "", "/?gmail=failed&view=list");
  vi.mocked(getGmailConnection).mockResolvedValue({ connected: false, email: null });
  renderConnection();

  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Gmail connection failed. Try again.",
  );
  expect(window.location.search).toBe("?view=list");
});

test("API errors leave the manual tracker available and the retry to the top bar", async () => {
  vi.mocked(getGmailConnection).mockRejectedValue(new Error("network"));
  renderConnection();

  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Could not load Gmail connection status.",
  );
  expect(screen.queryByRole("button", { name: "Retry Gmail status" })).not.toBeInTheDocument();
  expect(screen.queryByText("Gmail is not connected.")).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Connect Gmail" })).not.toBeInTheDocument();
});

test("shows queued progress without claiming completion, leaving Sync now to the top bar", async () => {
  vi.mocked(getGmailConnection).mockResolvedValue({ connected: true, email: "a@example.test" });
  vi.mocked(getLatestSync).mockResolvedValue({
    run_id: "run-1", mode: "import", status: "pending", processed_count: 0,
    started_at: "2026-10-20T12:00:00Z", import_after: "2026-07-20T12:00:00Z",
    last_success_at: null,
  });
  renderConnection();

  expect(await screen.findByText("Sync queued (0 messages processed)."))
    .toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Sync now" })).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Disconnect Gmail" })).toBeInTheDocument();
});

test("a failed sync status load is announced by the top bar, not here", async () => {
  vi.mocked(getGmailConnection).mockResolvedValue({ connected: true, email: "a@example.test" });
  vi.mocked(getLatestSync).mockRejectedValue(new ApiError(500, "unavailable"));
  renderConnection();

  expect(await screen.findByText("a@example.test")).toBeInTheDocument();
  await act(async () => {});
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
});

test("shows a partial run with the last successful sync", async () => {
  vi.mocked(getGmailConnection).mockResolvedValue({ connected: true, email: "a@example.test" });
  vi.mocked(getLatestSync).mockResolvedValue({
    run_id: "run-1", mode: "incremental", status: "partial", processed_count: 4,
    started_at: "2026-10-20T12:00:00Z", import_after: null,
    last_success_at: "2026-10-19T12:00:00Z",
  });
  renderConnection();

  expect(await screen.findByText("Sync stopped after 4 messages. Try again."))
    .toBeInTheDocument();
  expect(screen.getByText(/Last successful sync:/)).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Sync now" })).not.toBeInTheDocument();
});

test("revoked Gmail access offers reconnect instead of another sync", async () => {
  vi.mocked(getGmailConnection).mockResolvedValue({ connected: true, email: "a@example.test" });
  vi.mocked(getLatestSync).mockResolvedValue({
    run_id: "run-1", mode: "incremental", status: "reconnect_required",
    processed_count: 0, started_at: "2026-10-20T12:00:00Z", import_after: null,
    last_success_at: null,
  });
  vi.mocked(startGmailConnection).mockResolvedValue({
    authorization_url: "https://accounts.google.test/consent?state=opaque",
  });
  renderConnection();

  expect(await screen.findByText("Gmail access expired. Reconnect Gmail to sync again."))
    .toBeInTheDocument();
  // Same story as the top bar: the account is known, but access expired; it is not "Connected".
  expect(screen.queryByText(/Connected:/)).not.toBeInTheDocument();
  expect(screen.getByText(/Gmail account:/)).toHaveTextContent("Gmail account: a@example.test");
  expect(screen.queryByRole("button", { name: "Sync now" })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Reconnect Gmail" }));
  await waitFor(() => expect(navigateToGoogle).toHaveBeenCalledOnce());
});

const completedRun = {
  run_id: "run-1", mode: "incremental" as const, status: "completed" as const,
  processed_count: 2, started_at: "2026-10-20T12:00:00Z", import_after: null,
  last_success_at: "2026-10-20T12:01:00Z",
};

test("keeps polling slowly after a run completes so scheduled syncs appear", async () => {
  vi.useFakeTimers();
  try {
    vi.mocked(getGmailConnection).mockResolvedValue({ connected: true, email: "a@example.test" });
    vi.mocked(getLatestSync).mockResolvedValueOnce(completedRun).mockResolvedValue({
      ...completedRun, run_id: "run-2", status: "running", processed_count: 1,
    });
    renderConnection();
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(screen.getByText("Sync complete (2 messages processed).")).toBeInTheDocument();
    expect(getLatestSync).toHaveBeenCalledOnce();

    await act(async () => { await vi.advanceTimersByTimeAsync(59_000); });
    expect(getLatestSync).toHaveBeenCalledOnce();
    await act(async () => { await vi.advanceTimersByTimeAsync(1_000); });
    expect(getLatestSync).toHaveBeenCalledTimes(2);
    expect(screen.getByText("Syncing (1 messages processed).")).toBeInTheDocument();
  } finally {
    vi.useRealTimers();
  }
});

test("keeps polling slowly when no sync has run, and stops after unmount", async () => {
  vi.useFakeTimers();
  try {
    vi.mocked(getGmailConnection).mockResolvedValue({ connected: true, email: "a@example.test" });
    const { unmount } = renderConnection();
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(getLatestSync).toHaveBeenCalledOnce();

    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    expect(getLatestSync).toHaveBeenCalledTimes(2);

    unmount();
    await act(async () => { await vi.advanceTimersByTimeAsync(180_000); });
    expect(getLatestSync).toHaveBeenCalledTimes(2);
  } finally {
    vi.useRealTimers();
  }
});

test("does not poll while Gmail is disconnected", async () => {
  vi.useFakeTimers();
  try {
    vi.mocked(getGmailConnection).mockResolvedValue({ connected: false, email: null });
    renderConnection();
    await act(async () => { await vi.advanceTimersByTimeAsync(180_000); });
    expect(getLatestSync).not.toHaveBeenCalled();
  } finally {
    vi.useRealTimers();
  }
});
