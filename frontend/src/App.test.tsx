import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import App from "./App";
import {
  ApiError,
  applyPlan,
  createApplication,
  listAllApplications,
  listAllReviews,
  listApplicationEvents,
  getAccountStatus,
  getGmailConnection,
  getLatestSync,
  listAiChanges,
  getPlanReport,
  getSettings,
  getAiQueueStatus,
  setAutoApplyMode,
  startSync,
} from "./api/client";
import type { AiSettings, Application, ReviewItem } from "./api/types";
import { makeApplication } from "./test/fixtures";

vi.mock("./api/client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./api/client")>();
  return {
    ...actual,
    applyPlan: vi.fn(),
    listAllApplications: vi.fn(),
    listAllReviews: vi.fn(),
    createApplication: vi.fn(),
    listApplicationEvents: vi.fn(),
    updateApplication: vi.fn(),
    getAccountStatus: vi.fn(),
    getGmailConnection: vi.fn(),
    getLatestSync: vi.fn(),
    listAiChanges: vi.fn(),
    getPlanReport: vi.fn(),
    getSettings: vi.fn(),
    getAiQueueStatus: vi.fn(),
    setAutoApplyMode: vi.fn(),
    startSync: vi.fn(),
  };
});

const internship = makeApplication({ application_id: "app-1" });
const coop = makeApplication({
  application_id: "app-2",
  company: "Globex",
  role: "Platform Co-op",
  role_type: "co_op",
  status: "interviewing",
});

afterEach(() => {
  vi.resetAllMocks();
  window.history.replaceState(null, "", "/");
});

/** Follows a primary navigation link (jsdom doesn't navigate on link clicks, so apply its href the way a browser would). */
function follow(name: string | RegExp) {
  const link = within(screen.getByRole("navigation", { name: "Primary" })).getByRole("link", { name });
  act(() => {
    window.history.pushState(null, "", link.getAttribute("href"));
    window.dispatchEvent(new HashChangeEvent("hashchange"));
  });
}

const decisionReview: ReviewItem = {
  message_id: "message-1", reason: "ambiguous_application", evidence: "Interview invitation",
  received_at: null, thread_id: null, source_url: null, subject: null, sender: null,
  application_id: "app-1", proposed_status: "interviewing", proposed_season: null, proposed_year: null,
};

beforeEach(() => {
  vi.mocked(listAllReviews).mockResolvedValue([]);
  vi.mocked(listAiChanges).mockResolvedValue({ items: [], next_cursor: null });
  vi.mocked(getGmailConnection).mockResolvedValue({ connected: false, email: null });
  vi.mocked(getAiQueueStatus).mockResolvedValue({ waiting: 0, requests_today: 0, daily_limit: 50, provider_ready: true });
  vi.mocked(getSettings).mockResolvedValue({
    available_providers: [], hugging_face_host: null, provider: null, key_hint: null, enabled: false,
    key_status: null, requests_today: 0, daily_limit: 50, usage_day: "2026-10-20",
  });
});

test("shows all applications in the sheet by default", async () => {
  vi.mocked(listAllApplications).mockResolvedValue([internship, coop]);
  render(<App />);

  expect(await screen.findByRole("cell", { name: "Acme" })).toBeInTheDocument();
  expect(screen.getByRole("cell", { name: "Globex" })).toBeInTheDocument();
  expect(screen.getByText("2 of 2 applications")).toBeInTheDocument();
});

test("shows the plan banner when settings reports plan mode", async () => {
  vi.mocked(listAllApplications).mockResolvedValue([]);
  vi.mocked(getSettings).mockResolvedValue({
    available_providers: [], hugging_face_host: null, provider: null, key_hint: null, enabled: false,
    key_status: null, requests_today: 0, daily_limit: 50, usage_day: "2026-10-20",
    auto_apply_mode: "plan",
  });
  vi.mocked(getPlanReport).mockResolvedValue({ analyzed: 2, waiting: 1, report: { counts: {}, reasons: {}, sample: [] } });

  render(<App />);

  expect(await screen.findByText("AI analyzed 2 of 3 emails")).toBeInTheDocument();
});

