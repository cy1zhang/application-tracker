import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";

import { ApiError, getApplication, resolveReview } from "../api/client";
import type { ReviewItem } from "../api/types";
import { makeApplication } from "../test/fixtures";
import { ReviewQueue } from "./ReviewQueue";

vi.mock("../api/client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../api/client")>();
  return { ...actual, getApplication: vi.fn(), resolveReview: vi.fn() };
});
afterEach(() => vi.resetAllMocks());

const review: ReviewItem = {
  message_id: "msg-1",
  reason: "ambiguous_application",
  evidence: "invite you to interview",
  received_at: "2026-10-18T00:00:00Z",
  thread_id: "thread-1",
  source_url: "https://mail.google.com/mail/u/0/#all/thread-1",
  subject: "Interview update",
  sender: "Recruiting <jobs@acme.test>",
  application_id: "app-1",
  proposed_status: "interviewing",
  proposed_season: null,
  proposed_year: null,
};

const resolved = () => vi.fn().mockResolvedValue(undefined);

test("has no browser Ollama entry point", () => {
  render(<ReviewQueue reviews={[review]} applications={[makeApplication({ application_id: "app-1" })]} onResolved={vi.fn()} onBack={() => {}} />);

  expect(screen.queryByRole("button", { name: "Analyze with Ollama" })).not.toBeInTheDocument();
});

test("leads with a question, shows the evidence once, and accepts with the current version", async () => {
  vi.mocked(resolveReview).mockResolvedValue({ message_id: "msg-1", action: "accept", application_id: "app-1" });
  const onResolved = resolved();
  render(
    <ReviewQueue reviews={[{ ...review, reason: "nonaffirmative_event" }]} applications={[makeApplication({ application_id: "app-1", version: 3 })]} onResolved={onResolved} onBack={() => {}} />,
  );

  const card = screen.getByRole("article", { name: "The wording doesn't confirm Interviewing. Set it anyway?" });
  expect(within(card).getByRole("heading", { level: 2 })).toHaveTextContent("The wording doesn't confirm Interviewing. Set it anyway?");
  expect(within(card).getAllByText("invite you to interview")).toHaveLength(1);
  expect(within(card).getByText("Not confirmed")).toBeInTheDocument();
  expect(within(card).getByText("Interview update")).toBeInTheDocument();
  expect(within(card).getByText("Recruiting <jobs@acme.test>")).toBeInTheDocument();
  expect(within(card).getByText("Acme · Software Engineer Intern")).toBeInTheDocument();
  expect(within(card).getByRole("link", { name: "Open email" })).toHaveAttribute("href", review.source_url);
  fireEvent.click(within(card).getByRole("button", { name: "Yes, set Interviewing" }));

  expect(resolveReview).toHaveBeenCalledWith("msg-1", { action: "accept", expected_version: 3, expected_review_version: 0 });
  const notice = await screen.findByRole("status");
  expect(notice).toHaveTextContent("Set Acme · Software Engineer Intern to Interviewing.");
  expect(notice).toHaveFocus();
  expect(screen.queryByText("Review saved.")).not.toBeInTheDocument();
});

test("a later re-render does not pull focus back to the notice", async () => {
  vi.mocked(resolveReview).mockResolvedValue({ message_id: "msg-1", action: "reject", application_id: null });
  const props = { reviews: [review, { ...review, message_id: "msg-2" }], onResolved: resolved() };
  const view = render(<ReviewQueue {...props} applications={[]} />);
  fireEvent.click(screen.getAllByRole("button", { name: "Dismiss" })[0]);
  expect(await screen.findByRole("status")).toHaveFocus();
  const other = screen.getAllByRole("button", { name: "Search all rows" })[1];
  other.focus();
  view.rerender(<ReviewQueue {...props} applications={[makeApplication({ application_id: "other" })]} />);
  expect(other).toHaveFocus();
});

