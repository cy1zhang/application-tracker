import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { listAiChanges, listApplicationEvents } from "../api/client";
import type { ApplicationEvent } from "../api/types";
import { makeApplication } from "../test/fixtures";
import { Sheet } from "./Sheet";

vi.mock("../api/client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../api/client")>();
  return { ...actual, listAiChanges: vi.fn(), listApplicationEvents: vi.fn() };
});

const acme = makeApplication({ application_id: "a", company: "Acme", status: "oa_received", application_date: null, version: 3 });
const globex = makeApplication({ application_id: "b", company: "Globex", status: "applied" });

const created: ApplicationEvent = {
  event_id: "e1", application_id: "a", event_type: "created", origin: "user", occurred_at: "2026-09-20T12:00:00+00:00",
  changes: {
    company: { before: null, after: "Acme" }, role: { before: null, after: "Software Engineer Intern" },
    status: { before: null, after: "applied" }, season: { before: null, after: null }, year: { before: null, after: null },
  },
};
const byRules: ApplicationEvent = {
  event_id: "e2", application_id: "a", event_type: "updated", origin: "rules", occurred_at: "2026-11-06T09:00:00+00:00",
  changes: { status: { before: "applied", after: "oa_received" } },
  source_message_id: "synthetic-message", thread_id: "synthetic-thread",
};
const cycleByAi: ApplicationEvent = {
  event_id: "e3", application_id: "a", event_type: "updated", origin: "ai", occurred_at: "2026-11-08T09:00:00+00:00",
  changes: { season: { before: null, after: "summer" }, year: { before: null, after: 2027 } },
  source_message_id: "synthetic-message-2",
};

function strip() {
  return screen.getByRole("region", { name: "Selected cell details" });
}

function focusCell(field: string, company: string) {
  fireEvent.focus(screen.getByRole("button", { name: new RegExp(`^Edit ${field}: .*${company}`) }));
}

beforeEach(() => {
  vi.mocked(listAiChanges).mockResolvedValue({ items: [], next_cursor: null });
  vi.mocked(listApplicationEvents).mockImplementation(async (id) => id === "a" ? [created, byRules, cycleByAi] : []);
});

afterEach(() => vi.resetAllMocks());

test("asks for a selection until a cell is active, without loading history", () => {
  render(<Sheet applications={[acme, globex]} reviews={[]} onReload={vi.fn()} mode="off" />);
  expect(strip()).toHaveTextContent("Select a cell to see where its value came from.");
  expect(listApplicationEvents).not.toHaveBeenCalled();
});

test("shows the active cell's reference, field, value and its latest change with the source email", async () => {
  render(<Sheet applications={[acme, globex]} reviews={[]} onReload={vi.fn()} mode="off" />);
  focusCell("Status", "Acme");

  expect(strip()).toHaveTextContent("D1");
  expect(strip()).toHaveTextContent("Status");
  expect(strip()).toHaveTextContent("OA received");
  await waitFor(() => expect(strip()).toHaveTextContent(/Applied\s*→\s*OA received\s*·\s*from email Nov 6\s*·\s*by rules/));
  expect(screen.getByRole("link", { name: "Open email" })).toHaveAttribute("href", "https://mail.google.com/mail/u/0/#all/synthetic-thread");
});

test("labels each changed part of the cycle and leaves out the link without a thread", async () => {
  render(<Sheet applications={[acme, globex]} reviews={[]} onReload={vi.fn()} mode="off" />);
  focusCell("Cycle", "Acme");
  await waitFor(() => expect(strip()).toHaveTextContent(/Season: Unknown\s*→\s*Summer, Year: Unknown\s*→\s*2027\s*·\s*from email Nov 8\s*·\s*by AI/));
  expect(screen.queryByRole("link", { name: "Open email" })).not.toBeInTheDocument();
});

test("a field unchanged since creation shows the creation, and a null value reads Unknown", async () => {
  render(<Sheet applications={[acme, globex]} reviews={[]} onReload={vi.fn()} mode="off" />);
  focusCell("Role", "Acme");
  await waitFor(() => expect(strip()).toHaveTextContent(/Created\s*·\s*Sep 20\s*·\s*by you/));

  focusCell("Applied", "Acme");
  expect(strip()).toHaveTextContent("Unknown");
  await waitFor(() => expect(strip()).toHaveTextContent("No recorded change"));
});

