import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { ApiError, getAiQueueStatus, listAiChanges, listSenderIgnoreRules, updateApplication } from "../api/client";
import type { ReviewItem } from "../api/types";
import { makeApplication } from "../test/fixtures";
import { Sheet } from "./Sheet";

vi.mock("../api/client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../api/client")>();
  return { ...actual, getAiQueueStatus: vi.fn(), listAiChanges: vi.fn(), listSenderIgnoreRules: vi.fn(), updateApplication: vi.fn() };
});

const acme = makeApplication({ application_id: "a", company: "Acme" });
const globex = makeApplication({ application_id: "b", company: "Globex", role: "Platform Co-op", role_type: "co_op" });
const review: ReviewItem = {
  message_id: "synthetic-message", reason: "ambiguous_application", evidence: "Synthetic evidence",
  received_at: null, thread_id: null, source_url: null, subject: null, sender: null,
  application_id: "a", proposed_status: null, proposed_season: null, proposed_year: null,
};
const unparsedReview: ReviewItem = {
  ...review, message_id: "unparsed-message", reason: "unparseable_message",
  subject: "Application received", application_id: null, evidence: "",
  source_url: "https://mail.google.com/mail/u/0/#all/synthetic-message",
};

beforeEach(() => {
  vi.mocked(getAiQueueStatus).mockResolvedValue({ waiting: 0, requests_today: 0, daily_limit: 50, provider_ready: true });
  vi.mocked(listAiChanges).mockResolvedValue({ items: [], next_cursor: null });
  vi.mocked(listSenderIgnoreRules).mockResolvedValue({ version: 0, items: [] });
});

afterEach(() => vi.resetAllMocks());

test("leaves the AI queue summary to the top bar", async () => {
  vi.mocked(getAiQueueStatus).mockResolvedValue({ waiting: 4, requests_today: 50, daily_limit: 50, provider_ready: true });
  render(<Sheet applications={[]} reviews={[]} onReload={vi.fn()} mode="live" />);
  await act(async () => {});
  expect(getAiQueueStatus).not.toHaveBeenCalled();
  expect(screen.queryByText(/waiting for AI/)).not.toBeInTheDocument();
});

test("new application action opens a consistently named form", () => {
  render(<Sheet applications={[]} reviews={[]} onReload={vi.fn()} mode="off" />);
  fireEvent.click(screen.getByRole("button", { name: "New application" }));
  expect(screen.getByRole("heading", { name: "New application" })).toBeInTheDocument();
});

test.each([
  ["needs-you", "Needs you"],
  ["ignored-mail", "Ignored mail"],
  ["change-log", "Change log"],
] as const)("the %s page has its own heading, without the application caption, grid or back link", (page, heading) => {
  render(<Sheet applications={[acme]} reviews={[]} onReload={vi.fn()} mode="off" page={page} />);
  expect(screen.getByRole("heading", { level: 1, name: heading })).toBeInTheDocument();
  expect(screen.queryByText("1 of 1 applications")).not.toBeInTheDocument();
  expect(screen.queryByRole("table")).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "New application" })).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "← Back to applications" })).not.toBeInTheDocument();
});

test("Needs you holds decision reviews; unparsed mail is on Ignored mail", () => {
  const view = render(<Sheet applications={[acme]} reviews={[review, unparsedReview]} onReload={vi.fn()} mode="live" page="needs-you" />);
  expect(screen.getByText("Synthetic evidence")).toBeInTheDocument();
  expect(screen.getByText("1 pending")).toBeInTheDocument();
  expect(screen.queryByText("Application received")).not.toBeInTheDocument();

  view.rerender(<Sheet applications={[acme]} reviews={[review, unparsedReview]} onReload={vi.fn()} mode="live" page="ignored-mail" />);
  expect(screen.getByText("Application received")).toBeInTheDocument();
  expect(screen.queryByText("Synthetic evidence")).not.toBeInTheDocument();
  expect(screen.getByRole("link", { name: "Open email" })).toBeInTheDocument();
  expect(screen.getByRole("button", { name: /^Dismiss / })).toBeInTheDocument();
  expect(screen.getByRole("list", { name: "Senders" })).toBeInTheDocument();
});

test("no page keeps the sheet mounted but shows nothing (another page such as Settings is open)", () => {
  render(<Sheet applications={[acme]} reviews={[review]} onReload={vi.fn()} mode="plan" page={null} />);
  expect(screen.queryByRole("heading")).not.toBeInTheDocument();
  expect(screen.queryByRole("table")).not.toBeInTheDocument();
  expect(screen.queryByRole("region", { name: "AI plan" })).not.toBeInTheDocument();
});