test("filters, searches, and explains empty results", async () => {
  vi.mocked(listAllApplications).mockResolvedValue([internship, coop]);
  render(<App />);
  await screen.findByRole("cell", { name: "Acme" });
  expect(screen.getByRole("cell", { name: "Globex" })).toBeInTheDocument();

  fireEvent.change(screen.getByLabelText("Search"), {
    target: { value: "platform" },
  });
  expect(screen.queryByRole("cell", { name: "Acme" })).not.toBeInTheDocument();
  expect(screen.getByRole("cell", { name: "Globex" })).toBeInTheDocument();

  fireEvent.change(screen.getByLabelText("Search"), {
    target: { value: "no such company" },
  });
  expect(
    screen.getByText("No applications match these filters."),
  ).toBeInTheDocument();
});

test("shows an empty state before any applications exist", async () => {
  vi.mocked(listAllApplications).mockResolvedValue([]);
  render(<App />);

  expect(await screen.findByText("No applications yet.")).toBeInTheDocument();
});

test("Needs you shows its pending count and opens the review queue", async () => {
  vi.mocked(listAllApplications).mockResolvedValue([internship]);
  vi.mocked(listAllReviews).mockResolvedValue([decisionReview, {
    ...decisionReview, message_id: "unparsed-1", reason: "unparseable_message", application_id: null,
  }]);
  render(<App />);

  const needsYou = await screen.findByRole("link", { name: "Needs you (1 pending)" });
  expect(within(needsYou).getByText("1")).toHaveClass("nav-badge--accent");
  follow(/^Needs you/);
  expect(screen.getByRole("heading", { level: 1, name: "Needs you" })).toBeInTheDocument();
  expect(screen.getByText("Interview invitation")).toBeInTheDocument();
  expect(screen.getByRole("link", { name: "Needs you (1 pending)" })).toHaveAttribute("aria-current", "page");
});

test("reloads reviews when the review queue is opened", async () => {
  vi.mocked(listAllApplications).mockResolvedValue([internship]);
  render(<App />);
  await screen.findByRole("link", { name: "Needs you (0 pending)" });
  expect(listAllReviews).toHaveBeenCalledOnce();

  vi.mocked(listAllReviews).mockResolvedValue([{
    message_id: "message-2",
    reason: "ambiguous_application",
    evidence: "Offer discussion",
    received_at: null,
    thread_id: null,
    source_url: null,
    subject: null,
    sender: null,
    application_id: "app-1",
    proposed_status: "offer",
    proposed_season: null,
    proposed_year: null,
  }]);
  follow(/^Needs you/);

  expect(await screen.findByText("Offer discussion")).toBeInTheDocument();
  expect(listAllReviews).toHaveBeenCalledTimes(2);
});

test("retries a failed review load from the sheet", async () => {
  vi.mocked(listAllApplications).mockResolvedValue([internship]);
  vi.mocked(listAllReviews)
    .mockRejectedValueOnce(new ApiError(500, "Review service unavailable"))
    .mockRejectedValueOnce(new ApiError(500, "Review service unavailable"))
    .mockResolvedValueOnce([]);
  render(<App />);

  await screen.findByRole("cell", { name: "Acme" });
  expect(screen.getByRole("link", { name: "Needs you" })).toBeInTheDocument();
  follow(/^Needs you/);
  expect(await screen.findByRole("alert")).toHaveTextContent("Could not load reviews: Review service unavailable");
  fireEvent.click(screen.getByRole("button", { name: "Retry reviews" }));
  expect(await screen.findByText("No emails need review.")).toBeInTheDocument();
  expect(listAllReviews).toHaveBeenCalledTimes(3);
});

test("shows a load error and retries", async () => {
  vi.mocked(listAllApplications)
    .mockRejectedValueOnce(
      new ApiError(0, "Could not reach the server. Is the backend running?"),
    )
    .mockResolvedValueOnce([internship]);
  render(<App />);

  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Could not reach the server. Is the backend running?",
  );
  fireEvent.click(screen.getByRole("button", { name: "Retry" }));

  expect(await screen.findByRole("cell", { name: "Acme" })).toBeInTheDocument();
});