test("history is fetched once per application and reused across its cells", async () => {
  render(<Sheet applications={[acme, globex]} reviews={[]} onReload={vi.fn()} mode="off" />);
  focusCell("Status", "Acme");
  await waitFor(() => expect(strip()).toHaveTextContent("by rules"));
  focusCell("Role", "Acme");
  await waitFor(() => expect(strip()).toHaveTextContent("by you"));
  expect(listApplicationEvents).toHaveBeenCalledTimes(1);

  focusCell("Status", "Globex");
  await waitFor(() => expect(listApplicationEvents).toHaveBeenCalledWith("b"));
  await waitFor(() => expect(strip()).toHaveTextContent("No recorded change"));
});

test("says nothing about who made a change when the origin is missing", async () => {
  vi.mocked(listApplicationEvents).mockResolvedValue([{ ...byRules, origin: undefined as unknown as "rules" }]);
  render(<Sheet applications={[acme]} reviews={[]} onReload={vi.fn()} mode="off" />);
  focusCell("Status", "Acme");
  await waitFor(() => expect(strip()).toHaveTextContent("from email Nov 6"));
  expect(strip()).not.toHaveTextContent(/by /);
});

test("shows a history load failure in the strip", async () => {
  vi.mocked(listApplicationEvents).mockRejectedValue(new Error("offline"));
  render(<Sheet applications={[acme]} reviews={[]} onReload={vi.fn()} mode="off" />);
  focusCell("Status", "Acme");
  await waitFor(() => expect(strip()).toHaveTextContent("Couldn't load history"));
});

test("ignores a merged duplicate's events but keeps the merge itself", async () => {
  // The duplicate's own creation and AI update come after the retained row's rules update; the merge kept
  // the retained status and took the duplicate's role.
  const duplicateCreated: ApplicationEvent = { ...created, event_id: "d1", application_id: "dup", origin: "ai", occurred_at: "2026-11-10T09:00:00+00:00" };
  const duplicateUpdated: ApplicationEvent = { ...byRules, event_id: "d2", application_id: "dup", origin: "ai", occurred_at: "2026-11-12T09:00:00+00:00" };
  const merged: ApplicationEvent = {
    event_id: "e4", application_id: "a", event_type: "merged", origin: "user", occurred_at: "2026-11-20T09:00:00+00:00",
    changes: { role: { before: "Software Engineer Intern", after: "Platform Engineer Intern" } }, merged_application_id: "dup",
  };
  vi.mocked(listApplicationEvents).mockResolvedValue([created, byRules, duplicateCreated, duplicateUpdated, merged]);
  render(<Sheet applications={[acme]} reviews={[]} onReload={vi.fn()} mode="off" />);

  focusCell("Status", "Acme");
  await waitFor(() => expect(strip()).toHaveTextContent(/from email Nov 6\s*·\s*by rules/));
  expect(strip()).not.toHaveTextContent("by AI");

  focusCell("Role", "Acme");
  await waitFor(() => expect(strip()).toHaveTextContent(/Software Engineer Intern\s*→\s*Platform Engineer Intern\s*·\s*Nov 20\s*·\s*by you/));
});

test("View history opens the active row in the inspector, where its changes can be undone", async () => {
  render(<Sheet applications={[acme, globex]} reviews={[]} onReload={vi.fn()} mode="live" />);
  expect(screen.queryByRole("button", { name: "View history" })).not.toBeInTheDocument();
  focusCell("Status", "Acme");
  fireEvent.click(screen.getByRole("button", { name: "View history" }));

  const panel = screen.getByRole("complementary", { name: /^Acme/ });
  expect(panel).toContainElement(document.activeElement as HTMLElement);
  expect(await within(panel).findByRole("list", { name: "History" })).toBeInTheDocument();
  expect(listApplicationEvents).toHaveBeenCalledWith("a");
});
