import type { AiChange, ReviewItem, SenderIgnoreRule } from "../api/types";
import { AI_KIND_LABELS, REVIEW_REASONS } from "./reasons";

const ADDRESS = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/;

/** The bare, lower-case address in a From header ("Name <a@b.example>" → "a@b.example"); null when there is none. */
export function senderAddress(sender: string | null | undefined): string | null {
  const raw = sender?.trim() ?? "";
  const candidate = (/<([^>]*)>/.exec(raw)?.[1] ?? raw).trim().toLowerCase();
  return ADDRESS.test(candidate) ? candidate : null;
}

export function addressDomain(address: string): string {
  return address.slice(address.lastIndexOf("@") + 1);
}

// Mailbox providers where one domain holds many unrelated people; a domain rule there would hide far too much.
const WEBMAIL = /^(?:gmail|googlemail|outlook|hotmail|live|msn|yahoo|ymail|aol|icloud|me|mac|proton|protonmail|pm|gmx|mail|zoho|yandex|fastmail|hey|qq|163|126)\.(?:[a-z]{2,3}|co\.[a-z]{2}|com\.[a-z]{2})$/;

/** True for common webmail domains (and their subdomains), where only an address rule is offered. */
export function isWebmailDomain(domain: string): boolean {
  const labels = domain.toLowerCase().split(".");
  return labels.some((_, index) => WEBMAIL.test(labels.slice(index).join(".")));
}

// Applicant-tracking, assessment and job-board platforms that send mail on behalf of many employers; a domain rule
// there would silence every employer using them. Generic platform domains only.
const RECRUITING_PLATFORMS = [
  "greenhouse.io", "greenhouse-mail.io", "lever.co", "myworkday.com", "myworkdayjobs.com", "workday.com",
  "icims.com", "smartrecruiters.com", "jobvite.com", "ashbyhq.com", "taleo.net", "successfactors.com",
  "bamboohr.com", "workable.com", "recruitee.com", "applytojob.com", "breezy.hr", "teamtailor.com",
  "pinpointhq.com", "rippling.com", "hirevue.com", "paradox.ai", "gem.com", "hackerrank.com", "codesignal.com",
  "linkedin.com", "indeed.com", "glassdoor.com", "ziprecruiter.com", "joinhandshake.com", "wellfound.com",
];

/** Why a domain rule isn't offered for this domain: a webmail provider or a recruiting platform; null when it is. */
export function sharedDomainKind(domain: string): "webmail" | "platform" | null {
  const value = domain.toLowerCase();
  if (isWebmailDomain(value)) return "webmail";
  return RECRUITING_PLATFORMS.some((platform) => domainMatches(value, platform)) ? "platform" : null;
}

function domainMatches(domain: string, suffix: string): boolean {
  return domain === suffix || domain.endsWith(`.${suffix}`);
}

/** The owner's rule that covers this address, matched as the backend does (exact address; domain + subdomains). */
export function matchingRule(address: string | null, rules: SenderIgnoreRule[]): SenderIgnoreRule | null {
  if (address === null) return null;
  const domain = addressDomain(address);
  return rules.find((rule) => (rule.kind === "address" ? address === rule.value : domainMatches(domain, rule.value))) ?? null;
}

const FILTER_TAGS: Record<string, string> = {
  job_alert: "Job alert",
  digest: "Digest",
  newsletter: "Newsletter",
  marketing: "Promotion",
  event: "Event",
  non_application_headers: "Not about applications",
};

export interface IgnoreReason {
  tag: string;
  /** Who decided to ignore it; null when the reason is unknown to this UI. */
  by: "filter" | "AI" | "your rule" | "rules" | null;
}

/** A stored ignore reason (`filtered:*`, `not_application:*`, ...) in plain words. */
export function ignoreReason(reason: string): IgnoreReason {
  if (reason === "filtered:sender_ignored") return { tag: "Always ignored", by: "your rule" };
  if (reason.startsWith("filtered:")) return { tag: FILTER_TAGS[reason.slice("filtered:".length)] ?? "Not about applications", by: "filter" };
  if (reason.startsWith("not_application:")) {
    const kind = reason.slice("not_application:".length);
    const label = kind !== "other" && Object.prototype.hasOwnProperty.call(AI_KIND_LABELS, kind)
      ? AI_KIND_LABELS[kind as keyof typeof AI_KIND_LABELS]
      : "Not an application";
    return { tag: label, by: "AI" };
  }
  if (reason === "no_status_no_match") return { tag: "No status or matching row", by: "rules" };
  return { tag: "Ignored", by: null };
}

