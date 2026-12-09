import { fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";

import { resolveReview } from "../api/client";
import type { ReviewItem } from "../api/types";
import { makeApplication } from "../test/fixtures";
import { describeProposal } from "./describe";
import { REVIEW_REASONS } from "./reasons";
import { ReviewQueue } from "./ReviewQueue";

vi.mock("../api/client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../api/client")>();
  return { ...actual, getApplication: vi.fn(), resolveReview: vi.fn() };
});
afterEach(() => vi.resetAllMocks());

const review: ReviewItem = {
  message_id: "msg-1",
  reason: "round_regression",
  evidence: "invites you to a second round interview",
  received_at: "2026-11-05T00:00:00Z",
  thread_id: "thread-1",
  source_url: null,
  subject: "Next steps",
  sender: "Recruiting <recruiting@northwind.example>",
  application_id: "app-1",
  proposed_status: "interviewing",
  proposed_season: null,
  proposed_year: null,
  proposed_interview_round: 2,
};

const row = makeApplication({ application_id: "app-1", company: "Northwind Robotics", role: "Perception Intern", status: "interviewing", interview_round: 3, version: 4 });

test("a proposal names its interview round", () => {
  expect(describeProposal("interviewing", null, null, 2)).toBe("Interviewing, round 2");
  expect(describeProposal("interviewing", "summer", 2027, 3)).toBe("Interviewing, round 3, Summer 2027");
  expect(describeProposal("interviewing", null, null, null)).toBe("Interviewing");
});

test("a lower round asks the owner and accepting names the round", async () => {
  vi.mocked(resolveReview).mockResolvedValue({ message_id: "msg-1", action: "accept", application_id: "app-1" });
  render(<ReviewQueue reviews={[review]} applications={[row]} onResolved={vi.fn().mockResolvedValue(undefined)} onBack={() => {}} />);

  const card = screen.getByRole("article", { name: /earlier interview round/ });
  expect(within(card).getByText("Round would go backwards")).toBeInTheDocument();
  expect(card).toHaveAccessibleName(
    "This email names an earlier interview round than Northwind Robotics · Perception Intern has: Interviewing, round 2. Use it anyway?",
  );
  fireEvent.click(within(card).getByRole("button", { name: "Yes, set Interviewing, round 2" }));

  expect(resolveReview).toHaveBeenCalledWith("msg-1", { action: "accept", expected_version: 4, expected_review_version: 0 });
  expect(await screen.findByRole("status")).toHaveTextContent("Set Northwind Robotics · Perception Intern to Interviewing, round 2.");
});

test("an AI suggestion lists the round it read", () => {
  const suggestion: ReviewItem = {
    ...review, reason: "ai_proposal", rule_reason: "unknown_stage", proposed_interview_round: 2,
    ai_proposal: { status: "interviewing", interview_round: 2, evidence: { interview_round: "second round interview" } },
  };
  render(<ReviewQueue reviews={[suggestion]} applications={[row]} onResolved={vi.fn()} onBack={() => {}} />);

  expect(screen.getByText("Round")).toBeInTheDocument();
  expect(screen.getByText("2")).toBeInTheDocument();
});

test("round regression copy has no raw keys", () => {
  const copy = REVIEW_REASONS.round_regression;
  expect(copy.question({}).trim()).not.toBe("");
  expect(copy.question({ linked: false })).not.toMatch(/[a-z]+_[a-z]+/);
});