test("summarises the queue with its pending count and oldest email", () => {
  render(<ReviewQueue reviews={[review, { ...review, message_id: "msg-2", received_at: "2026-10-02T12:00:00Z" }]} applications={[]} onResolved={vi.fn()} />);
  expect(screen.getByText("2 pending")).toBeInTheDocument();
  expect(screen.getByText(/oldest from Oct 2\. Nothing changes in your sheet until you choose\./)).toBeInTheDocument();
});

test("shows a bounded first set of reviews and loads more on request", () => {
  const reviews = Array.from({ length: 21 }, (_, index) => ({
    ...review,
    message_id: `msg-${index}`,
    subject: `Subject ${index}`,
  }));
  render(<ReviewQueue reviews={reviews} applications={[]} onResolved={vi.fn()} onBack={() => {}} />);

  expect(screen.getAllByRole("article")).toHaveLength(20);
  expect(screen.queryByText("Subject 20")).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Show more reviews" }));
  expect(screen.getAllByRole("article")).toHaveLength(21);
  expect(screen.getByText("Subject 20")).toBeInTheDocument();
});

test("missing headers leave the question as the heading and omit the sender", () => {
  const bare = { ...review, subject: null, sender: null, received_at: null };
  render(<ReviewQueue reviews={[bare]} applications={[makeApplication({ application_id: "app-1", company: "Acme", role: "Engineer" })]} onResolved={vi.fn()} />);

  expect(screen.getByRole("heading", { level: 2 })).toHaveTextContent("Which application is this email about?");
  expect(screen.getByText("Acme · Engineer")).toBeInTheDocument();
  expect(screen.queryByText(/jobs@acme/)).not.toBeInTheDocument();
});

test("dismisses a review without changing an application and says so", async () => {
  vi.mocked(resolveReview).mockResolvedValue({ message_id: "msg-1", action: "reject", application_id: null });
  render(<ReviewQueue reviews={[review]} applications={[]} onResolved={resolved()} onBack={() => {}} />);

  fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
  expect(resolveReview).toHaveBeenCalledWith("msg-1", { action: "reject" });
  expect(await screen.findByRole("status")).toHaveTextContent("Dismissed. Your sheet was not changed.");
});

test("uses a caller's dismiss label", () => {
  render(<ReviewQueue reviews={[review]} applications={[]} onResolved={vi.fn()} dismissLabel="Dismiss email" />);
  expect(screen.getByRole("button", { name: "Dismiss email" })).toBeInTheDocument();
});

test("edits a matched application with its current version and names the change", async () => {
  const application = makeApplication({ application_id: "app-1", version: 3 });
  vi.mocked(resolveReview).mockResolvedValue({ message_id: "msg-1", action: "edit", application_id: "app-1" });
  render(<ReviewQueue reviews={[review]} applications={[application]} onResolved={resolved()} onBack={() => {}} />);

  fireEvent.click(screen.getByRole("button", { name: "Edit first" }));
  fireEvent.change(screen.getByLabelText("Status"), { target: { value: "offer" } });
  fireEvent.click(screen.getByRole("button", { name: "Save review changes" }));

  await waitFor(() => expect(resolveReview).toHaveBeenCalledWith("msg-1", {
    action: "edit", application_id: "app-1", patch: { expected_version: 3, status: "offer" },
  }));
  expect(await screen.findByRole("status")).toHaveTextContent("Updated Acme · Software Engineer Intern: Status → Offer.");
});

const halcyonRows = [
  makeApplication({ application_id: "h1", company: "Halcyon Bio", role: "Software Engineering Intern", version: 2 }),
  makeApplication({ application_id: "h2", company: "Halcyon Bio", role: "Research Intern", version: 5, status: "interviewing" }),
  makeApplication({ application_id: "h3", company: "Halcyon Bio", role: "Lab Operations Co-op" }),
  makeApplication({ application_id: "q1", company: "Quarry Labs", role: "Research Intern" }),
];
const halcyonReview: ReviewItem = {
  ...review, application_id: null, proposed_status: "rejected",
  sender: "talent@halcyon-bio.example", subject: "Your Intern application", evidence: "not moving forward",
};

