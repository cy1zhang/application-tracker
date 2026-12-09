import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import {
  ApiError,
  addSenderIgnoreRule,
  deleteSenderIgnoreRule,
  dismissReviews,
  listSenderIgnoreRules,
  reconsiderAiChange,
  resolveReview,
} from "../api/client";
import type { AiChange, ReviewItem, SenderIgnoreRules } from "../api/types";
import { makeApplication } from "../test/fixtures";
import { IgnoredMail } from "./IgnoredMail";

vi.mock("../api/client", async (importOriginal) => ({
  ...await importOriginal<typeof import("../api/client")>(),
  listSenderIgnoreRules: vi.fn(),
  addSenderIgnoreRule: vi.fn(),
  deleteSenderIgnoreRule: vi.fn(),
  dismissReviews: vi.fn(),
  reconsiderAiChange: vi.fn(),
  resolveReview: vi.fn(),
  getApplication: vi.fn(),
}));

const noRules: SenderIgnoreRules = { version: 0, items: [] };

beforeEach(() => {
  vi.mocked(listSenderIgnoreRules).mockResolvedValue(noRules);
});
afterEach(() => vi.resetAllMocks());

const unreadable = (id: string, sender: string, overrides: Partial<ReviewItem> = {}): ReviewItem => ({
  message_id: id, reason: "unparseable_message", subject: "Weekly picks", sender, evidence: "",
  received_at: "2026-11-20T10:00:00Z", thread_id: null, source_url: `https://mail.google.com/mail/u/0/#all/${id}`,
  application_id: null, proposed_status: null, proposed_season: null, proposed_year: null, review_version: 0,
  ...overrides,
});

const ignored = (id: string, sender: string, reason: string, overrides: Partial<AiChange> = {}): AiChange => ({
  message_id: id, received_at: "2026-11-21T10:00:00Z", action: "ignored", reason, application_id: null, changes: {},
  subject: "30% off monitors this weekend", sender, source_url: null, undone_at: null, ...overrides,
});

function renderPage(props: Partial<Parameters<typeof IgnoredMail>[0]> = {}) {
  const onChanged = vi.fn().mockResolvedValue(undefined);
  const onReviewsChanged = vi.fn().mockResolvedValue(undefined);
  const view = render(
    <IgnoredMail
      reviews={[]} changes={[]} applications={[]} loading={false} error={null}
      onRetry={vi.fn()} onChanged={onChanged} onReviewsChanged={onReviewsChanged} {...props}
    />,
  );
  return { ...view, onChanged, onReviewsChanged };
}

const group = (sender: string) => screen.getByRole("listitem", { name: new RegExp(`^${sender.replace(/[.]/g, "\\.")}`) });