test("entering a page reloads what it shows, but mounting on it does not reload twice", async () => {
  vi.mocked(listAiChanges).mockResolvedValue({ items: [], next_cursor: null });
  const onReload = vi.fn();
  const props = { applications: [acme], reviews: [], onReload, mode: "live" as const };
  const view = render(<Sheet {...props} page="needs-you" />);
  await act(async () => {});
  expect(onReload).not.toHaveBeenCalled();
  expect(listAiChanges).toHaveBeenCalledOnce();

  view.rerender(<Sheet {...props} page="applications" />);
  await act(async () => {});
  expect(onReload).not.toHaveBeenCalled();
  expect(listAiChanges).toHaveBeenCalledOnce();

  view.rerender(<Sheet {...props} page="change-log" />);
  await act(async () => {});
  expect(onReload).not.toHaveBeenCalled();
  expect(listAiChanges).toHaveBeenCalledTimes(2);

  view.rerender(<Sheet {...props} page="ignored-mail" />);
  await act(async () => {});
  expect(onReload).toHaveBeenCalledOnce();
  expect(listAiChanges).toHaveBeenCalledTimes(3);

  view.rerender(<Sheet {...props} page="needs-you" />);
  await act(async () => {});
  expect(onReload).toHaveBeenCalledTimes(2);
  expect(listAiChanges).toHaveBeenCalledTimes(3);
});

test("test_header_click_toggles_sort", () => {
  const sortAcme = makeApplication({ ...acme, status: "rejected", application_date: "2026-04-10" });
  const sortGlobex = makeApplication({ ...globex, status: "interviewing", application_date: "2026-06-10" });
  const early = makeApplication({ application_id: "early", company: "Early", status: "applied", application_date: "2026-01-10" });
  const late = makeApplication({ application_id: "late", company: "Late", status: "offer", application_date: "2026-12-10" });
  render(<Sheet applications={[sortGlobex, sortAcme, late, early]} reviews={[]} onReload={vi.fn()} mode="live" />);
  const company = screen.getByRole("button", { name: "Company" });
  const rows = () => within(screen.getByRole("table")).getAllByRole("row").slice(1).map((row) => within(row).getAllByRole("cell")[0].textContent);

  fireEvent.click(company);
  expect(rows()).toEqual(["Acme", "Early", "Globex", "Late"]);
  fireEvent.click(company);
  expect(rows()).toEqual(["Late", "Globex", "Early", "Acme"]);

  const status = screen.getByRole("button", { name: "Status" });
  fireEvent.click(status);
  expect(rows()).toEqual(["Early", "Globex", "Late", "Acme"]);
  fireEvent.click(status);
  expect(rows()).toEqual(["Acme", "Late", "Globex", "Early"]);

  expect(screen.getAllByRole("columnheader").map((cell) => cell.getAttribute("aria-label") ?? cell.textContent)).toEqual(["Row", "Company", "Role", "Cycle", "Status", "Round", "Role type", "Applied", "Last update", "Actions"]);
});

test("test_search_and_filters_reduce_rows", () => {
  render(<Sheet applications={[acme, globex]} reviews={[]} onReload={vi.fn()} mode="live" />);
  expect(within(screen.getByRole("table")).getAllByRole("row")).toHaveLength(3);

  fireEvent.change(screen.getByLabelText("Search"), { target: { value: "platform" } });
  expect(within(screen.getByRole("table")).getAllByRole("row")).toHaveLength(2);
  expect(screen.getByRole("cell", { name: "Globex" })).toBeInTheDocument();

  fireEvent.click(within(screen.getByRole("group", { name: "Status" })).getByRole("button", { name: "Offer 0" }));
  expect(screen.getByText("No applications match these filters.")).toBeInTheDocument();
});

test("keeps Ollama controls absent when Needs you is open", () => {
  render(<Sheet applications={[acme]} reviews={[review]} onReload={vi.fn()} mode="live" page="needs-you" />);
  expect(screen.queryByRole("button", { name: "Analyze with Ollama" })).not.toBeInTheDocument();
});

