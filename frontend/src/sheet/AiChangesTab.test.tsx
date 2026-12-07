import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { ApiError, listAiChanges, listSenderIgnoreRules, reconsiderAiChange, undoAiChange } from "../api/client";
import { makeApplication } from "../test/fixtures";
import { Sheet } from "./Sheet";

vi.mock("../api/client", async (importOriginal) => ({
  ...await importOriginal<typeof import("../api/client")>(),
  listAiChanges: vi.fn(), undoAiChange: vi.fn(), reconsiderAiChange: vi.fn(), listSenderIgnoreRules: vi.fn(),
}));

const application = makeApplication({ application_id: "app-1", company: "Acme", status: "interviewing" });
const update = {
  message_id: "msg-1", received_at: "2026-10-21T12:00:00Z", action: "updated" as const,
  reason: "ai_update", application_id: "app-1", changes: { status: { before: "applied", after: "interviewing" } },
  subject: "Synthetic update", sender: "sender@example.test", source_url: "https://mail.google.com/mail/u/0/#all/msg-1", undone_at: null,
};

beforeEach(() => {
  vi.mocked(listSenderIgnoreRules).mockResolvedValue({ version: 0, items: [] });
});
afterEach(() => vi.resetAllMocks());

test("test_undo_calls_api_and_reloads", async () => {
  vi.mocked(listAiChanges)
    .mockResolvedValueOnce({ items: [update], next_cursor: null })
    .mockResolvedValue({ items: [{ ...update, undone_at: "2026-10-22T12:00:00Z" }], next_cursor: null });
  vi.mocked(undoAiChange).mockResolvedValue({ undone: true });
  const onReload = vi.fn();
  render(<Sheet applications={[application]} reviews={[]} onReload={onReload} mode="live" page="change-log" />);

  expect(await screen.findByText("Acme → Interviewing")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Undo" }));
  await waitFor(() => expect(undoAiChange).toHaveBeenCalledWith("msg-1"));
  await waitFor(() => expect(onReload).toHaveBeenCalledTimes(1));
  expect(await screen.findByText("Already undone.")).toBeInTheDocument();
});

test("test_undo_changed_since_message", async () => {
  vi.mocked(listAiChanges).mockResolvedValue({ items: [update], next_cursor: null });
  vi.mocked(undoAiChange).mockRejectedValue(new ApiError(409, "changed_since"));
  render(<Sheet applications={[application]} reviews={[]} onReload={vi.fn()} mode="live" page="change-log" />);
  fireEvent.click(await screen.findByRole("button", { name: "Undo" }));

  expect(await screen.findByRole("alert")).toHaveTextContent("This cell changed after the AI set it.");
});

test("Ignored mail loads every page of ignored mail into sender groups", async () => {
  const first = Array.from({ length: 50 }, (_, index) => ({ ...update, message_id: `msg-${index}`, action: "ignored" as const, reason: "not_application:job_alert" }));
  vi.mocked(listAiChanges).mockImplementation(async (cursor) => cursor
    ? { items: [{ ...update, message_id: "msg-50", action: "ignored", reason: "not_application:newsletter_or_event", sender: "news@devconf.example" }], next_cursor: null }
    : { items: first, next_cursor: "next-page" });
  render(<Sheet applications={[application]} reviews={[]} onReload={vi.fn()} mode="live" page="ignored-mail" />);

  const senders = await screen.findByRole("list", { name: "Senders" });
  await waitFor(() => expect(within(senders).getByRole("listitem", { name: "news@devconf.example, 1 email" })).toBeInTheDocument());
  expect(within(senders).getByRole("listitem", { name: "sender@example.test, 50 emails" })).toBeInTheDocument();
  expect(within(senders).getByText("Newsletter or event")).toBeInTheDocument();
});

test("test_reconsider_on_ignored_line", async () => {
  vi.mocked(listAiChanges).mockResolvedValue({ items: [{ ...update, action: "ignored", reason: "not_application:job_alert" }], next_cursor: null });
  vi.mocked(reconsiderAiChange).mockResolvedValue({ queued: true });
  const onReload = vi.fn();
  render(<Sheet applications={[application]} reviews={[]} onReload={onReload} mode="live" page="ignored-mail" />);

  expect(await screen.findByText("Job alert")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: /^This was an application: / }));
  await waitFor(() => expect(reconsiderAiChange).toHaveBeenCalledWith("msg-1"));
  await waitFor(() => expect(onReload).toHaveBeenCalledTimes(1));
});

test("an update with several fields uses its stage in the summary", async () => {
  vi.mocked(listAiChanges).mockResolvedValue({
    items: [{ ...update, changes: {
      role: { before: "Software Engineer Intern", after: "Platform Engineer Intern" },
      status: { before: "applied", after: "interviewing" },
    } }], next_cursor: null,
  });
  render(<Sheet applications={[application]} reviews={[]} onReload={vi.fn()} mode="live" page="change-log" />);

  expect(await screen.findByText("Acme → Interviewing")).toBeInTheDocument();
});


test("refreshes AI changes each time Change log is entered", async () => {
  vi.mocked(listAiChanges).mockResolvedValueOnce({ items: [], next_cursor: null })
    .mockResolvedValueOnce({ items: [update], next_cursor: null })
    .mockResolvedValue({ items: [{ ...update, undone_at: "2026-10-22T12:00:00Z" }], next_cursor: null });
  const props = { applications: [application], reviews: [], onReload: vi.fn(), mode: "live" as const };
  const view = render(<Sheet {...props} />);
  await act(async () => {});
  view.rerender(<Sheet {...props} page="change-log" />);
  expect(await screen.findByText("Acme → Interviewing")).toBeInTheDocument();
  view.rerender(<Sheet {...props} page="applications" />);
  view.rerender(<Sheet {...props} page="change-log" />);
  expect(await screen.findByText("Already undone.")).toBeInTheDocument();
});

test("Change log lists created and updated changes, and ignored mail stays on Ignored mail", async () => {
  vi.mocked(listAiChanges).mockResolvedValue({ items: [
    update,
    { ...update, message_id: "msg-2", action: "ignored", reason: "not_application:job_alert", application_id: null, changes: {} },
  ], next_cursor: null });
  const props = { applications: [application], reviews: [], onReload: vi.fn(), mode: "live" as const };
  const view = render(<Sheet {...props} page="change-log" />);
  expect(await screen.findByText("Acme → Interviewing")).toBeInTheDocument();
  expect(screen.queryByText(/job alert/i)).not.toBeInTheDocument();
  view.rerender(<Sheet {...props} page="ignored-mail" />);
  expect(await screen.findByText("Job alert")).toBeInTheDocument();
  expect(screen.queryByText("Acme → Interviewing")).not.toBeInTheDocument();
});

test("retries a failed AI changes load from Change log", async () => {
  vi.mocked(listAiChanges).mockRejectedValue(new Error("Feed unavailable"));
  render(<Sheet applications={[application]} reviews={[]} onReload={vi.fn()} mode="live" page="change-log" />);
  expect(await screen.findByRole("alert")).toHaveTextContent("Feed unavailable");
  vi.mocked(listAiChanges).mockResolvedValue({ items: [update], next_cursor: null });
  fireEvent.click(screen.getByRole("button", { name: "Retry AI changes" }));
  expect(await screen.findByText("Acme → Interviewing")).toBeInTheDocument();
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
});
