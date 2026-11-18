import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import App from "./App";
import {
  ApiError,
  createApplication,
  getApplication,
  listAllApplications,
  listAllReviews,
  listApplicationEvents,
  getAccountStatus,
  getGmailConnection,
  getLatestSync,
  listAiChanges,
  getPlanReport,
  getSettings,
} from "./api/client";
import type { Application } from "./api/types";
import { makeApplication } from "./test/fixtures";

vi.mock("./api/client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./api/client")>();
  return {
    ...actual,
    listAllApplications: vi.fn(),
    listAllReviews: vi.fn(),
    createApplication: vi.fn(),
    getApplication: vi.fn(),
    listApplicationEvents: vi.fn(),
    updateApplication: vi.fn(),
    getAccountStatus: vi.fn(),
    getGmailConnection: vi.fn(),
    getLatestSync: vi.fn(),
    listAiChanges: vi.fn(),
    getPlanReport: vi.fn(),
    getSettings: vi.fn(),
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
});

beforeEach(() => {
  vi.mocked(listAllReviews).mockResolvedValue([]);
  vi.mocked(listAiChanges).mockResolvedValue({ items: [], next_cursor: null });
  vi.mocked(getGmailConnection).mockResolvedValue({ connected: false, email: null });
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

test("shows a pending review count and opens the review queue", async () => {
  vi.mocked(listAllApplications).mockResolvedValue([internship]);
  vi.mocked(listAllReviews).mockResolvedValue([{
    message_id: "message-1",
    reason: "ambiguous_application",
    evidence: "Interview invitation",
    received_at: null,
    thread_id: null,
    source_url: null,
    subject: null,
    sender: null,
    application_id: "app-1",
    proposed_status: "interviewing",
    proposed_season: null,
    proposed_year: null,
  }]);
  render(<App />);

  fireEvent.click(await screen.findByRole("button", { name: /^Activity(?: \(|$)/ }));
  fireEvent.click(await screen.findByRole("tab", { name: "Needs a look (1)" }));
  expect(screen.getByRole("heading", { name: "Needs a look" })).toBeInTheDocument();
  expect(screen.getByText("Interview invitation")).toBeInTheDocument();
});

test("reloads reviews when the review queue is opened", async () => {
  vi.mocked(listAllApplications).mockResolvedValue([internship]);
  render(<App />);
  await screen.findByRole("button", { name: /^Activity(?: \(|$)/ });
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
  fireEvent.click(await screen.findByRole("button", { name: /^Activity(?: \(|$)/ }));
  fireEvent.click(screen.getByRole("tab", { name: "Needs a look (0)" }));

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

  fireEvent.click(await screen.findByRole("button", { name: /^Activity(?: \(|$)/ }));
  fireEvent.click(await screen.findByRole("tab", { name: "Needs a look (0)" }));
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
  expect(screen.getByRole("button", { name: "Sign out" })).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "New application" })).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Retry" })).not.toBeInTheDocument();
});

test("creates an application and opens its detail", async () => {
  vi.mocked(listAllApplications).mockResolvedValue([]);
  vi.mocked(createApplication).mockResolvedValue(internship);
  vi.mocked(getApplication).mockResolvedValue(internship);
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
  fireEvent.click(screen.getByRole("button", { name: "Create application" }));

  expect(
    await screen.findByRole("heading", { name: "Acme · Software Engineer Intern" }),
  ).toBeInTheDocument();
  expect(createApplication).toHaveBeenCalledWith({
    company: "Acme",
    role: "Software Engineer Intern",
    role_type: "unknown",
    season: null,
    year: null,
    status: "applied",
    application_date: null,
  });
});

test("keeps filters after opening a detail and going back", async () => {
  vi.mocked(listAllApplications).mockResolvedValue([internship]);
  vi.mocked(getApplication).mockResolvedValue(internship);
  vi.mocked(listApplicationEvents).mockResolvedValue([]);
  render(<App />);

  fireEvent.change(await screen.findByLabelText("Search"), {
    target: { value: "acme" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Open details for Acme" }));
  fireEvent.click(
    await screen.findByRole("button", { name: "← Back to applications" }),
  );

  expect(await screen.findByLabelText("Search")).toHaveValue("acme");
  expect(listAllApplications).toHaveBeenCalledTimes(2);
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
  vi.mocked(getApplication).mockResolvedValue(internship);
  vi.mocked(listApplicationEvents).mockResolvedValue([]);
  render(<App />);

  async function openAndGoBack() {
    fireEvent.click(await screen.findByRole("button", { name: "Open details for Acme" }));
    fireEvent.click(
      await screen.findByRole("button", { name: "← Back to applications" }),
    );
  }
  await openAndGoBack();
  await openAndGoBack();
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
  fireEvent.click(await screen.findByRole("button", { name: "Settings" }));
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
  fireEvent.click(screen.getByRole("button", { name: "Settings" }));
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


test.each(["completed", "partial", "failed", "reconnect_required"] as const)("sync finishing as %s refreshes applications, review counts and AI changes through Settings", async (status) => {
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
    const view = render(<App />);
    await act(async () => {});
    fireEvent.click(screen.getByRole("button", { name: "Settings" }));
    fireEvent.click(screen.getByRole("button", { name: /^Activity(?: \(|$)/ }));
    await act(async () => {});
    expect(screen.getByRole("cell", { name: "Acme" })).toBeInTheDocument();
    await act(async () => { await vi.advanceTimersByTimeAsync(15_000); });
    expect(screen.getByRole("cell", { name: "Globex" })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "Needs a look (1)" })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "AI changes (1)" })).toBeInTheDocument();
    // A later poll of the same finished run must not trigger another reload.
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    expect(listAllApplications).toHaveBeenCalledTimes(2);
    view.unmount();
  } finally { vi.useRealTimers(); }
});

test("Needs a look shows loading until the initial reviews request settles", async () => {
  vi.mocked(listAllApplications).mockResolvedValue([internship]);
  let finish!: (reviews: []) => void;
  const pending = new Promise<[]>((resolve) => { finish = resolve; });
  vi.mocked(listAllReviews).mockReturnValue(pending);
  render(<App />);
  await screen.findByRole("cell", { name: "Acme" });
  fireEvent.click(screen.getByRole("button", { name: /^Activity(?: \(|$)/ }));
  fireEvent.click(screen.getByRole("tab", { name: /Needs a look/ }));
  expect(screen.getByText("Loading reviews…")).toBeInTheDocument();
  expect(screen.queryByText("0 pending")).not.toBeInTheDocument();
  expect(screen.queryByText("No emails need review.")).not.toBeInTheDocument();
  expect(screen.queryByRole("tab", { name: "Needs a look (0)" })).not.toBeInTheDocument();
  await act(async () => { finish([]); });
  expect(screen.getByText("No emails need review.")).toBeInTheDocument();
});