test("matching reviews list candidate rows and attach in one click", async () => {
  vi.mocked(resolveReview).mockResolvedValue({ message_id: "msg-1", action: "attach", application_id: "h2" });
  render(<ReviewQueue reviews={[halcyonReview]} applications={halcyonRows} onResolved={resolved()} />);

  expect(screen.getByRole("heading", { level: 2 })).toHaveTextContent("Matches 2 of your 3 Halcyon Bio rows — which one?");
  const list = screen.getByRole("list", { name: "Possible rows" });
  expect(within(list).getAllByRole("listitem").map((item) => item.textContent)).toEqual([
    expect.stringContaining("Software Engineering Intern"), expect.stringContaining("Research Intern"),
  ]);
  expect(within(list).getByText("Interviewing")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Attach to Halcyon Bio · Research Intern" }));

  expect(resolveReview).toHaveBeenCalledWith("msg-1", { action: "attach", application_id: "h2", expected_version: 5 });
  expect(await screen.findByRole("status")).toHaveTextContent(
    "Attached to Halcyon Bio · Research Intern. Its status was not changed (the email suggested Rejected).",
  );
});

test("shows all of a company's rows on request", () => {
  render(<ReviewQueue reviews={[halcyonReview]} applications={halcyonRows} onResolved={vi.fn()} />);
  expect(screen.queryByRole("button", { name: "Attach to Halcyon Bio · Lab Operations Co-op" })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Show all 3 Halcyon Bio rows" }));
  expect(screen.getByRole("button", { name: "Attach to Halcyon Bio · Lab Operations Co-op" })).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: /Quarry Labs/ })).not.toBeInTheDocument();
});

test("showing all rows moves focus to the first newly revealed Attach button", () => {
  render(<ReviewQueue reviews={[halcyonReview]} applications={halcyonRows} onResolved={vi.fn()} />);
  const expander = screen.getByRole("button", { name: "Show all 3 Halcyon Bio rows" });
  expander.focus();
  fireEvent.click(expander);
  expect(screen.getByRole("button", { name: "Attach to Halcyon Bio · Lab Operations Co-op" })).toHaveFocus();
});