export type IgnoredEntry = {
  id: string;
  subject: string | null;
  sender: string | null;
  receivedAt: string | null;
  /** Existing stored text only (review evidence); ignored mail keeps headers only, so it has none. */
  snippet: string | null;
  sourceUrl: string | null;
  tag: string;
  by: IgnoreReason["by"];
} & ({ kind: "unreadable"; review: ReviewItem } | { kind: "ignored"; change: AiChange });

export interface IgnoredGroup {
  key: string;
  /** The bare sender address; null when the header had none. */
  address: string | null;
  label: string;
  entries: IgnoredEntry[];
  /** How many entries are unreadable reviews still waiting for a decision. */
  unreadable: number;
}

function time(value: string | null): number {
  const parsed = value ? Date.parse(value) : Number.NaN;
  return Number.isNaN(parsed) ? Number.NEGATIVE_INFINITY : parsed;
}

function byNewest(a: IgnoredEntry, b: IgnoredEntry): number {
  return time(b.receivedAt) - time(a.receivedAt);
}

/**
 * Unreadable reviews and AI/filter-ignored mail in one list, grouped by sender address. Mail still waiting for a
 * decision comes first (within a group and across groups); otherwise newest first.
 */
export function buildIgnoredGroups(reviews: ReviewItem[], changes: AiChange[]): IgnoredGroup[] {
  const entries: IgnoredEntry[] = [
    ...reviews.map((review): IgnoredEntry => ({
      kind: "unreadable", review, id: review.message_id, subject: review.subject, sender: review.sender,
      receivedAt: review.received_at, snippet: review.evidence?.trim() || null, sourceUrl: review.source_url,
      tag: REVIEW_REASONS.unparseable_message.tag, by: null,
    })),
    ...changes.map((change): IgnoredEntry => ({
      kind: "ignored", change, id: change.message_id, subject: change.subject, sender: change.sender,
      receivedAt: change.received_at, snippet: null, sourceUrl: change.source_url, ...ignoreReason(change.reason),
    })),
  ];
  const groups = new Map<string, IgnoredGroup>();
  for (const entry of entries) {
    const address = senderAddress(entry.sender);
    const key = address ?? `raw:${entry.sender?.trim() ?? ""}`;
    let group = groups.get(key);
    if (!group) {
      group = { key, address, label: address ?? (entry.sender?.trim() || "Unknown sender"), entries: [], unreadable: 0 };
      groups.set(key, group);
    }
    group.entries.push(entry);
    if (entry.kind === "unreadable") group.unreadable += 1;
  }
  const list = [...groups.values()];
  for (const group of list) {
    group.entries.sort((a, b) => Number(b.kind === "unreadable") - Number(a.kind === "unreadable") || byNewest(a, b));
  }
  const newest = (group: IgnoredGroup) => Math.max(...group.entries.map((entry) => time(entry.receivedAt)));
  return list.sort((a, b) => Number(b.unreadable > 0) - Number(a.unreadable > 0) || newest(b) - newest(a) || a.label.localeCompare(b.label));
}

// Mirrors the backend's application-wording veto (email_filters.VETO_PATTERNS) plus "application": such mail is
// never treated as non-recruiting, whoever sent it.
const APPLICATION_WORDING = new RegExp(
  [
    "your application", "thank you for applying", "interview", "assessment", "\\boffers?\\b", "unfortunately",
    "regret to inform", "not selected", "not be moving forward", "moving forward with other", "other candidates",
    "next steps", "application status", "coding challenge", "hackerrank", "codesignal", "\\bapplication\\b",
  ].join("|"),
  "i",
);

export function hasApplicationWording(subject: string | null | undefined): boolean {
  return Boolean(subject && APPLICATION_WORDING.test(subject));
}

/**
 * Unreadable reviews safe to dismiss in bulk: only those whose sender the owner chose to always ignore (their own
 * sender rule covers it). Another email's classification is never carried over to these. Linked reviews and subjects
 * with application wording are left out as well.
 */
export function ruleCoveredReviews(reviews: ReviewItem[], rules: SenderIgnoreRule[] | null): ReviewItem[] {
  if (!rules || rules.length === 0) return [];
  return reviews.filter((review) => review.reason === "unparseable_message"
    && review.application_id === null
    && !hasApplicationWording(review.subject)
    && matchingRule(senderAddress(review.sender), rules) !== null);
}
