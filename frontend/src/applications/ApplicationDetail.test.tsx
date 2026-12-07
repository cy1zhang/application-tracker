import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";

import {
  ApiError,
  getApplication,
  listApplicationEvents,
  undoAiChange,
  updateApplication,
} from "../api/client";
import type { AiChange, ApplicationEvent } from "../api/types";
import { makeApplication } from "../test/fixtures";
import { ApplicationDetail } from "./ApplicationDetail";

vi.mock("../api/client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../api/client")>();
  return {
    ...actual,
    getApplication: vi.fn(),
    listApplicationEvents: vi.fn(),
    updateApplication: vi.fn(),
    undoAiChange: vi.fn(),
  };
});

const created: ApplicationEvent = {
  event_id: "event-1",
  application_id: "app-1",
  event_type: "created",
  origin: "user",
  occurred_at: "2026-09-20T12:00:00+00:00",
  changes: {
    company: { before: null, after: "Acme" },
    status: { before: null, after: "applied" },
    season: { before: null, after: null },
  },
};

const updated: ApplicationEvent = {
  event_id: "event-2",
  application_id: "app-1",
  event_type: "updated",
  origin: "user",
  occurred_at: "2026-09-21T12:00:00+00:00",
  changes: { status: { before: "applied", after: "interviewing" } },
};

afterEach(() => {
  vi.resetAllMocks();
  vi.useRealTimers();
});

function renderDetail() {
  render(<ApplicationDetail applicationId="app-1" onBack={vi.fn()} />);
}

test("application date uses the local calendar day rather than UTC parsing", async () => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date(2027, 0, 15) }); // a later year, so the year shows
  vi.mocked(getApplication).mockResolvedValue(makeApplication({ application_date: "2026-09-01" }));
  vi.mocked(listApplicationEvents).mockResolvedValue([]);
  renderDetail();
  await screen.findByRole("heading", { name: "Acme · Software Engineer Intern" });
  expect(screen.getByText("Application date").nextElementSibling).toHaveTextContent("Sep 1, 2026");
});

async function startEditingStatus(value: string) {
  fireEvent.click(await screen.findByRole("button", { name: "Edit" }));
  fireEvent.change(screen.getByLabelText("Status"), { target: { value } });
  fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
}

test("shows fields, unknown values, and history", async () => {
  vi.mocked(getApplication).mockResolvedValue(makeApplication({ season: null }));
  vi.mocked(listApplicationEvents).mockResolvedValue([created, updated]);
  renderDetail();

  expect(
    await screen.findByRole("heading", { name: "Acme · Software Engineer Intern" }),
  ).toBeInTheDocument();
  expect(screen.getByText("2027 (season unknown)")).toBeInTheDocument();
  expect(screen.getByText("Company: Acme")).toBeInTheDocument();
  expect(screen.getByText("Status: Applied → Interviewing")).toBeInTheDocument();
  expect(screen.queryByText("Season: Unknown")).not.toBeInTheDocument();
  expect(screen.getByText(/^Created by you/)).toBeInTheDocument();
});

test("shows explicit merge choices in history", async () => {
  vi.mocked(getApplication).mockResolvedValue(makeApplication());
  vi.mocked(listApplicationEvents).mockResolvedValue([{
    event_id: "merge-1", application_id: "app-1", event_type: "merged", origin: "user",
    occurred_at: "2026-09-22T12:00:00+00:00", changes: {},
    merged_application_id: "app-2", merge_resolutions: { status: "keep" },
  }]);
  renderDetail();

  expect(await screen.findByText("Status: chose retained application")).toBeInTheDocument();
});

test("saves only changed fields and shows the new history", async () => {
  vi.mocked(getApplication)
    .mockResolvedValueOnce(makeApplication())
    .mockResolvedValueOnce(makeApplication({ status: "interviewing", version: 2 }));
  vi.mocked(listApplicationEvents)
    .mockResolvedValueOnce([created])
    .mockResolvedValueOnce([created, updated]);
  vi.mocked(updateApplication).mockResolvedValue(
    makeApplication({ status: "interviewing", version: 2 }),
  );
  renderDetail();

  await startEditingStatus("interviewing");

  await waitFor(() =>
    expect(updateApplication).toHaveBeenCalledWith("app-1", {
      expected_version: 1,
      status: "interviewing",
    }),
  );
  expect(
    await screen.findByText("Status: Applied → Interviewing"),
  ).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Edit" })).toBeInTheDocument();
});

test("saving without changes does not call the API", async () => {
  vi.mocked(getApplication).mockResolvedValue(makeApplication());
  vi.mocked(listApplicationEvents).mockResolvedValue([created]);
  renderDetail();

  fireEvent.click(await screen.findByRole("button", { name: "Edit" }));
  fireEvent.click(screen.getByRole("button", { name: "Save changes" }));

  expect(await screen.findByRole("button", { name: "Edit" })).toBeInTheDocument();
  expect(updateApplication).not.toHaveBeenCalled();
});

test("a stale edit keeps the form and offers to reload", async () => {
  vi.mocked(getApplication).mockResolvedValue(makeApplication());
  vi.mocked(listApplicationEvents).mockResolvedValue([created]);
  vi.mocked(updateApplication).mockRejectedValue(
    new ApiError(409, "Application version is stale"),
  );
  renderDetail();

  await startEditingStatus("offer");

  expect(await screen.findByRole("alert")).toHaveTextContent(
    "changed since you opened it",
  );
  expect(screen.getByLabelText("Status")).toHaveValue("offer");

  fireEvent.click(screen.getByRole("button", { name: "Reload latest" }));

  expect(await screen.findByRole("button", { name: "Edit" })).toBeInTheDocument();
  expect(getApplication).toHaveBeenCalledTimes(2);
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
});