test("shows access denied without tracker controls for an unapproved account", async () => {
  vi.mocked(listAllApplications).mockRejectedValue(new ApiError(403, "Access denied"));
  render(<App email="tester@example.com" onSignOut={() => {}} />);

  expect(await screen.findByRole("heading", { name: "Access denied" })).toBeInTheDocument();
  expect(screen.getByText(/ask the app administrator to approve your account/i)).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Account menu" }));
  expect(screen.getByRole("button", { name: "Sign out" })).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "New application" })).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Retry" })).not.toBeInTheDocument();
  expect(screen.queryByRole("status", { name: "Sync status" })).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Sync now" })).not.toBeInTheDocument();
});

test("the top bar shows sync and AI queue status, and the sheet no longer repeats the AI caption", async () => {
  vi.mocked(listAllApplications).mockResolvedValue([internship]);
  vi.mocked(getSettings).mockResolvedValue({
    available_providers: [], hugging_face_host: null, provider: null, key_hint: null, enabled: false,
    key_status: null, requests_today: 0, daily_limit: 50, usage_day: "2026-10-20",
    auto_apply_mode: "on",
  });
  vi.mocked(getAiQueueStatus).mockResolvedValue({ waiting: 4, requests_today: 50, daily_limit: 50, provider_ready: true });
  render(<App email="a@example.test" onSignOut={vi.fn()} />);

  const banner = await screen.findByRole("banner");
  expect(await screen.findByRole("status", { name: "Sync status" })).toHaveTextContent("Gmail not connected");
  expect(await screen.findByRole("status", { name: "AI queue" })).toHaveTextContent("4 waiting for AI · limit of 50 reached");
  expect(banner).toContainElement(screen.getByRole("status", { name: "AI queue" }));
  expect(screen.queryByText(/emails are waiting for AI analysis/)).not.toBeInTheDocument();
  expect(getAiQueueStatus).toHaveBeenCalledOnce();
});

test("turning automatic tracking off in Settings hides the top bar AI summary", async () => {
  vi.mocked(listAllApplications).mockResolvedValue([internship]);
  vi.mocked(getSettings).mockResolvedValue({
    available_providers: [], hugging_face_host: null, provider: null, key_hint: null, enabled: false,
    key_status: null, requests_today: 0, daily_limit: 50, usage_day: "2026-10-20",
    auto_apply_mode: "on",
  });
  vi.mocked(getAiQueueStatus).mockResolvedValue({ waiting: 4, requests_today: 1, daily_limit: 50, provider_ready: true });
  vi.mocked(setAutoApplyMode).mockResolvedValue({ auto_apply_mode: "off" });
  vi.stubGlobal("confirm", vi.fn().mockReturnValue(true));
  try {
    render(<App />);
    await screen.findByRole("status", { name: "AI queue" });
    follow("Settings");
    fireEvent.click(screen.getByRole("button", { name: "Turn off automatic tracking" }));
    await waitFor(() => expect(screen.queryByRole("status", { name: "AI queue" })).not.toBeInTheDocument());
  } finally {
    vi.unstubAllGlobals();
  }
});

test("creates an application and opens it in the inspector", async () => {
  vi.mocked(listAllApplications).mockResolvedValue([]);
  vi.mocked(createApplication).mockResolvedValue(internship);
  vi.mocked(listApplicationEvents).mockResolvedValue([]);
  render(<App />);

  fireEvent.click(await screen.findByRole("button", { name: "New application" }));
  fireEvent.change(screen.getByLabelText("Company"), { target: { value: "Acme" } });
  fireEvent.change(screen.getByLabelText("Role"), {
    target: { value: "Software Engineer Intern" },
  });
  fireEvent.change(screen.getByLabelText("Status"), {
    target: { value: "applied" },
  });
  vi.mocked(listAllApplications).mockResolvedValue([internship]);
  fireEvent.click(screen.getByRole("button", { name: "Create application" }));

  const panel = await screen.findByRole("complementary", { name: "Acme Software Engineer Intern" });
  expect(panel).toContainElement(document.activeElement as HTMLElement);
  expect(screen.getByRole("table")).toBeInTheDocument();
  expect(createApplication).toHaveBeenCalledWith({
    company: "Acme",
    role: "Software Engineer Intern",
    role_type: "unknown",
    season: null,
    year: null,
    status: "applied",
    application_date: null,
    interview_round: null,
  });
});

