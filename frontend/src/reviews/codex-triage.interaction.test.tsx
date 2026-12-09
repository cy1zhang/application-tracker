import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { ApiError, addSenderIgnoreRule, deleteSenderIgnoreRule, dismissReviews, listSenderIgnoreRules, resolveReview } from "../api/client";
import type { ReviewItem, SenderIgnoreRule, SenderIgnoreRules } from "../api/types";
import { makeApplication } from "../test/fixtures";
import { IgnoredMail } from "./IgnoredMail";
import { ReviewQueue } from "./ReviewQueue";
import * as ignoredHelpers from "./ignored";

vi.mock("../api/client", async (original) => ({
  ...await original<typeof import("../api/client")>(),
  resolveReview: vi.fn(), getApplication: vi.fn(), listSenderIgnoreRules: vi.fn(),
  addSenderIgnoreRule: vi.fn(), deleteSenderIgnoreRule: vi.fn(), dismissReviews: vi.fn(),
}));

const row = makeApplication({ application_id: "fixture-row", company: "Fixture Company", role: "Fixture Engineer", status: "interviewing", version: 7 });
function review(overrides: Partial<ReviewItem> = {}): ReviewItem {
  return { message_id: "fixture-mail", reason: "ambiguous_application", subject: "Fixture Company application",
    sender: "Recruiting <jobs@fixture-company.example>", evidence: "We invite you to interview.",
    received_at: "2026-12-01T12:00:00Z", thread_id: "fixture-thread", source_url: null,
    application_id: null, proposed_status: "interviewing", proposed_season: null, proposed_year: null,
    review_version: 3, ...overrides };
}
function unreadable(message_id = "fixture-unreadable", overrides: Partial<ReviewItem> = {}) {
  return review({ message_id, reason: "unparseable_message", sender: "news@fixture-digest.example",
    subject: "Weekly fixture digest", proposed_status: null, evidence: "", ...overrides });
}
const rule: SenderIgnoreRule = { rule_id: "fixture-rule", kind: "domain", value: "fixture-digest.example", created_at: "2026-12-01T12:00:00Z" };
const savedRules: SenderIgnoreRules = { version: 4, items: [rule] };

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(listSenderIgnoreRules).mockResolvedValue({ version: 0, items: [] });
  vi.mocked(resolveReview).mockResolvedValue({ message_id: "fixture-mail", action: "reject", application_id: null });
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

// jsdom omits native Tab traversal and Enter-on-button activation. Supply ONLY these browser defaults,
// after dispatching cancelable keyboard events. Tests never pointer-click or programmatically focus a target:
// every action must be reachable from the current focus through the document's enabled Tab sequence.
function tab() {
  const current = document.activeElement as HTMLElement;
  if (!fireEvent.keyDown(current, { key: "Tab" })) return;
  const stops = Array.from(document.querySelectorAll<HTMLElement>("a[href], button, input, select, textarea, [tabindex]"))
    .filter((element) => element.tabIndex >= 0 && !(element as HTMLButtonElement).disabled
      && !element.closest("[hidden]") && getComputedStyle(element).display !== "none");
  const next = stops[(stops.indexOf(current) + 1) % stops.length];
  act(() => next?.focus());
  fireEvent.keyUp(document.activeElement!, { key: "Tab" });
}
function reach(target: HTMLElement) {
  for (let index = 0; index < 300 && document.activeElement !== target; index++) tab();
  expect(target).toHaveFocus();
}
function enter(target: HTMLElement) {
  reach(target);
  const unhandled = fireEvent.keyDown(target, { key: "Enter", code: "Enter" });
  if (unhandled && target instanceof HTMLButtonElement) act(() => target.click());
  fireEvent.keyUp(document.activeElement!, { key: "Enter", code: "Enter" });
}
function type(target: HTMLElement, text: string) {
  reach(target);
  let value = "";
  for (const character of text) {
    fireEvent.keyDown(target, { key: character });
    value += character;
    fireEvent.input(target, { target: { value }, inputType: "insertText", data: character });
    fireEvent.keyUp(target, { key: character });
  }
}
function ignoredProps(reviews: ReviewItem[] = [unreadable()]) {
  return { reviews, changes: [], applications: [row], loading: false, error: null,
    onRetry: vi.fn(), onChanged: vi.fn().mockResolvedValue(undefined), onReviewsChanged: vi.fn().mockResolvedValue(undefined) };
}