test("when more than three rows tie, the expander reveals the hidden matches before the rest", () => {
  const rows = [
    ...["Data", "Platform", "Infra", "Mobile", "Security"].map((team, index) => makeApplication({
      application_id: `t${index}`, company: "Halcyon Bio", role: `${team} Intern`,
    })),
    makeApplication({ application_id: "other", company: "Halcyon Bio", role: "Lab Operations Co-op" }),
  ];
  render(<ReviewQueue reviews={[halcyonReview]} applications={rows} onResolved={vi.fn()} />);

  expect(screen.getByRole("heading", { level: 2 })).toHaveTextContent("Matches 5 of your 6 Halcyon Bio rows — which one?");
  expect(within(screen.getByRole("list", { name: "Possible rows" })).getAllByRole("listitem")).toHaveLength(3);
  expect(screen.queryByRole("button", { name: /Show all/ })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Show 2 more matches" }));
  expect(within(screen.getByRole("list", { name: "Possible rows" })).getAllByRole("listitem")).toHaveLength(5);
  expect(screen.getByRole("button", { name: "Attach to Halcyon Bio · Mobile Intern" })).toHaveFocus();
  fireEvent.click(screen.getByRole("button", { name: "Show all 6 Halcyon Bio rows" }));
  expect(screen.getByRole("button", { name: "Attach to Halcyon Bio · Lab Operations Co-op" })).toHaveFocus();
});

test.each([
  ["older_evidence", undefined, "A newer update may already cover this. Which application is it for?"],
  ["nonaffirmative_event", undefined, "The wording doesn't confirm Interviewing. Which application is it for?"],
  ["ai_proposal", { status: "interviewing" as const, evidence: {} }, "AI suggests Interviewing. Which application is it for?"],
])("an unlinked %s card asks which application, not to apply a change it can't offer", (reason, aiProposal, question) => {
  const unknownSender = { ...review, reason, application_id: null, sender: "no-reply@jobs-portal.example", subject: "Update", evidence: "", ai_proposal: aiProposal };
  render(<ReviewQueue reviews={[unknownSender]} applications={halcyonRows} onResolved={vi.fn()} />);
  expect(screen.getByRole("heading", { level: 2 })).toHaveTextContent(question);
  expect(screen.queryByRole("button", { name: /^Yes, set/ })).not.toBeInTheDocument();
});

test("says when no row is a plausible match and offers search or a new row", async () => {
  const unknownSender = { ...halcyonReview, sender: "no-reply@jobs-portal.example", subject: "Application received", evidence: "" };
  vi.mocked(resolveReview).mockResolvedValue({ message_id: "msg-1", action: "attach", application_id: "q1" });
  render(<ReviewQueue reviews={[unknownSender]} applications={halcyonRows} onResolved={resolved()} />);

  expect(screen.getByText("None of your rows look like a match.")).toBeInTheDocument();
  expect(screen.queryByRole("list", { name: "Possible rows" })).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Create new row" })).toBeInTheDocument();
  const search = screen.getByRole("button", { name: "Search all rows" });
  expect(search).toHaveAttribute("aria-expanded", "false");
  fireEvent.click(search);
  expect(search).toHaveAttribute("aria-expanded", "true");
  const input = screen.getByRole("searchbox", { name: "Search your rows" });
  expect(input).toHaveFocus();
  fireEvent.change(input, { target: { value: "quarry" } });
  fireEvent.click(screen.getByRole("button", { name: "Attach to Quarry Labs · Research Intern" }));
  expect(resolveReview).toHaveBeenCalledWith("msg-1", { action: "attach", application_id: "q1", expected_version: 1 });
});

test("a linked review can still be moved to a different row", () => {
  render(<ReviewQueue reviews={[{ ...halcyonReview, application_id: "h1" }]} applications={halcyonRows} onResolved={vi.fn()} />);
  expect(screen.queryByRole("list", { name: "Possible rows" })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Different row" }));
  const list = screen.getByRole("list", { name: "Possible rows" });
  expect(within(list).queryByRole("button", { name: "Attach to Halcyon Bio · Software Engineering Intern" })).not.toBeInTheDocument();
  expect(within(list).getByRole("button", { name: "Attach to Halcyon Bio · Research Intern" })).toBeInTheDocument();
  expect(screen.getByRole("searchbox", { name: "Search your rows" })).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Create new row" })).toBeInTheDocument();
});

test("creates an application while preserving unknown status", async () => {
  vi.mocked(resolveReview).mockResolvedValue({ message_id: "msg-1", action: "create", application_id: "new" });
  render(<ReviewQueue reviews={[{ ...review, application_id: null, proposed_status: null }]} applications={[]} onResolved={resolved()} onBack={() => {}} />);

  fireEvent.click(screen.getByRole("button", { name: "Create new row" }));
  fireEvent.change(screen.getByLabelText("Company"), { target: { value: "Example Co" } });
  fireEvent.change(screen.getByLabelText("Role"), { target: { value: "Engineer" } });
  fireEvent.click(screen.getByRole("button", { name: "Create from email" }));
  await waitFor(() => expect(resolveReview).toHaveBeenCalledWith("msg-1", {
    action: "create", application: {
      company: "Example Co", role: "Engineer", role_type: "unknown", season: null,
      year: null, status: null, application_date: null, interview_round: null,
    },
  }));
  expect(await screen.findByRole("status")).toHaveTextContent("Created a new row: Example Co · Engineer.");
});

test("status regression asks whether to keep the current status", () => {
  render(
    <ReviewQueue
      reviews={[{ ...review, reason: "status_regression", proposed_status: "applied" }]}
      applications={[makeApplication({ application_id: "app-1", company: "Quarry Labs", role: "Infra Intern", status: "interviewing" })]}
      onResolved={vi.fn()}
    />,
  );
  expect(screen.getByRole("heading", { level: 2 })).toHaveTextContent(
    "This would move Quarry Labs · Infra Intern from Interviewing back to Applied. Keep Interviewing?",
  );
  expect(screen.getByRole("button", { name: "Keep Interviewing" })).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Move to Applied" })).toBeInTheDocument();
});

test("cycle conflict names both cycles", () => {
  render(
    <ReviewQueue
      reviews={[{ ...review, reason: "cycle_conflict", proposed_season: "fall", proposed_year: 2027 }]}
      applications={[makeApplication({ application_id: "app-1", company: "Lumen", role: "Co-op", season: "spring", year: 2027 })]}
      onResolved={vi.fn()}
    />,
  );
  expect(screen.getByRole("heading", { level: 2 })).toHaveTextContent("This email says Fall 2027, but Lumen · Co-op says Spring 2027. Which is right?");
  expect(screen.getByRole("button", { name: "Yes, set Interviewing, Fall 2027" })).toBeInTheDocument();
});

test("reloads after a stale resolution", async () => {
  vi.mocked(resolveReview).mockRejectedValue(new ApiError(409, "Stale version"));
  const onResolved = resolved();
  render(<ReviewQueue reviews={[review]} applications={[makeApplication({ application_id: "app-1" })]} onResolved={onResolved} onBack={() => {}} />);

  fireEvent.click(screen.getByRole("button", { name: "Yes, set Interviewing" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("latest data is loaded");
  expect(onResolved).toHaveBeenCalledOnce();
});

test("retains actions for a review linked to a merged application ID", async () => {
  const retained = makeApplication({ application_id: "retained", version: 4 });
  vi.mocked(getApplication).mockResolvedValue(retained);
  vi.mocked(resolveReview).mockResolvedValue({ message_id: "msg-1", action: "accept", application_id: "retained" });
  render(<ReviewQueue reviews={[{ ...review, application_id: "merged-old" }]} applications={[retained]} onResolved={resolved()} onBack={() => {}} />);

  fireEvent.click(await screen.findByRole("button", { name: "Yes, set Interviewing" }));
  expect(resolveReview).toHaveBeenCalledWith("msg-1", { action: "accept", expected_version: 4, expected_review_version: 0 });
});

test("closes a stale edit form so it cannot resubmit an old version", async () => {
  vi.mocked(resolveReview).mockRejectedValue(new ApiError(409, "Stale version"));
  const onResolved = resolved();
  render(<ReviewQueue reviews={[review]} applications={[makeApplication({ application_id: "app-1" })]} onResolved={onResolved} onBack={() => {}} />);

  fireEvent.click(screen.getByRole("button", { name: "Edit first" }));
  fireEvent.change(screen.getByLabelText("Status"), { target: { value: "offer" } });
  fireEvent.click(screen.getByRole("button", { name: "Save review changes" }));

  expect(await screen.findByRole("alert")).toHaveTextContent("latest data is loaded");
  expect(screen.queryByRole("button", { name: "Save review changes" })).not.toBeInTheDocument();
  expect(onResolved).toHaveBeenCalledOnce();
});

const aiReview: ReviewItem = {
  ...review,
  message_id: "msg-ai",
  reason: "ai_proposal",
  rule_reason: "ambiguous_application",
  ai_provider: "openai",
  ai_proposal: {
    company: "Acme",
    role: "Engineer",
    status: "interviewing",
    evidence: { status: "<img src=x onerror=alert(1)> invite you to interview" },
  },
};

test("renders AI fields with their quotes on demand, as plain text", () => {
  const { container } = render(
    <ReviewQueue reviews={[aiReview]} applications={[makeApplication({ application_id: "app-1" })]} onResolved={vi.fn()} onBack={() => {}} />,
  );

  expect(screen.getByText("AI suggests")).toBeInTheDocument();
  expect(screen.getByRole("heading", { level: 2 })).toHaveTextContent("Which application is this email about?");
  expect(screen.getByText("Acme", { selector: ".triage-ai__value" })).toBeInTheDocument();
  const toggle = screen.getByRole("button", { name: "Show quotes" });
  expect(toggle).toHaveAttribute("aria-expanded", "false");
  expect(screen.queryByText(/onerror/)).not.toBeInTheDocument();
  fireEvent.click(toggle);
  expect(screen.getByRole("button", { name: "Hide quotes" })).toHaveAttribute("aria-expanded", "true");
  expect(screen.getByText(/<img src=x onerror=alert\(1\)> invite you to interview/)).toBeInTheDocument();
  expect(container.querySelector("img")).toBeNull();
  expect(screen.getByRole("button", { name: "Yes, set Interviewing" })).toBeInTheDocument();
});

test("shows no raw enum values for statuses, cycles, role types or AI kinds", () => {
  const { container } = render(
    <ReviewQueue
      reviews={[{
        ...aiReview, proposed_status: "oa_received", proposed_season: "winter", proposed_year: 2027,
        ai_proposal: { company: "Acme", role: "Engineer", employment_type: "full_time_new_grad", season: "winter", year: 2027, status: "oa_received", requisition_id: "R-1", kind: "recruiter_outreach", evidence: {} },
      }]}
      applications={[makeApplication({ application_id: "app-1" })]}
      onResolved={vi.fn()}
    />,
  );
  expect(container.textContent).not.toMatch(/oa_received|full_time|recruiter_outreach|ai_proposal|ambiguous_application/);
  expect(container.textContent).not.toMatch(/\bwinter\b/);
  expect(screen.getByText("Recruiter outreach")).toBeInTheDocument();
  expect(screen.getByText("Full-time / new grad")).toBeInTheDocument();
});

test("accept includes the AI proposal revision displayed to the owner", () => {
  vi.mocked(resolveReview).mockResolvedValue({ message_id: "msg-ai", action: "accept", application_id: "app-1" });
  render(<ReviewQueue reviews={[{ ...aiReview, review_version: 1 }]} applications={[makeApplication({ application_id: "app-1", version: 3 })]} onResolved={resolved()} onBack={() => {}} />);
  fireEvent.click(screen.getByRole("button", { name: "Yes, set Interviewing" }));
  expect(resolveReview).toHaveBeenCalledWith("msg-ai", {
    action: "accept", expected_version: 3, expected_review_version: 1,
  });
});

test.each([
  ["ai_unavailable", "AI was not used for this email."],
  ["ai_budget_exhausted", "AI was not used: daily limit reached."],
  ["ai_key_invalid", "AI was not used: your API key was rejected."],
])("shows the %s note", (note, text) => {
  render(<ReviewQueue reviews={[{ ...review, ai_note: note }]} applications={[]} onResolved={vi.fn()} onBack={() => {}} />);

  expect(screen.getByText(text)).toBeInTheDocument();
  expect(screen.queryByText("AI suggests")).not.toBeInTheDocument();
});

test("offers no accept for an AI suggestion without an application or status", () => {
  render(
    <ReviewQueue
      reviews={[{ ...aiReview, application_id: null, proposed_status: null }]}
      applications={[]}
      onResolved={vi.fn()}
      onBack={() => {}}
    />,
  );

  expect(screen.getByText("AI suggests")).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: /^Yes, set/ })).not.toBeInTheDocument();
});

test("a rule-only item has no AI block or note", () => {
  render(<ReviewQueue reviews={[review]} applications={[]} onResolved={vi.fn()} onBack={() => {}} />);

  expect(screen.queryByText("AI suggests")).not.toBeInTheDocument();
  expect(screen.queryByText(/AI was not used/)).not.toBeInTheDocument();
});

const unmatched: ReviewItem = { ...review, application_id: null, proposed_status: null };

function openCreate(item: ReviewItem) {
  render(<ReviewQueue reviews={[item]} applications={[]} onResolved={resolved()} onBack={() => {}} />);
  fireEvent.click(screen.getByRole("button", { name: "Create new row" }));
}

test("prefills the create form from a full AI proposal and submits only after review", async () => {
  vi.mocked(resolveReview).mockResolvedValue({ message_id: "msg-1", action: "create", application_id: "new" });
  openCreate({ ...unmatched, reason: "ai_proposal", ai_proposal: {
    company: "Example Co", role: "Engineer", employment_type: "internship", season: "summer",
    year: 2027, status: "interviewing", requisition_id: "R-1", evidence: {},
  } });

  expect(screen.getByLabelText("Company")).toHaveValue("Example Co");
  expect(screen.getByLabelText("Role")).toHaveValue("Engineer");
  expect(screen.getByLabelText("Role type")).toHaveValue("internship");
  expect(screen.getByLabelText("Season")).toHaveValue("summer");
  expect(screen.getByLabelText("Year")).toHaveValue(2027);
  expect(screen.getByLabelText("Status")).toHaveValue("interviewing");
  expect(resolveReview).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Create from email" }));
  await waitFor(() => expect(resolveReview).toHaveBeenCalledWith("msg-1", {
    action: "create", application: {
      company: "Example Co", role: "Engineer", role_type: "internship", season: "summer",
      year: 2027, status: "interviewing", application_date: null, interview_round: null,
    },
  }));
});

test("leaves fields empty and status unset when the AI proposal has nulls", () => {
  openCreate({ ...unmatched, reason: "ai_proposal", ai_proposal: {
    company: "Example Co", role: null, employment_type: null, season: null, year: null, status: null, evidence: {},
  } });

  expect(screen.getByLabelText("Company")).toHaveValue("Example Co");
  expect(screen.getByLabelText("Role")).toHaveValue("");
  expect(screen.getByLabelText("Role type")).toHaveValue("unknown");
  expect(screen.getByLabelText("Season")).toHaveValue("");
  expect(screen.getByLabelText("Year")).toHaveValue(null);
  expect(screen.getByLabelText("Status")).toHaveValue("");
});

test("prefills stage and cycle from the review's proposed fields when there is no AI proposal", () => {
  openCreate({ ...unmatched, proposed_status: "oa_received", proposed_season: "fall", proposed_year: 2026 });

  expect(screen.getByLabelText("Status")).toHaveValue("oa_received");
  expect(screen.getByLabelText("Season")).toHaveValue("fall");
  expect(screen.getByLabelText("Year")).toHaveValue(2026);
  expect(screen.getByLabelText("Company")).toHaveValue("");
});

test("opens a blank create form for a review without a proposal", () => {
  openCreate(unmatched);

  for (const label of ["Company", "Role", "Season", "Status"]) expect(screen.getByLabelText(label)).toHaveValue("");
  expect(screen.getByLabelText("Year")).toHaveValue(null);
  expect(screen.getByLabelText("Role type")).toHaveValue("unknown");
});

test("ignores AI proposal values that are not valid form options", () => {
  openCreate({ ...unmatched, reason: "ai_proposal", ai_proposal: {
    company: "  ", season: "monsoon" as never, status: "hired" as never, employment_type: "gig" as never, year: 2026.5, evidence: {},
  } });

  expect(screen.getByLabelText("Company")).toHaveValue("");
  expect(screen.getByLabelText("Season")).toHaveValue("");
  expect(screen.getByLabelText("Status")).toHaveValue("");
  expect(screen.getByLabelText("Role type")).toHaveValue("unknown");
  expect(screen.getByLabelText("Year")).toHaveValue(null);
});

const queue = (count: number) => Array.from({ length: count }, (_, index) => ({ ...review, message_id: `msg-${index + 1}` }));

const withProposal = (item: ReviewItem): ReviewItem => ({
  ...item, reason: "ai_proposal", rule_reason: "ambiguous_application",
  ai_proposal: { status: "interviewing", evidence: {} },
});

function renderQueue(reviews: ReviewItem[]) {
  render(<ReviewQueue reviews={reviews} applications={[]} onResolved={resolved()} onBack={() => {}} />);
}

test("shows a suggested review beyond the first page without paging", () => {
  const reviews = queue(30).map((item) => (item.message_id === "msg-27" ? { ...withProposal(item), subject: "Suggested one" } : item));
  renderQueue(reviews);
  expect(screen.getByText("Suggested one")).toBeInTheDocument();
  expect(screen.getByText("1 review has AI suggestions (shown first)")).toBeInTheDocument();
});

test("keeps relative order within suggested and unsuggested groups", () => {
  const reviews = queue(5).map((item, index) => ({ ...(index % 2 === 1 ? withProposal(item) : item), subject: `Subject ${index + 1}` }));
  renderQueue(reviews);
  const subjects = screen.getAllByRole("article").map((card) => within(card).getByText(/^Subject \d$/).textContent);
  expect(subjects).toEqual(["Subject 2", "Subject 4", "Subject 1", "Subject 3", "Subject 5"]);
  expect(screen.getByText("2 reviews have AI suggestions (shown first)")).toBeInTheDocument();
});

test("omits the suggestion count line when no review has a suggestion", () => {
  renderQueue(queue(3));
  expect(screen.queryByText(/AI suggestions \(shown first\)/)).not.toBeInTheDocument();
});

test("edit keeps its original snapshot when a deferred reload finishes", async () => {
  const initial = makeApplication({ version: 3 });
  const onResolved = resolved();
  const props = { reviews: [review], onResolved, onBack: vi.fn() };
  const view = render(<ReviewQueue {...props} applications={[initial]} />);
  let finishReload!: (applications: typeof initial[]) => void;
  const reload = new Promise<typeof initial[]>((resolve) => { finishReload = resolve; });
  const reloading = reload.then((applications) => view.rerender(<ReviewQueue {...props} applications={applications} />));
  fireEvent.click(screen.getByRole("button", { name: "Edit first" }));
  fireEvent.change(screen.getByLabelText("Status"), { target: { value: "offer" } });
  await act(async () => {
    finishReload([{ ...initial, company: "Updated elsewhere", version: 4 }]);
    await reloading;
  });
  fireEvent.click(screen.getByRole("button", { name: "Save review changes" }));
  await waitFor(() => expect(resolveReview).toHaveBeenCalledWith("msg-1", {
    action: "edit", application_id: "app-1", patch: { expected_version: 3, status: "offer" },
  }));
});

test("shows a busy card and keeps focus on it while a resolution is saving, then moves to the notice", async () => {
  let finish: (value: { message_id: string; action: "attach"; application_id: string }) => void = () => {};
  vi.mocked(resolveReview).mockReturnValue(new Promise((resolve) => { finish = resolve; }));
  const other = { ...review, message_id: "msg-2" };
  const row = makeApplication({ application_id: "app-1", version: 2 });
  render(<ReviewQueue reviews={[{ ...review, application_id: null }, other]} applications={[row]} onResolved={resolved()} />);

  const cards = screen.getAllByRole("article");
  const attach = within(cards[0]).getByRole("button", { name: /^Attach to/ });
  attach.focus();
  fireEvent.click(attach);

  expect(cards[0]).toHaveAttribute("aria-busy", "true");
  expect(cards[1]).not.toHaveAttribute("aria-busy", "true");
  expect(within(cards[0]).getAllByRole("button").every((button) => (button as HTMLButtonElement).disabled)).toBe(true);
  expect(cards[0]).toHaveFocus();
  expect(within(cards[0]).getByText("Saving…")).toBeInTheDocument();

  await act(async () => finish({ message_id: "msg-1", action: "attach", application_id: "app-1" }));
  expect(await screen.findByRole("status")).toHaveFocus();
});

test("does not refetch a linked application that no longer exists when the reviews are reloaded", async () => {
  vi.mocked(getApplication).mockRejectedValue(new ApiError(404, "Application not found"));
  const stale = { ...review, application_id: "gone" };
  const props = { applications: [], onResolved: resolved() };
  const { rerender } = render(<ReviewQueue reviews={[stale]} {...props} />);
  await waitFor(() => expect(getApplication).toHaveBeenCalledOnce());
  // Parents rebuild these arrays on every render; none of them may trigger another request.
  for (let reload = 0; reload < 3; reload++) {
    rerender(<ReviewQueue reviews={[{ ...stale }]} applications={[]} onResolved={props.onResolved} />);
    await act(async () => {});
  }
  expect(getApplication).toHaveBeenCalledOnce();
});