test("the inspector opens beside the grid and keeps filters", async () => {
  vi.mocked(listAllApplications).mockResolvedValue([internship]);
  vi.mocked(listApplicationEvents).mockResolvedValue([]);
  render(<App />);

  fireEvent.change(await screen.findByLabelText("Search"), {
    target: { value: "acme" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Row actions for Acme · Software Engineer Intern" }));
  fireEvent.click(screen.getByRole("button", { name: "Details and history" }));
  expect(screen.getByRole("complementary", { name: "Acme Software Engineer Intern" })).toBeInTheDocument();
  expect(screen.getByLabelText("Search")).toHaveValue("acme");
  fireEvent.click(screen.getByRole("button", { name: "Close inspector" }));

  expect(screen.queryByRole("complementary", { name: "Acme Software Engineer Intern" })).not.toBeInTheDocument();
  expect(screen.getByLabelText("Search")).toHaveValue("acme");
});

test("an older list response does not overwrite a newer one", async () => {
  let resolveSlowLoad: (applications: Application[]) => void = () => {};
  const offer = makeApplication({ application_id: "app-1", status: "offer" });
  vi.mocked(listAllApplications)
    .mockResolvedValueOnce([internship])
    .mockReturnValueOnce(
      new Promise((resolve) => {
        resolveSlowLoad = resolve;
      }),
    )
    .mockResolvedValueOnce([offer]);
  vi.mocked(listApplicationEvents).mockResolvedValue([]);
  render(<App />);

  // Entering Needs you reloads the sheet's data.
  async function visitNeedsYouAndReturn() {
    await screen.findByRole("table");
    follow(/^Needs you/);
    follow(/^Applications/);
  }
  await visitNeedsYouAndReturn();
  await visitNeedsYouAndReturn();
  expect(await screen.findByRole("cell", { name: "Offer" })).toBeInTheDocument();

  await act(async () => {
    resolveSlowLoad([internship]);
  });

  expect(screen.getByRole("cell", { name: "Offer" })).toBeInTheDocument();
  expect(screen.queryByRole("cell", { name: "Applied" })).not.toBeInTheDocument();
});

test("keeps settings free of the danger zone and local Ollama", async () => {
  vi.mocked(listAllApplications).mockResolvedValue([internship]);
  const { unmount } = render(<App />);
  await screen.findByRole("cell", { name: "Acme" });
  expect(screen.queryByRole("heading", { name: "Danger zone" })).not.toBeInTheDocument();
  unmount();

  render(<App email="a@example.test" onSignOut={vi.fn()} onAccountDeleted={vi.fn()} />);
  await screen.findByRole("cell", { name: "Acme" });
  follow("Settings");
  expect(screen.getByRole("heading", { level: 1, name: "Settings" })).toBeInTheDocument();
  expect(screen.queryByRole("heading", { name: "Danger zone" })).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Analyze with Ollama" })).not.toBeInTheDocument();
});

test("hides the danger zone when access is denied", async () => {
  vi.mocked(listAllApplications).mockRejectedValue(new ApiError(403, "Access denied"));
  render(<App email="a@example.test" onSignOut={vi.fn()} />);
  await screen.findByRole("heading", { name: "Access denied" });
  expect(screen.queryByRole("heading", { name: "Danger zone" })).not.toBeInTheDocument();
});

test("keeps simplified settings available when applications fail to load", async () => {
  vi.mocked(listAllApplications).mockRejectedValue(new ApiError(500, "Server error"));
  render(<App email="a@example.test" onSignOut={vi.fn()} onAccountDeleted={vi.fn()} />);
  await screen.findByText("Could not load applications: Server error");
  follow("Settings");
  expect(screen.getByRole("heading", { level: 1, name: "Settings" })).toBeInTheDocument();
  expect(screen.queryByText("Could not load applications: Server error")).not.toBeInTheDocument();
  expect(screen.queryByRole("heading", { name: "Danger zone" })).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Analyze with Ollama" })).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Delete account" })).not.toBeInTheDocument();
});

