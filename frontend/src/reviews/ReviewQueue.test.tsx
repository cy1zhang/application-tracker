import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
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

test("has no browser Ollama entry point", () => {
  render(<ReviewQueue reviews={[review]} applications={[makeApplication({ application_id: "app-1" })]} onResolved={vi.fn()} onBack={() => {}} />);

  expect(screen.queryByRole("button", { name: "Analyze with Ollama" })).not.toBeInTheDocument();
});

test("shows evidence and accepts a proposed change with the current version", async () => {
  vi.mocked(resolveReview).mockResolvedValue({ message_id: "msg-1", action: "accept", application_id: "app-1" });
  const onResolved = vi.fn().mockResolvedValue(undefined);
  render(
    <ReviewQueue reviews={[review]} applications={[makeApplication({ application_id: "app-1", version: 3 })]} onResolved={onResolved} onBack={() => {}} />,
  );

  expect(screen.getByText("invite you to interview")).toBeInTheDocument();
  expect(screen.getByText("Interview update")).toBeInTheDocument();
  expect(screen.getByText("From: Recruiting <jobs@acme.test>")).toBeInTheDocument();
  expect(screen.getByRole("link", { name: "Open email" })).toHaveAttribute("href", review.source_url);
  fireEvent.click(screen.getByRole("button", { name: "Accept proposal" }));

  expect(resolveReview).toHaveBeenCalledWith("msg-1", { action: "accept", expected_version: 3, expected_review_version: 0 });
  expect(await screen.findByText("Review saved.")).toBeInTheDocument();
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

test("falls back to the application or a generic heading when headers are missing", () => {
  const bare = { ...review, subject: null, sender: null };
  render(
    <ReviewQueue
      reviews={[bare, { ...bare, message_id: "msg-2", application_id: null }]}
      applications={[makeApplication({ application_id: "app-1", company: "Acme", role: "Engineer" })]}
      onResolved={vi.fn()}
      onBack={() => {}}
    />,
  );

  expect(screen.getByRole("heading", { name: "Acme · Engineer" })).toBeInTheDocument();
  expect(screen.getByRole("heading", { name: "Unmatched email" })).toBeInTheDocument();
  expect(screen.queryByText(/^From:/)).not.toBeInTheDocument();
});

test("rejects a review without changing an application", async () => {
  vi.mocked(resolveReview).mockResolvedValue({ message_id: "msg-1", action: "reject", application_id: null });
  render(
    <ReviewQueue reviews={[review]} applications={[]} onResolved={vi.fn().mockResolvedValue(undefined)} onBack={() => {}} />,
  );

  fireEvent.click(screen.getByRole("button", { name: "Reject proposal" }));
  expect(resolveReview).toHaveBeenCalledWith("msg-1", { action: "reject" });
});

test("edits a matched application with its current version", async () => {
  const application = makeApplication({ application_id: "app-1", version: 3 });
  vi.mocked(resolveReview).mockResolvedValue({ message_id: "msg-1", action: "edit", application_id: "app-1" });
  render(<ReviewQueue reviews={[review]} applications={[application]} onResolved={vi.fn().mockResolvedValue(undefined)} onBack={() => {}} />);

  fireEvent.click(screen.getByRole("button", { name: "Edit and apply" }));
  fireEvent.change(screen.getByLabelText("Status"), { target: { value: "offer" } });
  fireEvent.click(screen.getByRole("button", { name: "Save review changes" }));

  await waitFor(() => expect(resolveReview).toHaveBeenCalledWith("msg-1", {
    action: "edit", application_id: "app-1", patch: { expected_version: 3, status: "offer" },
  }));
});

test("attaches an unmatched email without changing application fields", async () => {
  const application = makeApplication({ application_id: "app-1", version: 3 });
  vi.mocked(resolveReview).mockResolvedValue({ message_id: "msg-1", action: "attach", application_id: "app-1" });
  render(<ReviewQueue reviews={[{ ...review, application_id: null }]} applications={[application]} onResolved={vi.fn().mockResolvedValue(undefined)} onBack={() => {}} />);

  fireEvent.click(screen.getByRole("button", { name: "Attach to application" }));
  fireEvent.change(screen.getByLabelText("Application"), { target: { value: "app-1" } });
  fireEvent.click(screen.getByRole("button", { name: "Attach email" }));
  expect(resolveReview).toHaveBeenCalledWith("msg-1", { action: "attach", application_id: "app-1", expected_version: 3 });
});

test("creates an application while preserving unknown status", async () => {
  vi.mocked(resolveReview).mockResolvedValue({ message_id: "msg-1", action: "create", application_id: "new" });
  render(<ReviewQueue reviews={[{ ...review, application_id: null, proposed_status: null }]} applications={[]} onResolved={vi.fn().mockResolvedValue(undefined)} onBack={() => {}} />);

  fireEvent.click(screen.getByRole("button", { name: "Create application" }));
  fireEvent.change(screen.getByLabelText("Company"), { target: { value: "Example Co" } });
  fireEvent.change(screen.getByLabelText("Role"), { target: { value: "Engineer" } });
  fireEvent.click(screen.getByRole("button", { name: "Create from email" }));
  await waitFor(() => expect(resolveReview).toHaveBeenCalledWith("msg-1", {
    action: "create", application: {
      company: "Example Co", role: "Engineer", role_type: "unknown", season: null,
      year: null, status: null, application_date: null,
    },
  }));
});

test("reloads after a stale resolution", async () => {
  vi.mocked(resolveReview).mockRejectedValue(new ApiError(409, "Stale version"));
  const onResolved = vi.fn().mockResolvedValue(undefined);
  render(<ReviewQueue reviews={[review]} applications={[makeApplication({ application_id: "app-1" })]} onResolved={onResolved} onBack={() => {}} />);

  fireEvent.click(screen.getByRole("button", { name: "Accept proposal" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("latest data is loaded");
  expect(onResolved).toHaveBeenCalledOnce();
});

test("retains actions for a review linked to a merged application ID", async () => {
  const retained = makeApplication({ application_id: "retained", version: 4 });
  vi.mocked(getApplication).mockResolvedValue(retained);
  vi.mocked(resolveReview).mockResolvedValue({ message_id: "msg-1", action: "accept", application_id: "retained" });
  render(<ReviewQueue reviews={[{ ...review, application_id: "merged-old" }]} applications={[retained]} onResolved={vi.fn().mockResolvedValue(undefined)} onBack={() => {}} />);

  expect(await screen.findByRole("button", { name: "Accept proposal" })).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Accept proposal" }));
  expect(resolveReview).toHaveBeenCalledWith("msg-1", { action: "accept", expected_version: 4, expected_review_version: 0 });
});

test("closes a stale edit form so it cannot resubmit an old version", async () => {
  vi.mocked(resolveReview).mockRejectedValue(new ApiError(409, "Stale version"));
  const onResolved = vi.fn().mockResolvedValue(undefined);
  render(<ReviewQueue reviews={[review]} applications={[makeApplication({ application_id: "app-1" })]} onResolved={onResolved} onBack={() => {}} />);

  fireEvent.click(screen.getByRole("button", { name: "Edit and apply" }));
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

test("renders an AI suggestion with evidence quotes as plain text", () => {
  const { container } = render(
    <ReviewQueue reviews={[aiReview]} applications={[makeApplication({ application_id: "app-1" })]} onResolved={vi.fn()} onBack={() => {}} />,
  );

  expect(screen.getByText("AI suggestion")).toBeInTheDocument();
  expect(screen.getByText("The email could match more than one application.")).toBeInTheDocument();
  expect(screen.getByText(/Company: Acme/)).toBeInTheDocument();
  expect(screen.getByText(/<img src=x onerror=alert\(1\)> invite you to interview/)).toBeInTheDocument();
  expect(container.querySelector("img")).toBeNull();
  expect(screen.getByRole("button", { name: "Accept proposal" })).toBeInTheDocument();
});

test("accept includes the AI proposal revision displayed to the owner", () => {
  vi.mocked(resolveReview).mockResolvedValue({ message_id: "msg-ai", action: "accept", application_id: "app-1" });
  render(<ReviewQueue reviews={[{ ...aiReview, review_version: 1 }]} applications={[makeApplication({ application_id: "app-1", version: 3 })]} onResolved={vi.fn().mockResolvedValue(undefined)} onBack={() => {}} />);
  fireEvent.click(screen.getByRole("button", { name: "Accept proposal" }));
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
  expect(screen.queryByText("AI suggestion")).not.toBeInTheDocument();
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

  expect(screen.getByText("AI suggestion")).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Accept proposal" })).not.toBeInTheDocument();
});

test("a rule-only item has no AI block or note", () => {
  render(<ReviewQueue reviews={[review]} applications={[]} onResolved={vi.fn()} onBack={() => {}} />);

  expect(screen.queryByText("AI suggestion")).not.toBeInTheDocument();
  expect(screen.queryByText(/AI was not used/)).not.toBeInTheDocument();
});

const unmatched: ReviewItem = { ...review, application_id: null, proposed_status: null };

function openCreate(item: ReviewItem) {
  render(<ReviewQueue reviews={[item]} applications={[]} onResolved={vi.fn().mockResolvedValue(undefined)} onBack={() => {}} />);
  fireEvent.click(screen.getByRole("button", { name: "Create application" }));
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
      year: 2027, status: "interviewing", application_date: null,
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
  render(<ReviewQueue reviews={reviews} applications={[]} onResolved={vi.fn().mockResolvedValue(undefined)} onBack={() => {}} />);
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
  const titles = screen.getAllByRole("heading", { level: 2 }).map((heading) => heading.textContent);
  expect(titles).toEqual(["Subject 2", "Subject 4", "Subject 1", "Subject 3", "Subject 5"]);
  expect(screen.getByText("2 reviews have AI suggestions (shown first)")).toBeInTheDocument();
});

test("omits the suggestion count line when no review has a suggestion", () => {
  renderQueue(queue(3));
  expect(screen.queryByText(/AI suggestions \(shown first\)/)).not.toBeInTheDocument();
});


test("edit keeps its original snapshot when a deferred reload finishes", async () => {
  const initial = makeApplication({ version: 3 });
  const onResolved = vi.fn().mockResolvedValue(undefined);
  const props = { reviews: [review], onResolved, onBack: vi.fn() };
  const view = render(<ReviewQueue {...props} applications={[initial]} />);
  let finishReload!: (applications: typeof initial[]) => void;
  const reload = new Promise<typeof initial[]>((resolve) => { finishReload = resolve; });
  const reloading = reload.then((applications) => view.rerender(<ReviewQueue {...props} applications={applications} />));
  fireEvent.click(screen.getByRole("button", { name: "Edit and apply" }));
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
