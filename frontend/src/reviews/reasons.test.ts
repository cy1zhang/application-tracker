import { expect, test } from "vitest";

import type { ReviewItem } from "../api/types";
import { AI_KIND_LABELS, AI_NOTES, REVIEW_REASONS, reviewCopy, reviewReasonKey } from "./reasons";

// Every reason the backend can put on a pending review (read-only survey of the backend):
// - review `reason` from backend/app/services/email_rules.py (outcome="review_required") and
//   backend/app/repositories/dynamodb_email.py (demotions, older_evidence, unparseable_message);
// - `rule_reason` under reason "needs_look" from backend/app/services/auto_apply.py,
//   backend/app/services/plan_apply.py and dynamodb_email.py (ai_invalid_output);
// - "ai_proposal" / "needs_look" are wrappers whose own copy is used when no rule_reason is stored.
// Add a key here when the backend adds one; the test then fails until it has friendly copy.
const KNOWN_REASON_KEYS = [
  "forwarded_message",
  "subject_only_event",
  "unknown_stage",
  "conflicting_roles",
  "conflicting_stages",
  "conflicting_cycles",
  "conflicting_requisitions",
  "nonaffirmative_event",
  "ambiguous_application",
  "ambiguous_event_identity",
  "status_regression",
  "round_regression",
  "cycle_conflict",
  "older_evidence",
  "missing_application",
  "unparseable_message",
  "ai_proposal",
  "needs_look",
  "status_in_subject_only",
  "ambiguous_match",
  "invalid_create",
  "ai_invalid_output",
];

const base: ReviewItem = {
  message_id: "m", reason: "ambiguous_application", subject: null, sender: null, evidence: "",
  received_at: null, thread_id: null, source_url: null, application_id: null,
  proposed_status: null, proposed_season: null, proposed_year: null,
};

test.each(KNOWN_REASON_KEYS)("reason %s has a friendly tag and question", (key) => {
  const copy = REVIEW_REASONS[key];
  expect(copy, `copy for ${key}`).toBeDefined();
  for (const text of [copy.tag, copy.question({}), copy.question({ row: "Acme · Engineer", proposed: "Offer", proposedCycle: "Fall 2027", current: "Applied", rowCycle: "Summer 2027" })]) {
    expect(text.trim()).not.toBe("");
    expect(text).not.toMatch(/[a-z]+_[a-z]+/);
  }
});

test.each(Object.keys(AI_NOTES))("AI note %s reads as a sentence", (note) => {
  expect(AI_NOTES[note]).toMatch(/^AI was not used/);
});

test("AI kinds have plain labels", () => {
  expect(Object.values(AI_KIND_LABELS).join(" ")).not.toMatch(/_/);
  expect(AI_KIND_LABELS.job_alert).toBe("Job alert");
});

test("an AI or needs-a-look wrapper uses its stored rule reason", () => {
  expect(reviewReasonKey({ ...base, reason: "ai_proposal", rule_reason: "status_regression" })).toBe("status_regression");
  expect(reviewReasonKey({ ...base, reason: "needs_look", rule_reason: "ambiguous_match" })).toBe("ambiguous_match");
  expect(reviewReasonKey({ ...base, reason: "ai_proposal", rule_reason: null })).toBe("ai_proposal");
  expect(reviewReasonKey({ ...base, reason: "older_evidence", rule_reason: "ignored" })).toBe("older_evidence");
});

test("an unknown reason falls back to generic copy, never the raw key", () => {
  const copy = reviewCopy({ ...base, reason: "brand_new_reason" });
  expect(copy.tag).toBe("Needs a look");
  expect(copy.question({})).toBe("This email needs your decision.");
});

test("an unclear stage with a proposed stage asks to confirm it", () => {
  expect(REVIEW_REASONS.unknown_stage.question({ row: "Fernhill Systems · Platform Intern", proposed: "OA received" }))
    .toBe("Does this email mean Fernhill Systems · Platform Intern is now at OA received?");
  expect(REVIEW_REASONS.unknown_stage.question({ row: "Fernhill Systems · Platform Intern" }))
    .toBe("This email doesn't say what stage Fernhill Systems · Platform Intern is at. Update it yourself?");
});

test("questions use the row and proposed change when known", () => {
  const copy = REVIEW_REASONS.status_regression;
  expect(copy.question({ row: "Quarry Labs · Infra Intern", current: "Interviewing", proposed: "Applied" }))
    .toBe("This would move Quarry Labs · Infra Intern from Interviewing back to Applied. Keep Interviewing?");
});

test("questions on an unlinked card never offer to apply a change the card can't make", () => {
  for (const key of KNOWN_REASON_KEYS) {
    const question = REVIEW_REASONS[key].question({ proposed: "Interviewing", linked: false });
    expect(question, key).not.toMatch(/anyway\?|Apply it\?|Update it yourself\?|Keep /);
  }
  expect(REVIEW_REASONS.unknown_stage.question({ proposed: "OA received", linked: false }))
    .toBe("This email may mean OA received. Which application is it for?");
});