test("a 423 from any call shows the deleting state, not access denied", async () => {
  vi.mocked(listAllApplications).mockResolvedValue([internship]);
  vi.mocked(getAccountStatus).mockResolvedValue({ state: "deleting" });
  render(<App email="a@example.test" onSignOut={vi.fn()} onAccountDeleted={vi.fn()} />);
  await screen.findByRole("cell", { name: "Acme" });

  act(() => {
    window.dispatchEvent(new Event("account-deleting"));
  });

  expect(screen.getByText("Account deletion in progress")).toBeInTheDocument();
  expect(screen.queryByRole("heading", { name: "Access denied" })).not.toBeInTheDocument();
  expect(screen.queryByRole("cell", { name: "Acme" })).not.toBeInTheDocument();
});

test("a 410 from any call finishes sign-out", async () => {
  const done = vi.fn();
  vi.mocked(listAllApplications).mockResolvedValue([internship]);
  render(<App email="a@example.test" onSignOut={vi.fn()} onAccountDeleted={done} />);
  await screen.findByRole("cell", { name: "Acme" });

  act(() => {
    window.dispatchEvent(new Event("account-deleted"));
  });

  expect(done).toHaveBeenCalledOnce();
});


test.each(["completed", "partial", "failed", "reconnect_required"] as const)("sync finishing as %s refreshes applications, review counts, AI changes and the AI queue from the top bar", async (status) => {
  vi.useFakeTimers();
  try {
    vi.mocked(listAllApplications).mockResolvedValueOnce([internship]).mockResolvedValue([coop]);
    vi.mocked(listAllReviews).mockResolvedValueOnce([]).mockResolvedValue([{
      message_id: "sync-review", reason: "unknown_stage", application_id: null,
      evidence: "Synthetic sync evidence", received_at: null, thread_id: null, source_url: null,
      subject: null, sender: null, proposed_status: null, proposed_season: null, proposed_year: null,
    }]);
    const change = {
      message_id: "sync-change", received_at: "2026-10-21T12:00:00Z", action: "ignored" as const,
      reason: "not_application:job_alert", application_id: null, changes: {},
      subject: null, sender: null, source_url: null, undone_at: null,
    };
    vi.mocked(listAiChanges).mockResolvedValueOnce({ items: [], next_cursor: null })
      .mockResolvedValue({ items: [change], next_cursor: null });
    vi.mocked(getGmailConnection).mockResolvedValue({ connected: true, email: "owner@example.test" });
    const run = { run_id: "sync-1", mode: "incremental" as const, status: "running" as const,
      started_at: "2026-10-21T12:00:00Z", import_after: null, processed_count: 0, last_success_at: null };
    vi.mocked(getLatestSync).mockResolvedValueOnce(run).mockResolvedValue({ ...run, status, processed_count: 1 });
    vi.mocked(getSettings).mockResolvedValue({
      available_providers: [], hugging_face_host: null, provider: null, key_hint: null, enabled: false,
      key_status: null, requests_today: 0, daily_limit: 50, usage_day: "2026-10-20", auto_apply_mode: "on",
    });
    vi.mocked(getAiQueueStatus).mockResolvedValue({ waiting: 1, requests_today: 0, daily_limit: 50, provider_ready: true });
    const view = render(<App />);
    await act(async () => {});
    expect(screen.getByRole("cell", { name: "Acme" })).toBeInTheDocument();
    expect(listAiChanges).toHaveBeenCalledOnce();
    await act(async () => { await vi.advanceTimersByTimeAsync(15_000); });
    expect(screen.getByRole("cell", { name: "Globex" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Needs you (1 pending)" })).toBeInTheDocument();
    expect(listAiChanges).toHaveBeenCalledTimes(2);
    expect(getAiQueueStatus).toHaveBeenCalledTimes(2);
    // A later poll of the same finished run must not trigger another reload.
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    expect(listAllApplications).toHaveBeenCalledTimes(2);
    expect(getAiQueueStatus).toHaveBeenCalledTimes(2);
    view.unmount();
  } finally { vi.useRealTimers(); }
});

test("Needs you shows loading until the initial reviews request settles", async () => {
  vi.mocked(listAllApplications).mockResolvedValue([internship]);
  let finish!: (reviews: []) => void;
  const pending = new Promise<[]>((resolve) => { finish = resolve; });
  vi.mocked(listAllReviews).mockReturnValue(pending);
  render(<App />);
  await screen.findByRole("cell", { name: "Acme" });
  follow(/^Needs you/);
  expect(screen.getByText("Loading reviews…")).toBeInTheDocument();
  expect(screen.queryByText("0 pending")).not.toBeInTheDocument();
  expect(screen.queryByText("No emails need review.")).not.toBeInTheDocument();
  expect(screen.getByRole("link", { name: "Needs you" })).toBeInTheDocument();
  await act(async () => { finish([]); });
  expect(screen.getByText("No emails need review.")).toBeInTheDocument();
  expect(screen.getByRole("link", { name: "Needs you (0 pending)" })).toBeInTheDocument();
});

test("primary navigation switches pages, marks the current one, and keeps the grid's filters", async () => {
  vi.mocked(listAllApplications).mockResolvedValue([internship, coop]);
  render(<App email="a@example.test" onSignOut={vi.fn()} />);
  await screen.findByRole("cell", { name: "Acme" });
  const nav = screen.getByRole("navigation", { name: "Primary" });
  expect(within(nav).getByRole("list")).toBeInTheDocument();
  expect(within(nav).getByRole("link", { name: "Applications (2)" })).toHaveAttribute("aria-current", "page");
  fireEvent.change(screen.getByLabelText("Search"), { target: { value: "platform" } });

  for (const [link, heading] of [["Change log", "Change log"], ["Ignored mail", "Ignored mail"], ["Settings", "Settings"]]) {
    follow(link);
    expect(screen.getByRole("heading", { level: 1, name: heading })).toBeInTheDocument();
    expect(screen.queryByRole("table")).not.toBeInTheDocument();
    expect(within(nav).getByRole("link", { name: link })).toHaveAttribute("aria-current", "page");
    expect(within(nav).getAllByRole("link").filter((item) => item.hasAttribute("aria-current"))).toHaveLength(1);
  }

  follow(/^Applications/);
  expect(screen.getByLabelText("Search")).toHaveValue("platform");
  expect(screen.getByRole("cell", { name: "Globex" })).toBeInTheDocument();
  expect(screen.queryByRole("cell", { name: "Acme" })).not.toBeInTheDocument();
});

test("reload opens the page in the address", async () => {
  window.history.replaceState(null, "", "/#/change-log");
  vi.mocked(listAllApplications).mockResolvedValue([internship]);
  render(<App />);
  expect(await screen.findByRole("heading", { level: 1, name: "Change log" })).toBeInTheDocument();
  expect(screen.getByRole("link", { name: "Change log" })).toHaveAttribute("aria-current", "page");
});

test("Back returns to the previous page", async () => {
  vi.mocked(listAllApplications).mockResolvedValue([internship]);
  render(<App />);
  await screen.findByRole("cell", { name: "Acme" });
  follow("Ignored mail");
  follow("Settings");
  expect(screen.getByRole("heading", { level: 1, name: "Settings" })).toBeInTheDocument();
  act(() => window.history.back());
  expect(await screen.findByRole("heading", { level: 1, name: "Ignored mail" })).toBeInTheDocument();
});

test("an unknown address shows Applications", async () => {
  window.history.replaceState(null, "", "/#/no-such-page");
  vi.mocked(listAllApplications).mockResolvedValue([internship]);
  render(<App />);
  expect(await screen.findByRole("cell", { name: "Acme" })).toBeInTheDocument();
  expect(window.location.hash).toBe("#/applications");
  expect(screen.getByRole("link", { name: "Applications (1)" })).toHaveAttribute("aria-current", "page");
});

test("access denied has no primary navigation", async () => {
  vi.mocked(listAllApplications).mockRejectedValue(new ApiError(403, "Access denied"));
  render(<App email="a@example.test" onSignOut={vi.fn()} />);
  await screen.findByRole("heading", { name: "Access denied" });
  expect(screen.queryByRole("navigation", { name: "Primary" })).not.toBeInTheDocument();
});

test("the Settings page has a single Sync now and announces a sync error once", async () => {
  vi.mocked(listAllApplications).mockResolvedValue([internship]);
  vi.mocked(getGmailConnection).mockResolvedValue({ connected: true, email: "owner@example.test" });
  vi.mocked(getLatestSync).mockResolvedValue({
    run_id: "run-1", mode: "incremental", status: "completed", processed_count: 2,
    started_at: "2026-10-20T12:00:00Z", import_after: null, last_success_at: "2026-10-20T12:01:00Z",
  });
  vi.mocked(startSync).mockRejectedValue(new Error("offline"));
  render(<App email="a@example.test" onSignOut={vi.fn()} />);
  await screen.findByRole("cell", { name: "Acme" });
  follow("Settings");
  expect(await screen.findByText("Sync complete (2 messages processed).")).toBeInTheDocument();

  const syncButtons = screen.getAllByRole("button", { name: "Sync now" });
  expect(syncButtons).toHaveLength(1);
  expect(screen.getByRole("banner")).toContainElement(syncButtons[0]);
  fireEvent.click(syncButtons[0]);
  await waitFor(() => expect(screen.getAllByRole("alert").filter((alert) => alert.textContent === "Could not start sync. Try again.")).toHaveLength(1));
});

test("the plan banner lives on Applications; Settings links to it", async () => {
  vi.mocked(listAllApplications).mockResolvedValue([]);
  vi.mocked(getSettings).mockResolvedValue({
    available_providers: [], hugging_face_host: null, provider: null, key_hint: null, enabled: false,
    key_status: null, requests_today: 0, daily_limit: 50, usage_day: "2026-10-20", auto_apply_mode: "plan",
  });
  vi.mocked(getPlanReport).mockResolvedValue({ analyzed: 2, waiting: 1, report: { counts: {}, reasons: {}, sample: [] } });
  render(<App />);
  expect(await screen.findByText("AI analyzed 2 of 3 emails")).toBeInTheDocument();

  follow("Settings");
  expect(screen.queryByText("AI analyzed 2 of 3 emails")).not.toBeInTheDocument();
  const link = screen.getByRole("link", { name: "Review the plan on Applications" });
  expect(link).toHaveAttribute("href", "#/applications");
  follow(/^Applications/);
  expect(await screen.findByText("AI analyzed 2 of 3 emails")).toBeInTheDocument();
});

test("starting tracking in Settings shows the plan on Applications", async () => {
  vi.mocked(listAllApplications).mockResolvedValue([]);
  vi.mocked(setAutoApplyMode).mockResolvedValue({ auto_apply_mode: "plan" });
  vi.mocked(getPlanReport).mockResolvedValue({ analyzed: 4, waiting: 0, report: { counts: {}, reasons: {}, sample: [] } });
  render(<App />);
  await screen.findByText("No applications yet.");
  follow("Settings");
  fireEvent.click(screen.getByRole("button", { name: "Start automatic tracking (plan first)" }));
  await waitFor(() => expect(setAutoApplyMode).toHaveBeenCalledWith("plan"));
  follow(/^Applications/);
  expect(await screen.findByText("AI analyzed 4 of 4 emails")).toBeInTheDocument();
});

test("returning from Gmail consent opens Settings with the result", async () => {
  window.history.replaceState(null, "", "/?gmail=connected");
  vi.mocked(listAllApplications).mockResolvedValue([internship]);
  render(<App />);
  expect(await screen.findByRole("heading", { level: 1, name: "Settings" })).toBeInTheDocument();
  expect(await screen.findByText("Gmail connected.")).toBeInTheDocument();
  expect(window.location.search).toBe("");
  expect(window.location.hash).toBe("#/settings");
  expect(screen.getByRole("link", { name: "Settings" })).toHaveAttribute("aria-current", "page");
});

const planSettings = (mode: "plan" | "on"): AiSettings => ({
  available_providers: [], hugging_face_host: null, provider: null, key_hint: null, enabled: false,
  key_status: null, requests_today: 0, daily_limit: 50, usage_day: "2026-10-20", auto_apply_mode: mode,
});

test("an applied plan finishes while another page is open, and Applications then shows tracking on", async () => {
  vi.useFakeTimers();
  try {
    vi.mocked(listAllApplications).mockResolvedValue([internship]);
    vi.mocked(getSettings).mockResolvedValue(planSettings("plan"));
    vi.mocked(getPlanReport).mockResolvedValue({ analyzed: 3, waiting: 0, report: { counts: { create: 2, update: 1 }, reasons: {}, sample: [] } });
    vi.mocked(applyPlan).mockResolvedValue({ queued: true });
    const view = render(<App />);
    await act(async () => {});
    await act(async () => {});
    fireEvent.click(screen.getByRole("button", { name: "Review plan" }));
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirm apply" }));
    await act(async () => {});
    expect(screen.getByText("Applying…")).toBeInTheDocument();

    follow("Settings");
    expect(screen.getByText(/waiting for you to approve its plan/)).toBeInTheDocument();
    vi.mocked(getSettings).mockResolvedValue(planSettings("on"));
    await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
    expect(screen.getByText("Automatic tracking is on.")).toBeInTheDocument();

    follow(/^Applications/);
    await act(async () => {});
    expect(screen.queryByRole("region", { name: "AI plan" })).not.toBeInTheDocument();
    expect(screen.queryByText("Applying…")).not.toBeInTheDocument();
    view.unmount();
  } finally { vi.useRealTimers(); }
});

test("returning to Applications re-checks a plan that the server has since applied", async () => {
  vi.mocked(listAllApplications).mockResolvedValue([internship]);
  vi.mocked(getSettings).mockResolvedValue(planSettings("plan"));
  vi.mocked(getPlanReport).mockResolvedValue({ analyzed: 2, waiting: 1, report: { counts: {}, reasons: {}, sample: [] } });
  render(<App />);
  expect(await screen.findByText("AI analyzed 2 of 3 emails")).toBeInTheDocument();

  follow("Settings");
  vi.mocked(getSettings).mockResolvedValue(planSettings("on"));
  follow(/^Applications/);
  await waitFor(() => expect(screen.queryByRole("region", { name: "AI plan" })).not.toBeInTheDocument());
  follow("Settings");
  expect(screen.getByText("Automatic tracking is on.")).toBeInTheDocument();
});

test("a Skip to sheet button is the first Tab stop on Applications and moves focus into the grid (Task 8.2)", async () => {
  vi.mocked(listAllApplications).mockResolvedValue([internship, coop]);
  render(<App />);
  await screen.findByRole("cell", { name: "Acme" });

  const skip = screen.getByRole("button", { name: "Skip to sheet" });
  const tabbable = [...document.querySelectorAll<HTMLElement>("a[href], button, input, select, textarea, [tabindex='0']")]
    .filter((element) => !element.hasAttribute("disabled") && element.tabIndex >= 0);
  expect(tabbable[0]).toBe(skip);
  fireEvent.click(skip);
  const grid = screen.getByRole("table");
  expect(grid).toContainElement(document.activeElement as HTMLElement);
  expect(document.activeElement).toHaveAttribute("tabindex", "0");

  follow("Settings");
  expect(screen.queryByRole("button", { name: "Skip to sheet" })).not.toBeInTheDocument();
});

test("Skip to sheet falls back to the grid region when no cell is a Tab stop (Task 8.2 follow-up)", async () => {
  vi.mocked(listAllApplications).mockResolvedValue([internship]);
  render(<App />);
  await screen.findByRole("cell", { name: "Acme" });
  // As with an empty list: nothing in the grid is in the Tab order.
  document.querySelectorAll(".sheet-grid [tabindex='0']").forEach((element) => element.setAttribute("tabindex", "-1"));
  fireEvent.click(screen.getByRole("button", { name: "Skip to sheet" }));
  expect(screen.getByRole("region", { name: "Applications grid" })).toHaveFocus();
});