it.each(["ambiguous_application", "ambiguous_match"])("keyboard attaches a %s card to a candidate with exactly its row version", async (reason) => {
  const reload = vi.fn().mockResolvedValue(undefined);
  render(<ReviewQueue reviews={[review({ reason })]} applications={[row]} onResolved={reload} />);
  enter(screen.getByRole("button", { name: "Attach to Fixture Company · Fixture Engineer" }));
  expect(vi.mocked(resolveReview).mock.calls).toEqual([["fixture-mail", { action: "attach", application_id: "fixture-row", expected_version: 7 }]]);
  const notice = await screen.findByRole("status");
  expect(notice).toHaveTextContent("Attached to Fixture Company · Fixture Engineer. Its status was not changed");
  expect(notice).toHaveFocus();
  expect(reload).toHaveBeenCalledOnce();
});

it.each(["nonaffirmative_event", "older_evidence", "ai_proposal", "cycle_conflict"])("keyboard accepts a %s suggestion with exact application and review versions", async (reason) => {
  const reload = vi.fn().mockResolvedValue(undefined);
  render(<ReviewQueue reviews={[review({ reason, application_id: row.application_id })]} applications={[row]} onResolved={reload} />);
  enter(screen.getByRole("button", { name: "Yes, set Interviewing" }));
  expect(vi.mocked(resolveReview).mock.calls).toEqual([["fixture-mail", { action: "accept", expected_version: 7, expected_review_version: 3 }]]);
  expect(await screen.findByRole("status")).toHaveFocus();
  expect(reload).toHaveBeenCalledOnce();
});

it("keyboard keeps a newer status without applying the regression", async () => {
  render(<ReviewQueue reviews={[review({ reason: "status_regression", application_id: row.application_id, proposed_status: "applied" })]} applications={[row]} onResolved={vi.fn().mockResolvedValue(undefined)} />);
  enter(screen.getByRole("button", { name: "Keep Interviewing" }));
  expect(vi.mocked(resolveReview).mock.calls).toEqual([["fixture-mail", { action: "reject" }]]);
  expect(await screen.findByRole("status")).toHaveTextContent("Dismissed. Your sheet was not changed.");
});

it("keyboard creates a row while leaving unsupported status, cycle and date unknown", async () => {
  render(<ReviewQueue reviews={[review({ reason: "ai_proposal", proposed_status: null })]} applications={[]} onResolved={vi.fn().mockResolvedValue(undefined)} />);
  enter(screen.getByRole("button", { name: "Create new row" }));
  type(screen.getByRole("textbox", { name: "Company" }), "Fixture New Company");
  type(screen.getByRole("textbox", { name: "Role" }), "Fixture New Engineer");
  enter(screen.getByRole("button", { name: "Create from email" }));
  await screen.findByRole("status");
  expect(vi.mocked(resolveReview).mock.calls).toEqual([["fixture-mail", { action: "create", application: {
    company: "Fixture New Company", role: "Fixture New Engineer", role_type: "unknown",
    status: null, season: null, year: null, application_date: null, interview_round: null,
  } }]]);
});