test("test_new_row_button_opens_existing_create_form", () => {
  render(<Sheet applications={[]} reviews={[]} onReload={vi.fn()} mode="live" />);
  fireEvent.click(screen.getByRole("button", { name: "New application" }));

  expect(screen.getByRole("heading", { name: "New application" })).toBeInTheDocument();
  expect(screen.getByLabelText("Company")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Create application" })).toBeInTheDocument();
});

test("failed blur save stays visible through page changes and New row until dismissed", async () => {
  vi.mocked(updateApplication).mockRejectedValue(new ApiError(409, "Stale version"));
  const props = { applications: [acme], reviews: [], onReload: vi.fn(), mode: "live" as const };
  const view = render(<Sheet {...props} page="applications" />);
  fireEvent.click(screen.getByRole("button", { name: /^Edit Role: Software Engineer Intern/ }));
  const editor = screen.getByRole("textbox", { name: "Role" });
  fireEvent.change(editor, { target: { value: "Platform Engineer" } });
  fireEvent.blur(editor);
  view.rerender(<Sheet {...props} page="needs-you" />);

  expect(await screen.findByRole("alert")).toHaveTextContent("Couldn't save Role for Acme: Changed elsewhere. Latest loaded; press Enter to save your edit again");
  view.rerender(<Sheet {...props} page={null} />);
  expect(screen.getByRole("alert")).toHaveTextContent("Couldn't save Role for Acme");
  view.rerender(<Sheet {...props} page="applications" />);
  fireEvent.click(screen.getByRole("button", { name: "New application" }));
  expect(screen.getByRole("alert")).toHaveTextContent("Couldn't save Role for Acme: Changed elsewhere. Latest loaded; press Enter to save your edit again");
  fireEvent.click(screen.getByRole("button", { name: "Dismiss save error for Role" }));
  await waitFor(() => expect(screen.queryByRole("alert")).not.toBeInTheDocument());
});

test("save error clears when its cell is edited again", async () => {
  vi.mocked(updateApplication).mockRejectedValue(new ApiError(409, "Stale version"));
  render(<Sheet applications={[acme]} reviews={[]} onReload={vi.fn()} mode="live" />);
  fireEvent.click(screen.getByRole("button", { name: /^Edit Role: Software Engineer Intern/ }));
  const editor = screen.getByRole("textbox", { name: "Role" });
  fireEvent.change(editor, { target: { value: "Platform Engineer" } });
  fireEvent.keyDown(editor, { key: "Enter" });
  await waitFor(() => expect(screen.getAllByRole("alert")[0]).toHaveTextContent("Couldn't save Role for Acme"));
  expect(editor).toHaveValue("Platform Engineer");
  fireEvent.keyDown(editor, { key: "Escape" });
  fireEvent.click(screen.getByRole("button", { name: /^Edit Role: Software Engineer Intern/ }));
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
});

test("ordinary save failure persists after leaving the grid", async () => {
  vi.mocked(updateApplication).mockRejectedValue(new ApiError(503, "Save unavailable"));
  render(<Sheet applications={[acme]} reviews={[]} onReload={vi.fn()} mode="live" />);
  fireEvent.click(screen.getByRole("button", { name: /^Edit Role: Software Engineer Intern/ }));
  const editor = screen.getByRole("textbox", { name: "Role" });
  fireEvent.change(editor, { target: { value: "Platform Engineer" } });
  fireEvent.blur(editor, { relatedTarget: screen.getByRole("button", { name: "New application" }) });
  fireEvent.click(screen.getByRole("button", { name: "New application" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Couldn't save Role for Acme: Save unavailable");
});

test("the Applications page has no tabs, and filters survive visiting other pages", () => {
  const props = { applications: [acme, globex], reviews: [review], onReload: vi.fn(), mode: "live" as const };
  const view = render(<Sheet {...props} />);
  expect(screen.getByRole("heading", { level: 1, name: "Applications" })).toBeInTheDocument();
  expect(screen.queryByRole("tablist")).not.toBeInTheDocument();
  expect(screen.queryByRole("tab")).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: /^Activity/ })).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Settings" })).not.toBeInTheDocument();
  expect(screen.queryByRole("columnheader", { name: "Type" })).not.toBeInTheDocument();
  expect(screen.queryByLabelText("Role type")).not.toBeInTheDocument();
  fireEvent.change(screen.getByLabelText("Search"), { target: { value: "platform" } });

  view.rerender(<Sheet {...props} page="needs-you" />);
  expect(screen.getByText("Synthetic evidence")).toBeInTheDocument();
  view.rerender(<Sheet {...props} page={null} />);
  view.rerender(<Sheet {...props} page="applications" />);
  expect(screen.getByLabelText("Search")).toHaveValue("platform");
  expect(screen.getByText("1 of 2 applications")).toBeInTheDocument();
});