test("merges unreadable and ignored mail, grouped by sender, mail needing a decision first", async () => {
  renderPage({
    reviews: [unreadable("u1", "Job Portal <no-reply@jobs-portal.example>", { subject: "Application received", evidence: "Thanks for your interest", received_at: "2026-11-02T10:00:00Z" })],
    changes: [
      ignored("a1", "Deskgear <offers@deskgear-shop.example>", "filtered:marketing"),
      ignored("a2", "offers@deskgear-shop.example", "filtered:marketing", { subject: "Last chance: desk lamps", received_at: "2026-11-15T10:00:00Z" }),
      ignored("a3", "news@devconf.example", "not_application:newsletter_or_event", { subject: "Call for speakers closes Friday", received_at: "2026-11-18T10:00:00Z" }),
    ],
  });
  await act(async () => {});

  expect(screen.getByRole("heading", { level: 1, name: "Ignored mail" })).toBeInTheDocument();
  expect(screen.getByText(/1 couldn't be read and needs a look · 3 ignored automatically/)).toBeInTheDocument();
  const groups = within(screen.getByRole("list", { name: "Senders" })).getAllByRole("listitem", { name: /emails?$/ });
  expect(groups.map((item) => item.getAttribute("aria-label"))).toEqual([
    "no-reply@jobs-portal.example, 1 email",
    "offers@deskgear-shop.example, 2 emails",
    "news@devconf.example, 1 email",
  ]);
  const portal = groups[0];
  expect(within(portal).getByText("Couldn't read")).toBeInTheDocument();
  expect(within(portal).getByText("Application received")).toBeInTheDocument();
  expect(within(portal).getByText("— Thanks for your interest")).toBeInTheDocument();
  expect(within(portal).getByText("Nov 2")).toBeInTheDocument();
  expect(within(portal).getByRole("link", { name: "Open email" })).toHaveAttribute("href", "https://mail.google.com/mail/u/0/#all/u1");
  const shop = groups[1];
  expect(within(shop).getAllByText("Promotion")).toHaveLength(2);
  expect(within(shop).getAllByText("by filter")).toHaveLength(2);
  expect(within(shop).getAllByRole("listitem").map((item) => item.textContent)).toEqual([
    expect.stringContaining("30% off monitors"), expect.stringContaining("Last chance"),
  ]);
  expect(within(groups[2]).getByText("Newsletter or event")).toBeInTheDocument();
  expect(within(groups[2]).getByText("by AI")).toBeInTheDocument();
  expect(screen.queryByText(/Ignored: /)).not.toBeInTheDocument();
});

test("a sender with many emails shows three, and the toggle stays in place and keeps focus", () => {
  const changes = Array.from({ length: 5 }, (_, index) => ignored(`a${index}`, "alerts@jobboard.example", "filtered:job_alert", {
    subject: `Alert ${index}`, received_at: `2026-11-1${index}T10:00:00Z`,
  }));
  renderPage({ changes });

  const entries = () => within(group("alerts@jobboard.example")).getAllByRole("listitem");
  expect(entries()).toHaveLength(3);
  const toggle = screen.getByRole("button", { name: "Show 2 more from this sender" });
  expect(toggle).toHaveAttribute("aria-expanded", "false");
  toggle.focus();
  fireEvent.click(toggle);
  expect(entries()).toHaveLength(5);
  expect(toggle).toHaveFocus();
  expect(toggle).toHaveAttribute("aria-expanded", "true");
  expect(toggle).toHaveTextContent("Show fewer");
});

test("This was an application on AI-ignored mail asks for another look and says so", async () => {
  vi.mocked(reconsiderAiChange).mockResolvedValue({ queued: true });
  const { onChanged } = renderPage({ changes: [ignored("a1", "news@devconf.example", "not_application:other")] });

  fireEvent.click(screen.getByRole("button", { name: "This was an application: 30% off monitors this weekend" }));
  await waitFor(() => expect(reconsiderAiChange).toHaveBeenCalledWith("a1"));
  const notice = await screen.findByRole("status");
  expect(notice).toHaveTextContent("Sent for another look.");
  expect(notice).toHaveFocus();
  expect(onChanged).toHaveBeenCalledOnce();
  expect(screen.queryByRole("button", { name: /^This was an application/ })).not.toBeInTheDocument();
  expect(screen.getByText("Sent for another look")).toBeInTheDocument();
});

test("This was an application on unreadable mail opens the triage card to attach or create", async () => {
  vi.mocked(resolveReview).mockResolvedValue({ message_id: "u1", action: "attach", application_id: "h1" });
  const halcyon = makeApplication({ application_id: "h1", company: "Halcyon Bio", role: "Research Intern", version: 4 });
  const { onReviewsChanged } = renderPage({ reviews: [unreadable("u1", "talent@halcyon-bio.example")], applications: [halcyon] });

  const open = screen.getByRole("button", { name: "This was an application: Weekly picks" });
  expect(open).toHaveAttribute("aria-expanded", "false");
  fireEvent.click(open);
  expect(open).toHaveAttribute("aria-expanded", "true");
  const card = screen.getByRole("article", { name: "Is this for your Halcyon Bio · Research Intern row?" });
  expect(within(card).getByRole("button", { name: "Create new row" })).toBeInTheDocument();
  fireEvent.click(within(card).getByRole("button", { name: "Attach to Halcyon Bio · Research Intern" }));

  await waitFor(() => expect(resolveReview).toHaveBeenCalledWith("u1", { action: "attach", application_id: "h1", expected_version: 4 }));
  expect(onReviewsChanged).toHaveBeenCalledOnce();
  expect(await screen.findByRole("status")).toHaveTextContent("Attached to Halcyon Bio · Research Intern.");
});

test("unreadable mail can be dismissed from its row", async () => {
  vi.mocked(resolveReview).mockResolvedValue({ message_id: "u1", action: "reject", application_id: null });
  const { onReviewsChanged } = renderPage({ reviews: [unreadable("u1", "someone@else.example")] });

  fireEvent.click(screen.getByRole("button", { name: "Dismiss Weekly picks" }));
  await waitFor(() => expect(resolveReview).toHaveBeenCalledWith("u1", { action: "reject" }));
  expect(onReviewsChanged).toHaveBeenCalledOnce();
  expect(await screen.findByRole("status")).toHaveTextContent("Dismissed. Your sheet was not changed.");
});

test("Always ignore offers the bare address or the whole domain, and saves with the rule-set version", async () => {
  vi.mocked(listSenderIgnoreRules).mockResolvedValue({ version: 3, items: [] });
  const saved: SenderIgnoreRules = { version: 4, items: [{ rule_id: "r1", kind: "domain", value: "deskgear-shop.example", created_at: "2026-12-01T00:00:00Z" }] };
  vi.mocked(addSenderIgnoreRule).mockResolvedValue(saved);
  renderPage({ changes: [ignored("a1", "Deskgear <Offers@Deskgear-Shop.example>", "filtered:marketing")] });
  await waitFor(() => expect(listSenderIgnoreRules).toHaveBeenCalled());
  await act(async () => {});

  const button = within(group("offers@deskgear-shop.example")).getByRole("button", { name: "Always ignore offers@deskgear-shop.example" });
  fireEvent.click(button);
  expect(button).toHaveAttribute("aria-expanded", "true");
  const choice = screen.getByRole("group", { name: "Always ignore offers@deskgear-shop.example" });
  expect(within(choice).getByText(/Mail already here stays/)).toBeInTheDocument();
  expect(within(choice).getByRole("button", { name: "Only offers@deskgear-shop.example" })).toBeInTheDocument();
  fireEvent.click(within(choice).getByRole("button", { name: "Everything from deskgear-shop.example" }));

  await waitFor(() => expect(addSenderIgnoreRule).toHaveBeenCalledWith("domain", "deskgear-shop.example", 3));
  expect(await screen.findByRole("status")).toHaveTextContent("New mail from anyone at deskgear-shop.example will be ignored automatically.");
  const shop = group("offers@deskgear-shop.example");
  expect(within(shop).getByText("Always ignored: everything from deskgear-shop.example")).toBeInTheDocument();
  expect(within(shop).queryByRole("button", { name: /^Always ignore/ })).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Stop ignoring deskgear-shop.example" })).toBeInTheDocument();
});

test("webmail senders are offered an address rule only, with the reason", async () => {
  vi.mocked(addSenderIgnoreRule).mockResolvedValue({ version: 1, items: [{ rule_id: "r1", kind: "address", value: "pat.example@gmail.com", created_at: "2026-12-01T00:00:00Z" }] });
  renderPage({ changes: [ignored("a1", "Pat <pat.example@gmail.com>", "not_application:other")] });
  await waitFor(() => expect(listSenderIgnoreRules).toHaveBeenCalled());
  await act(async () => {});

  fireEvent.click(screen.getByRole("button", { name: "Always ignore pat.example@gmail.com" }));
  const choice = screen.getByRole("group", { name: "Always ignore pat.example@gmail.com" });
  expect(within(choice).queryByRole("button", { name: /Everything from/ })).not.toBeInTheDocument();
  expect(within(choice).getByText(/gmail\.com is shared by many people/)).toBeInTheDocument();
  fireEvent.click(within(choice).getByRole("button", { name: "Only pat.example@gmail.com" }));
  await waitFor(() => expect(addSenderIgnoreRule).toHaveBeenCalledWith("address", "pat.example@gmail.com", 0));
});

test("a stale rule-set version is re-read and the add retried once", async () => {
  vi.mocked(listSenderIgnoreRules).mockResolvedValueOnce(noRules).mockResolvedValue({ version: 2, items: [] });
  vi.mocked(addSenderIgnoreRule)
    .mockRejectedValueOnce(new ApiError(409, "Sender ignore rules changed"))
    .mockResolvedValue({ version: 3, items: [{ rule_id: "r1", kind: "address", value: "news@devconf.example", created_at: "2026-12-01T00:00:00Z" }] });
  renderPage({ changes: [ignored("a1", "news@devconf.example", "not_application:other")] });
  await waitFor(() => expect(listSenderIgnoreRules).toHaveBeenCalledOnce());

  fireEvent.click(screen.getByRole("button", { name: "Always ignore news@devconf.example" }));
  fireEvent.click(screen.getByRole("button", { name: "Only news@devconf.example" }));
  await waitFor(() => expect(addSenderIgnoreRule).toHaveBeenLastCalledWith("address", "news@devconf.example", 2));
  expect(addSenderIgnoreRule).toHaveBeenCalledTimes(2);
  expect(await screen.findByRole("status")).toHaveTextContent("New mail from news@devconf.example will be ignored automatically.");
});

test("a failed rule save is reported and nothing claims success", async () => {
  vi.mocked(addSenderIgnoreRule).mockRejectedValue(new ApiError(422, "Too many sender ignore rules"));
  renderPage({ changes: [ignored("a1", "news@devconf.example", "not_application:other")] });
  await waitFor(() => expect(listSenderIgnoreRules).toHaveBeenCalled());
  await act(async () => {});

  fireEvent.click(screen.getByRole("button", { name: "Always ignore news@devconf.example" }));
  fireEvent.click(screen.getByRole("button", { name: "Only news@devconf.example" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Couldn't save the rule: Too many sender ignore rules");
  expect(screen.queryByRole("status")).not.toBeInTheDocument();
});

test("Stop ignoring removes the rule with the current version", async () => {
  vi.mocked(listSenderIgnoreRules).mockResolvedValue({ version: 5, items: [{ rule_id: "r9", kind: "address", value: "news@devconf.example", created_at: "2026-12-01T00:00:00Z" }] });
  vi.mocked(deleteSenderIgnoreRule).mockResolvedValue({ version: 6, items: [] });
  renderPage({ changes: [ignored("a1", "news@devconf.example", "filtered:sender_ignored")] });

  const stop = await screen.findByRole("button", { name: "Stop ignoring news@devconf.example" });
  expect(within(group("news@devconf.example")).getByText("Always ignored: this address")).toBeInTheDocument();
  fireEvent.click(stop);
  await waitFor(() => expect(deleteSenderIgnoreRule).toHaveBeenCalledWith("r9", 5));
  expect(await screen.findByRole("status")).toHaveTextContent("Stopped ignoring news@devconf.example.");
  expect(within(group("news@devconf.example")).getByRole("button", { name: "Always ignore news@devconf.example" })).toBeInTheDocument();
});

test("rules that fail to load leave the page usable and offer a retry", async () => {
  vi.mocked(listSenderIgnoreRules).mockRejectedValueOnce(new ApiError(0, "Could not reach the server.")).mockResolvedValue(noRules);
  renderPage({ changes: [ignored("a1", "news@devconf.example", "not_application:other")] });

  expect(await screen.findByText(/Couldn't load your sender rules: Could not reach the server\./)).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "This was an application: 30% off monitors this weekend" })).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Retry loading rules" }));
  await waitFor(() => expect(screen.queryByText(/Couldn't load your sender rules/)).not.toBeInTheDocument());
});

const shopRule: SenderIgnoreRules = { version: 1, items: [{ rule_id: "r1", kind: "domain", value: "shop.example", created_at: "2026-12-01T00:00:00Z" }] };

const bulkSetup = () => ({
  reviews: [
    unreadable("ruled", "Shop <deals@shop.example>"),
    unreadable("ruled-sub", "news@mail.shop.example"),
    unreadable("ruled-2", "deals@shop.example"),
    unreadable("prior-filtered", "alerts@jobboard.example"),
    unreadable("unknown", "someone@else.example"),
    unreadable("wording", "deals@shop.example", { subject: "Your application to Lumen" }),
  ],
  changes: [ignored("c1", "alerts@jobboard.example", "filtered:job_alert")],
});

test("Dismiss all non-recruiting counts only mail your own sender rules cover, lists the senders and asks first", async () => {
  vi.mocked(listSenderIgnoreRules).mockResolvedValue(shopRule);
  renderPage(bulkSetup());

  const bulk = await screen.findByRole("button", { name: "Dismiss 3 non-recruiting" });
  fireEvent.click(bulk);
  expect(bulk).toHaveAttribute("aria-expanded", "true");
  const confirm = screen.getByRole("group", { name: /Dismiss 3 unreadable emails from senders you chose to always ignore\?/ });
  // Task 8.2 (app-use p8): the confirm takes focus, as the rule-scope panel does.
  expect(confirm).toHaveFocus();
  expect(within(confirm).getByText(/your sheet won't change/)).toBeInTheDocument();
  expect(within(within(confirm).getByRole("list", { name: "Senders to dismiss" })).getAllByRole("listitem").map((item) => item.textContent)).toEqual([
    "deals@shop.example · 2 emails", "news@mail.shop.example · 1 email",
  ]);
  expect(dismissReviews).not.toHaveBeenCalled();
  fireEvent.click(within(confirm).getByRole("button", { name: "Cancel" }));
  expect(screen.queryByRole("group", { name: /Dismiss 3 unreadable emails/ })).not.toBeInTheDocument();
  expect(bulk).toHaveFocus();
});

test("an address with earlier filtered or AI-ignored mail but no rule is not eligible for bulk dismiss", async () => {
  renderPage({
    reviews: [unreadable("u1", "recruiter@devconf.example", { subject: "Quick chat Thursday?" }), unreadable("u2", "no-reply@ats.example", { subject: null })],
    changes: [
      ignored("c1", "recruiter@devconf.example", "not_application:newsletter_or_event"),
      ignored("c2", "no-reply@ats.example", "not_application:other"),
      ignored("c3", "no-reply@ats.example", "filtered:job_alert"),
    ],
  });
  await waitFor(() => expect(listSenderIgnoreRules).toHaveBeenCalled());
  await act(async () => {});
  await act(async () => {});
  expect(screen.queryByRole("button", { name: /non-recruiting/ })).not.toBeInTheDocument();
});

const ruledReviews = (count: number) => Array.from({ length: count }, (_, index) => unreadable(`u${index}`, "deals@shop.example", { review_version: index === 0 ? 2 : 0 }));

test("bulk dismiss sends batches of at most 100 and reports partial results honestly", async () => {
  vi.mocked(listSenderIgnoreRules).mockResolvedValue(shopRule);
  vi.mocked(dismissReviews).mockImplementation(async (items) => items.map((item, index) => ({
    message_id: item.message_id,
    result: item.message_id === "u7" ? "version_conflict" as const : index === 0 && items.length === 50 ? "not_found" as const : "dismissed" as const,
  })));
  const { onReviewsChanged } = renderPage({ reviews: ruledReviews(150) });

  fireEvent.click(await screen.findByRole("button", { name: "Dismiss 150 non-recruiting" }));
  fireEvent.click(screen.getByRole("button", { name: "Dismiss 150" }));

  await waitFor(() => expect(dismissReviews).toHaveBeenCalledTimes(2));
  expect(vi.mocked(dismissReviews).mock.calls.map(([items]) => items.length)).toEqual([100, 50]);
  expect(vi.mocked(dismissReviews).mock.calls[0][0][0]).toEqual({ message_id: "u0", expected_review_version: 2 });
  const notice = await screen.findByRole("status");
  expect(notice).toHaveTextContent("Dismissed 148 emails. 1 changed since this page loaded and was left alone. 1 was already gone. Your sheet was not changed.");
  expect(notice).toHaveFocus();
  expect(onReviewsChanged).toHaveBeenCalledOnce();
});

test("a failed batch stops the bulk dismiss and says how many may not have been dismissed", async () => {
  vi.mocked(listSenderIgnoreRules).mockResolvedValue(shopRule);
  vi.mocked(dismissReviews)
    .mockImplementationOnce(async (items) => items.map((item) => ({ message_id: item.message_id, result: "dismissed" as const })))
    .mockRejectedValueOnce(new ApiError(0, "Could not reach the server."));
  const { onReviewsChanged } = renderPage({ reviews: ruledReviews(120) });

  fireEvent.click(await screen.findByRole("button", { name: "Dismiss 120 non-recruiting" }));
  fireEvent.click(screen.getByRole("button", { name: "Dismiss 120" }));

  expect(await screen.findByRole("alert")).toHaveTextContent("Dismissed 100 emails. 20 may not have been dismissed: Could not reach the server.");
  expect(onReviewsChanged).toHaveBeenCalledOnce();
});

test("row actions are disabled while a bulk dismiss is running", async () => {
  vi.mocked(listSenderIgnoreRules).mockResolvedValue(shopRule);
  let finish: (value: { message_id: string; result: "dismissed" }[]) => void = () => {};
  vi.mocked(dismissReviews).mockReturnValue(new Promise((resolve) => { finish = resolve; }));
  renderPage({ reviews: ruledReviews(1), changes: [ignored("a1", "news@devconf.example", "not_application:other")] });

  fireEvent.click(await screen.findByRole("button", { name: "Dismiss 1 non-recruiting" }));
  fireEvent.click(screen.getByRole("button", { name: "Dismiss 1" }));
  await waitFor(() => expect(dismissReviews).toHaveBeenCalled());
  expect(screen.getByRole("button", { name: "Dismiss Weekly picks" })).toBeDisabled();
  expect(within(group("news@devconf.example")).getByRole("button", { name: "This was an application: 30% off monitors this weekend" })).toBeDisabled();
  await act(async () => finish([{ message_id: "u0", result: "dismissed" }]));
});

test("no bulk dismiss when no rule covers any unreadable mail", async () => {
  renderPage({ reviews: [unreadable("unknown", "someone@else.example")] });
  await waitFor(() => expect(listSenderIgnoreRules).toHaveBeenCalled());
  await act(async () => {});
  await act(async () => {});
  expect(screen.queryByRole("button", { name: /non-recruiting/ })).not.toBeInTheDocument();
});

test("recruiting platforms are offered an address rule only, with the reason", async () => {
  renderPage({ changes: [ignored("a1", "Hiring Team <no-reply@us.greenhouse-mail.io>", "not_application:other")] });
  await waitFor(() => expect(listSenderIgnoreRules).toHaveBeenCalled());
  await act(async () => {});

  fireEvent.click(screen.getByRole("button", { name: "Always ignore no-reply@us.greenhouse-mail.io" }));
  const choice = screen.getByRole("group", { name: "Always ignore no-reply@us.greenhouse-mail.io" });
  expect(within(choice).queryByRole("button", { name: /Everything from/ })).not.toBeInTheDocument();
  expect(within(choice).getByRole("button", { name: "Only no-reply@us.greenhouse-mail.io" })).toBeInTheDocument();
  expect(within(choice).getByText(/us\.greenhouse-mail\.io sends mail for many employers/)).toBeInTheDocument();
});

test("shows thirty senders at a time", () => {
  const changes = Array.from({ length: 31 }, (_, index) => ignored(`a${index}`, `sender${index}@list.example`, "filtered:newsletter", {
    received_at: `2026-10-${String(index + 1).padStart(2, "0")}T10:00:00Z`,
  }));
  renderPage({ changes });
  const senders = () => within(screen.getByRole("list", { name: "Senders" })).getAllByRole("listitem", { name: /email$/ });
  expect(senders()).toHaveLength(30);
  fireEvent.click(screen.getByRole("button", { name: "Show more senders" }));
  expect(senders()).toHaveLength(31);
});

test("load errors and the empty state", () => {
  const onRetry = vi.fn();
  const { rerender } = renderPage({ error: "Feed unavailable", onRetry });
  expect(screen.getByRole("alert")).toHaveTextContent("Could not load ignored mail: Feed unavailable");
  fireEvent.click(screen.getByRole("button", { name: "Retry" }));
  expect(onRetry).toHaveBeenCalledOnce();
  rerender(<IgnoredMail reviews={[]} changes={[]} applications={[]} loading error={null} onRetry={vi.fn()} onChanged={vi.fn()} onReviewsChanged={vi.fn()} />);
  expect(screen.getByText("Loading ignored mail…")).toBeInTheDocument();
  rerender(<IgnoredMail reviews={[]} changes={[]} applications={[]} loading={false} error={null} onRetry={vi.fn()} onChanged={vi.fn()} onReviewsChanged={vi.fn()} />);
  expect(screen.getByText("No ignored mail.")).toBeInTheDocument();
});

const ruleSet = (...items: { id: string; kind: "address" | "domain"; value: string }[]): SenderIgnoreRules => ({
  version: 5, items: items.map((item) => ({ rule_id: item.id, kind: item.kind, value: item.value, created_at: "2026-12-01T00:00:00Z" })),
});

test("saved rules are listed and removable even when none of their mail is left", async () => {
  vi.mocked(listSenderIgnoreRules).mockResolvedValue(ruleSet({ id: "r1", kind: "domain", value: "deskgear-shop.example" }, { id: "r2", kind: "address", value: "news@devconf.example" }));
  vi.mocked(deleteSenderIgnoreRule).mockResolvedValue({ version: 6, items: [] });
  renderPage();

  const rules = await screen.findByRole("region", { name: "Your always-ignore rules" });
  const items = within(within(rules).getByRole("list")).getAllByRole("listitem");
  expect(items).toHaveLength(2);
  expect(items[0]).toHaveTextContent("deskgear-shop.example");
  expect(items[0]).toHaveTextContent("everything from this domain");
  expect(items[1]).toHaveTextContent("news@devconf.example");
  expect(items[1]).toHaveTextContent("this address only");
  expect(screen.getByText("No ignored mail.")).toBeInTheDocument();

  fireEvent.click(within(rules).getByRole("button", { name: "Stop ignoring news@devconf.example" }));
  await waitFor(() => expect(deleteSenderIgnoreRule).toHaveBeenCalledWith("r2", 5));
  expect(await screen.findByRole("status")).toHaveTextContent("Stopped ignoring news@devconf.example.");
});

test("removing a rule re-reads the rule set and retries once after a version conflict", async () => {
  vi.mocked(listSenderIgnoreRules)
    .mockResolvedValueOnce(ruleSet({ id: "r1", kind: "address", value: "news@devconf.example" }))
    .mockResolvedValueOnce({ ...ruleSet({ id: "r1", kind: "address", value: "news@devconf.example" }), version: 8 });
  vi.mocked(deleteSenderIgnoreRule).mockRejectedValueOnce(new ApiError(409, "Rules changed")).mockResolvedValueOnce({ version: 9, items: [] });
  renderPage();

  fireEvent.click(await screen.findByRole("button", { name: "Stop ignoring news@devconf.example" }));
  await waitFor(() => expect(deleteSenderIgnoreRule).toHaveBeenCalledTimes(2));
  expect(vi.mocked(deleteSenderIgnoreRule).mock.calls).toEqual([["r1", 5], ["r1", 8]]);
  expect(await screen.findByRole("status")).toHaveTextContent("Stopped ignoring");
  expect(screen.queryByRole("region", { name: "Your always-ignore rules" })).not.toBeInTheDocument();
});

test("per-row actions name their sender or subject", async () => {
  renderPage({
    reviews: [unreadable("u1", "talent@halcyon-bio.example", { subject: "Weekly picks" }), unreadable("u2", "other@else.example", { subject: null })],
    changes: [ignored("a1", "news@devconf.example", "not_application:other", { subject: "Call for speakers" })],
  });
  await act(async () => {});

  expect(screen.getByRole("button", { name: "Always ignore talent@halcyon-bio.example" })).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Always ignore news@devconf.example" })).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Dismiss Weekly picks" })).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Dismiss other@else.example" })).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "This was an application: Weekly picks" })).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "This was an application: Call for speakers" })).toBeInTheDocument();
});

test("the choice panel takes focus when it opens and focus returns to its button on cancel", async () => {
  renderPage({ changes: [ignored("a1", "news@devconf.example", "not_application:other")] });
  await waitFor(() => expect(screen.getByRole("button", { name: "Always ignore news@devconf.example" })).toBeEnabled());

  const open = screen.getByRole("button", { name: "Always ignore news@devconf.example" });
  open.focus();
  fireEvent.click(open);
  const panel = screen.getByRole("group", { name: "Always ignore news@devconf.example" });
  expect(panel).toHaveFocus();
  fireEvent.click(within(panel).getByRole("button", { name: "Cancel" }));
  expect(screen.queryByRole("group", { name: "Always ignore news@devconf.example" })).not.toBeInTheDocument();
  expect(open).toHaveFocus();
});

test("Always ignore warns, without blocking, when the sender's mail mentions an application", async () => {
  renderPage({ changes: [
    ignored("a1", "careers@lunderyl-systems.example", "not_application:other", { subject: "Re: Your application to Fixture Role" }),
    ignored("a2", "news@devconf.example", "not_application:other", { subject: "Call for speakers" }),
  ] });
  await waitFor(() => expect(screen.getByRole("button", { name: "Always ignore careers@lunderyl-systems.example" })).toBeEnabled());

  fireEvent.click(screen.getByRole("button", { name: "Always ignore careers@lunderyl-systems.example" }));
  const warned = screen.getByRole("group", { name: "Always ignore careers@lunderyl-systems.example" });
  expect(within(warned).getByText(/mentions an application/)).toBeInTheDocument();
  expect(within(warned).getByRole("button", { name: "Only careers@lunderyl-systems.example" })).toBeEnabled();

  fireEvent.click(screen.getByRole("button", { name: "Always ignore news@devconf.example" }));
  const calm = screen.getByRole("group", { name: "Always ignore news@devconf.example" });
  expect(within(calm).queryByText(/mentions an application/)).not.toBeInTheDocument();
});

test("the heading shows Loading instead of a count that grows while pages load", () => {
  const changes = [ignored("a1", "news@devconf.example", "not_application:other")];
  const { rerender } = renderPage({ changes, loading: true });
  const summary = screen.getByText(/Grouped by sender/);
  expect(summary).toHaveTextContent("Loading…");
  expect(summary).not.toHaveTextContent("ignored automatically");
  rerender(<IgnoredMail reviews={[]} changes={changes} applications={[]} loading={false} error={null} onRetry={vi.fn()} onChanged={vi.fn()} onReviewsChanged={vi.fn()} />);
  expect(screen.getByText(/Grouped by sender/)).toHaveTextContent("1 ignored automatically");
});
