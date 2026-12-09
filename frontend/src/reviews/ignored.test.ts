import { expect, test } from "vitest";

import type { AiChange, ReviewItem, SenderIgnoreRule } from "../api/types";
import {
  buildIgnoredGroups,
  hasApplicationWording,
  ignoreReason,
  isWebmailDomain,
  matchingRule,
  ruleCoveredReviews,
  senderAddress,
  sharedDomainKind,
} from "./ignored";

const unreadable = (id: string, sender: string | null, received_at: string | null = "2026-11-20T10:00:00Z", subject: string | null = "Weekly picks"): ReviewItem => ({
  message_id: id, reason: "unparseable_message", subject, sender, evidence: "",
  received_at, thread_id: null, source_url: null, application_id: null,
  proposed_status: null, proposed_season: null, proposed_year: null,
});

const ignored = (id: string, sender: string | null, reason: string, received_at = "2026-11-21T10:00:00Z"): AiChange => ({
  message_id: id, received_at, action: "ignored", reason, application_id: null, changes: {},
  subject: "Subject", sender, source_url: null, undone_at: null,
});

const rule = (kind: SenderIgnoreRule["kind"], value: string): SenderIgnoreRule => ({ rule_id: `${kind}-${value}`, kind, value, created_at: "2026-11-01T00:00:00Z" });

test("senderAddress extracts a bare lower-case address from a display name, or null", () => {
  expect(senderAddress("Campus Weekly <Digest@Campus-Weekly.example>")).toBe("digest@campus-weekly.example");
  expect(senderAddress("alerts@jobboard.example")).toBe("alerts@jobboard.example");
  expect(senderAddress("Campus Weekly")).toBeNull();
  expect(senderAddress("")).toBeNull();
  expect(senderAddress(null)).toBeNull();
});

test("common webmail domains are recognised, including subdomains and country variants", () => {
  for (const domain of ["gmail.com", "googlemail.com", "outlook.com", "hotmail.co.uk", "yahoo.com", "icloud.com", "proton.me"]) {
    expect(isWebmailDomain(domain), domain).toBe(true);
  }
  expect(isWebmailDomain("campus-weekly.example")).toBe(false);
  expect(isWebmailDomain("halcyon-bio.example")).toBe(false);
  expect(isWebmailDomain("mail.shop.example")).toBe(false);
  expect(isWebmailDomain("eu.mail.com")).toBe(true);
});

test("matchingRule mirrors the backend: whole address, or the domain and its subdomains on a label boundary", () => {
  const rules = [rule("address", "deals@shop.example"), rule("domain", "campus-weekly.example")];
  expect(matchingRule("deals@shop.example", rules)?.value).toBe("deals@shop.example");
  expect(matchingRule("other@shop.example", rules)).toBeNull();
  expect(matchingRule("digest@campus-weekly.example", rules)?.value).toBe("campus-weekly.example");
  expect(matchingRule("news@mail.campus-weekly.example", rules)?.value).toBe("campus-weekly.example");
  expect(matchingRule("news@notcampus-weekly.example", rules)).toBeNull();
  expect(matchingRule(null, rules)).toBeNull();
});

test("ignore reasons read as plain words with who decided", () => {
  expect(ignoreReason("filtered:job_alert")).toEqual({ tag: "Job alert", by: "filter" });
  expect(ignoreReason("filtered:marketing")).toEqual({ tag: "Promotion", by: "filter" });
  expect(ignoreReason("filtered:sender_ignored")).toEqual({ tag: "Always ignored", by: "your rule" });
  expect(ignoreReason("not_application:newsletter_or_event")).toEqual({ tag: "Newsletter or event", by: "AI" });
  expect(ignoreReason("not_application:other")).toEqual({ tag: "Not an application", by: "AI" });
  expect(ignoreReason("no_status_no_match").tag).not.toMatch(/_/);
  expect(ignoreReason("brand_new")).toEqual({ tag: "Ignored", by: null });
});