test("shows a missing application as an error", async () => {
  vi.mocked(getApplication).mockRejectedValue(
    new ApiError(404, "Application not found"),
  );
  vi.mocked(listApplicationEvents).mockResolvedValue([]);
  renderDetail();

  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Application not found",
  );
});

const aiChange: AiChange = {
  message_id: "msg-1", received_at: "2026-09-22T12:00:00Z", action: "updated", reason: "ai_update",
  application_id: "app-1", changes: { status: { before: "applied", after: "interviewing" } },
  subject: "Synthetic update", sender: "sender@example.test", source_url: null, undone_at: null,
};
const aiEvent: ApplicationEvent = {
  event_id: "gmail#msg-1", application_id: "app-1", event_type: "updated", origin: "ai",
  occurred_at: "2026-09-22T12:00:00+00:00", changes: aiChange.changes, source_message_id: "msg-1",
};
const rulesEvent: ApplicationEvent = { ...aiEvent, event_id: "gmail#msg-0", origin: "rules", source_message_id: "msg-0" };

function entryFor(text: string) {
  return screen.getByText(text).closest("li.history-entry") as HTMLElement;
}

test("history offers Undo next to an AI change that still holds, then reloads", async () => {
  const onAiChanged = vi.fn();
  vi.mocked(getApplication)
    .mockResolvedValueOnce(makeApplication({ status: "interviewing", version: 2 }))
    .mockResolvedValueOnce(makeApplication({ status: "applied", version: 3 }));
  vi.mocked(listApplicationEvents).mockResolvedValue([created, aiEvent]);
  vi.mocked(undoAiChange).mockResolvedValue({ undone: true });
  render(<ApplicationDetail applicationId="app-1" onBack={vi.fn()} aiChanges={[aiChange]} onAiChanged={onAiChanged} />);

  await screen.findByText(/^Updated by AI/);
  expect(within(entryFor("Company: Acme")).queryByRole("button", { name: "Undo" })).not.toBeInTheDocument();
  const undo = within(entryFor("Status: Applied → Interviewing")).getByRole("button", { name: "Undo" });
  expect(undo).toHaveAccessibleDescription(/^Updated by AI/);
  fireEvent.click(undo);
  await waitFor(() => expect(undoAiChange).toHaveBeenCalledWith("msg-1"));
  await waitFor(() => expect(onAiChanged).toHaveBeenCalledTimes(1));
  await waitFor(() => expect(getApplication).toHaveBeenCalledTimes(2));
});

test("no Undo for rules or user changes, undone AI changes, or AI values changed since", async () => {
  vi.mocked(getApplication).mockResolvedValue(makeApplication({ status: "interviewing", version: 2 }));
  vi.mocked(listApplicationEvents).mockResolvedValue([created, rulesEvent, updated]);
  const { unmount } = render(<ApplicationDetail applicationId="app-1" onBack={vi.fn()} aiChanges={[{ ...aiChange, message_id: "msg-0" }]} />);
  await screen.findByText(/^Updated by email rules/);
  expect(screen.queryByRole("button", { name: "Undo" })).not.toBeInTheDocument();
  unmount();

  vi.mocked(listApplicationEvents).mockResolvedValue([aiEvent]);
  const undone = render(<ApplicationDetail applicationId="app-1" onBack={vi.fn()} aiChanges={[{ ...aiChange, undone_at: "2026-09-23T12:00:00Z" }]} />);
  await screen.findByText(/^Updated by AI/);
  expect(screen.queryByRole("button", { name: "Undo" })).not.toBeInTheDocument();
  undone.unmount();

  vi.mocked(getApplication).mockResolvedValue(makeApplication({ status: "offer", version: 3 }));
  render(<ApplicationDetail applicationId="app-1" onBack={vi.fn()} aiChanges={[aiChange]} />);
  await screen.findByText(/^Updated by AI/);
  expect(screen.queryByRole("button", { name: "Undo" })).not.toBeInTheDocument();
});

test("a failed history Undo keeps the undo failure copy", async () => {
  vi.mocked(getApplication).mockResolvedValue(makeApplication({ status: "interviewing", version: 2 }));
  vi.mocked(listApplicationEvents).mockResolvedValue([aiEvent]);
  vi.mocked(undoAiChange).mockRejectedValue(new ApiError(409, "already_undone"));
  render(<ApplicationDetail applicationId="app-1" onBack={vi.fn()} aiChanges={[aiChange]} />);

  fireEvent.click(await screen.findByRole("button", { name: "Undo" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Already undone.");
});

test("undoing a row the AI created closes the history", async () => {
  const onBack = vi.fn();
  const createdByAi: AiChange = { ...aiChange, action: "created", changes: { company: { before: null, after: "Acme" } } };
  vi.mocked(getApplication).mockResolvedValue(makeApplication());
  vi.mocked(listApplicationEvents).mockResolvedValue([{ ...created, event_id: "gmail#msg-1", origin: "ai", source_message_id: "msg-1" }]);
  vi.mocked(undoAiChange).mockResolvedValue({ undone: true });
  render(<ApplicationDetail applicationId="app-1" onBack={onBack} aiChanges={[createdByAi]} />);

  fireEvent.click(await screen.findByRole("button", { name: "Undo" }));
  await waitFor(() => expect(onBack).toHaveBeenCalledTimes(1));
  expect(getApplication).toHaveBeenCalledTimes(1);
});