it("keyboard resolution with a 409 reloads once and shows the conflict instead of success", async () => {
  vi.mocked(resolveReview).mockRejectedValue(new ApiError(409, "Stale fixture version"));
  const reload = vi.fn().mockResolvedValue(undefined);
  render(<ReviewQueue reviews={[review({ application_id: row.application_id })]} applications={[row]} onResolved={reload} />);
  enter(screen.getByRole("button", { name: "Yes, set Interviewing" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("The review or application changed. The latest data is loaded.");
  expect(reload).toHaveBeenCalledOnce();
  expect(vi.mocked(resolveReview).mock.calls).toEqual([["fixture-mail", { action: "accept", expected_version: 7, expected_review_version: 3 }]]);
  expect(screen.queryByRole("status")).not.toBeInTheDocument();
});

it.each(["address", "domain"] as const)("keyboard adds an Always-ignore %s rule and can Stop ignoring with the returned version", async (kind) => {
  const value = kind === "address" ? "news@fixture-digest.example" : "fixture-digest.example";
  vi.mocked(listSenderIgnoreRules).mockResolvedValue({ version: 3, items: [] });
  vi.mocked(addSenderIgnoreRule).mockResolvedValue({ version: 4, items: [{ ...rule, kind, value }] });
  vi.mocked(deleteSenderIgnoreRule).mockResolvedValue({ version: 5, items: [] });
  const props = ignoredProps();
  render(<IgnoredMail {...props} />);
  await waitFor(() => expect(screen.getByRole("button", { name: /^Always ignore \S+@/ })).toBeEnabled());
  enter(screen.getByRole("button", { name: /^Always ignore \S+@/ }));
  enter(screen.getByRole("button", { name: kind === "address" ? `Only ${value}` : `Everything from ${value}` }));
  const stop = await screen.findByRole("button", { name: `Stop ignoring ${value}` });
  expect(vi.mocked(addSenderIgnoreRule).mock.calls).toEqual([[kind, value, 3]]);
  expect(props.onReviewsChanged).not.toHaveBeenCalled();
  expect(dismissReviews).not.toHaveBeenCalled();
  enter(stop);
  await waitFor(() => expect(screen.queryByRole("button", { name: `Stop ignoring ${value}` })).not.toBeInTheDocument());
  expect(vi.mocked(deleteSenderIgnoreRule).mock.calls).toEqual([["fixture-rule", 4]]);
  expect(await screen.findByRole("status")).toHaveTextContent(`Stopped ignoring ${value}. New mail from it will be checked again.`);
});

it.each([
  ["fixture-webmail.example", "gmail.com", "is shared by many people"],
  ["fixture-platform.example", "mail.greenhouse.io", "sends mail for many employers"],
] as const)("shared domain %s offers address-only ignoring", async (synthetic, providerDomain, explanation) => {
  // Keep EVERY sender synthetic (*.example), while exercising the real shared-domain classification.
  // The adapter substitutes only its input; all UI choices, saved values and API calls stay real.
  const classify = ignoredHelpers.sharedDomainKind;
  expect(classify(providerDomain)).not.toBeNull();
  vi.spyOn(ignoredHelpers, "sharedDomainKind").mockImplementation((domain) => classify(domain === synthetic ? providerDomain : domain));
  const address = `fixture-sender@${synthetic}`;
  vi.mocked(addSenderIgnoreRule).mockResolvedValue({ version: 1, items: [{ ...rule, kind: "address", value: address }] });
  render(<IgnoredMail {...ignoredProps([unreadable("shared", { sender: address })])} />);
  await waitFor(() => expect(screen.getByRole("button", { name: /^Always ignore \S+@/ })).toBeEnabled());
  enter(screen.getByRole("button", { name: /^Always ignore \S+@/ }));
  const choices = within(screen.getByRole("group", { name: `Always ignore ${address}` }));
  expect(choices.queryByRole("button", { name: /^Everything from / })).not.toBeInTheDocument();
  expect(choices.getByText(new RegExp(explanation))).toBeInTheDocument();
  enter(choices.getByRole("button", { name: `Only ${address}` }));
  await screen.findByRole("status");
  expect(vi.mocked(addSenderIgnoreRule).mock.calls).toEqual([["address", address, 0]]);
});

it("a rule-write 409 refreshes the owner's rules and retries once with the fresh version", async () => {
  vi.mocked(listSenderIgnoreRules).mockResolvedValueOnce({ version: 0, items: [] }).mockResolvedValueOnce({ version: 6, items: [] });
  vi.mocked(addSenderIgnoreRule).mockRejectedValueOnce(new ApiError(409, "Rules changed")).mockResolvedValueOnce({ ...savedRules, version: 7 });
  render(<IgnoredMail {...ignoredProps()} />);
  await waitFor(() => expect(screen.getByRole("button", { name: /^Always ignore \S+@/ })).toBeEnabled());
  enter(screen.getByRole("button", { name: /^Always ignore \S+@/ }));
  enter(screen.getByRole("button", { name: "Everything from fixture-digest.example" }));
  await screen.findByRole("status");
  expect(vi.mocked(addSenderIgnoreRule).mock.calls).toEqual([["domain", "fixture-digest.example", 0], ["domain", "fixture-digest.example", 6]]);
  expect(listSenderIgnoreRules).toHaveBeenCalledTimes(2);
});

it("bulk dismiss includes only unreadable unlinked, non-application mail covered by the loaded owner's rules and reports per-item failures", async () => {
  vi.mocked(listSenderIgnoreRules).mockResolvedValue(savedRules);
  const eligible = [unreadable("good"), unreadable("stale", { sender: "NEWS@sub.fixture-digest.example", review_version: 9 }), unreadable("gone")];
  const excluded = [
    unreadable("uncovered", { sender: "news@notfixture-digest.example" }),
    unreadable("linked", { application_id: row.application_id }),
    unreadable("readable", { reason: "ambiguous_application" }),
    unreadable("application", { subject: "Your application: interview next steps" }),
    unreadable("no-sender", { sender: null }),
  ];
  vi.mocked(dismissReviews).mockResolvedValue([
    { message_id: "good", result: "dismissed" }, { message_id: "stale", result: "version_conflict" }, { message_id: "gone", result: "not_found" },
  ]);
  const props = ignoredProps([...eligible, ...excluded]);
  render(<IgnoredMail {...props} />);
  enter(await screen.findByRole("button", { name: "Dismiss 3 non-recruiting" }));
  expect(dismissReviews).not.toHaveBeenCalled();
  const confirmation = screen.getByRole("group", { name: /Dismiss 3 unreadable emails/ });
  expect(within(confirmation).getByRole("list", { name: "Senders to dismiss" })).toHaveTextContent("news@sub.fixture-digest.example");
  expect(confirmation).not.toHaveTextContent("notfixture-digest.example");
  enter(within(confirmation).getByRole("button", { name: "Dismiss 3" }));
  const notice = await screen.findByRole("status");
  expect(vi.mocked(dismissReviews).mock.calls).toEqual([[eligible.map((item) => ({ message_id: item.message_id, expected_review_version: item.review_version }))]]);
  expect(notice).toHaveTextContent("Dismissed 1 email. 1 changed since this page loaded and was left alone. 1 was already gone. Your sheet was not changed.");
  expect(notice).toHaveFocus();
  expect(props.onReviewsChanged).toHaveBeenCalledOnce();
  expect(resolveReview).not.toHaveBeenCalled();
});

it("without any owner rules, ignored classifications alone never make unreadable mail bulk eligible", async () => {
  render(<IgnoredMail {...ignoredProps()} changes={[{
    message_id: "auto-ignored", received_at: "2026-12-01T12:00:00Z", action: "ignored", reason: "filtered:newsletter",
    sender: "news@fixture-digest.example", subject: "Fixture digest", application_id: null,
    changes: {}, source_url: null, undone_at: null,
  }]} />);
  await waitFor(() => expect(screen.getByRole("button", { name: /^Always ignore \S+@/ })).toBeEnabled());
  expect(screen.queryByRole("button", { name: /non-recruiting/ })).not.toBeInTheDocument();
  expect(dismissReviews).not.toHaveBeenCalled();
});

it("bulk dismissal sends at most 100 items and reports an unsent remainder after a failed batch", async () => {
  vi.mocked(listSenderIgnoreRules).mockResolvedValue(savedRules);
  const items = Array.from({ length: 103 }, (_, index) => unreadable(`fixture-${index}`));
  vi.mocked(dismissReviews).mockResolvedValueOnce(items.slice(0, 100).map((item) => ({ message_id: item.message_id, result: "dismissed" })))
    .mockRejectedValueOnce(new ApiError(503, "Fixture server unavailable"));
  const props = ignoredProps(items);
  render(<IgnoredMail {...props} />);
  enter(await screen.findByRole("button", { name: "Dismiss 103 non-recruiting" }));
  enter(screen.getByRole("button", { name: "Dismiss 103" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Dismissed 100 emails. 3 may not have been dismissed: Fixture server unavailable");
  expect(vi.mocked(dismissReviews).mock.calls).toEqual([
    [items.slice(0, 100).map((item) => ({ message_id: item.message_id, expected_review_version: 3 }))],
    [items.slice(100).map((item) => ({ message_id: item.message_id, expected_review_version: 3 }))],
  ]);
  expect(props.onReviewsChanged).toHaveBeenCalledOnce();
  expect(screen.queryByRole("status")).not.toBeInTheDocument();
});

it("Stop ignoring must remain reachable after the rule's last mail leaves the feed", async () => {
  vi.mocked(listSenderIgnoreRules).mockResolvedValue(savedRules);
  const props = ignoredProps();
  const view = render(<IgnoredMail {...props} />);
  expect(await screen.findByRole("button", { name: "Stop ignoring fixture-digest.example" })).toBeEnabled();
  view.rerender(<IgnoredMail {...props} reviews={[]} />);
  expect(screen.getByText("No ignored mail.")).toBeInTheDocument();
  expect(deleteSenderIgnoreRule).not.toHaveBeenCalled();
  expect(screen.getByRole("button", { name: "Stop ignoring fixture-digest.example" })).toBeEnabled();
});