test("groups mail by sender, puts groups with unreadable mail first, then newest first", () => {
  const groups = buildIgnoredGroups(
    [unreadable("u1", "Shop <deals@shop.example>", "2026-11-02T00:00:00Z")],
    [
      ignored("a1", "digest@campus-weekly.example", "filtered:digest", "2026-11-10T00:00:00Z"),
      ignored("a2", "Campus Weekly <DIGEST@campus-weekly.example>", "filtered:digest", "2026-11-12T00:00:00Z"),
      ignored("a3", "deals@shop.example", "not_application:other", "2026-11-05T00:00:00Z"),
      ignored("a4", "alerts@jobboard.example", "filtered:job_alert", "2026-11-11T00:00:00Z"),
      ignored("a5", null, "filtered:job_alert", "2026-11-01T00:00:00Z"),
    ],
  );
  expect(groups.map((group) => [group.label, group.entries.map((entry) => entry.id)])).toEqual([
    ["deals@shop.example", ["u1", "a3"]],
    ["digest@campus-weekly.example", ["a2", "a1"]],
    ["alerts@jobboard.example", ["a4"]],
    ["Unknown sender", ["a5"]],
  ]);
  expect(groups[0].unreadable).toBe(1);
  expect(groups[0].entries[0]).toMatchObject({ kind: "unreadable", tag: "Couldn't read" });
  expect(groups[3].address).toBeNull();
});

test("application wording in a subject is detected (precision first)", () => {
  expect(hasApplicationWording("Thank you for applying to Halcyon Bio")).toBe(true);
  expect(hasApplicationWording("Your interview on Tuesday")).toBe(true);
  expect(hasApplicationWording("Application received")).toBe(true);
  expect(hasApplicationWording("30% off monitors this weekend")).toBe(false);
  expect(hasApplicationWording(null)).toBe(false);
});

test("bulk-dismissable unreadable mail is only what the owner's own sender rule covers", () => {
  const reviews = [
    unreadable("by-rule", "Shop <deals@shop.example>"),
    unreadable("by-domain-rule", "news@mail.campus-weekly.example"),
    unreadable("prior-filtered-no-rule", "alerts@jobboard.example"),
    unreadable("prior-ai-no-rule", "recruiter@devconf.example"),
    unreadable("unknown-sender", "someone@else.example"),
    unreadable("no-address", "Campus Weekly"),
    unreadable("wording", "deals@shop.example", null, "Your application to Lumen"),
    { ...unreadable("linked", "deals@shop.example"), application_id: "app-1" },
    { ...unreadable("decision", "deals@shop.example"), reason: "unknown_stage" },
  ];
  const rules = [rule("address", "deals@shop.example"), rule("domain", "campus-weekly.example")];
  expect(ruleCoveredReviews(reviews, rules).map((review) => review.message_id)).toEqual(["by-rule", "by-domain-rule"]);
  expect(ruleCoveredReviews(reviews, null)).toEqual([]);
  expect(ruleCoveredReviews(reviews, [])).toEqual([]);
});

test("an address whose other mail was ignored by a filter or AI is not eligible without a rule", () => {
  const reviews = [unreadable("u1", "recruiter@devconf.example", null, "Quick chat Thursday?")];
  // Earlier mail from the same address was ignored as a newsletter and by a filter; that must not carry over.
  expect(ruleCoveredReviews(reviews, [])).toEqual([]);
  expect(ruleCoveredReviews(reviews, [rule("address", "other@devconf.example")])).toEqual([]);
});

test("recruiting platforms and webmail get no domain option; ordinary domains do", () => {
  expect(sharedDomainKind("gmail.com")).toBe("webmail");
  for (const domain of ["greenhouse-mail.io", "us.greenhouse-mail.io", "myworkday.com", "hire.lever.co", "smartrecruiters.com", "ashbyhq.com"]) {
    expect(sharedDomainKind(domain), domain).toBe("platform");
  }
  expect(sharedDomainKind("deskgear-shop.example")).toBeNull();
  expect(sharedDomainKind("notlever.co")).toBeNull();
});
