import type { AiProposal, ReviewItem } from "../api/types";

/** What a question may mention; every part is optional because unknown values are never guessed. */
export interface QuestionContext {
  /** The linked row, e.g. "Halcyon Bio · Research Intern". */
  row?: string | null;
  /** The change the review would apply, e.g. "Interviewing, Summer 2027". */
  proposed?: string | null;
  /** Only the hiring cycle the review would apply, e.g. "Fall 2027". */
  proposedCycle?: string | null;
  /** The linked row's current status label. */
  current?: string | null;
  /** The linked row's current hiring cycle, e.g. "Spring 2027". */
  rowCycle?: string | null;
  /** False when the card has no linked row, so it can't offer to apply anything yet. Defaults to linked. */
  linked?: boolean;
}

export interface ReasonCopy {
  /** A short label for the card's reason tag. */
  tag: string;
  /** The question the card leads with. */
  question: (context: QuestionContext) => string;
}

const WHICH_ONE = "Which application is it for?";

const WHICH_APPLICATION: ReasonCopy = { tag: "Which application?", question: () => "Which application is this email about?" };
const SUBJECT_ONLY: ReasonCopy = {
  tag: "Subject only",
  question: ({ proposed }) => `Only the subject suggests ${proposed ?? "an update"}. Is it real?`,
};

/** Friendly copy for every review reason key (see reasons.test.ts for the backend survey). */
export const REVIEW_REASONS: Record<string, ReasonCopy> = {
  ambiguous_application: WHICH_APPLICATION,
  ambiguous_event_identity: WHICH_APPLICATION,
  ambiguous_match: WHICH_APPLICATION,
  missing_application: {
    tag: "Row missing",
    question: () => "The row this email was linked to was deleted or merged. Which row is it for now?",
  },
  forwarded_message: { tag: "Forwarded", question: () => "This forwards an older email. Which application is it about?" },
  conflicting_roles: { tag: "Several roles", question: () => "This email mentions more than one role. Which application is it for?" },
  conflicting_requisitions: {
    tag: "Several job IDs",
    question: () => "This email mentions different job IDs. Which application is it for?",
  },
  unknown_stage: {
    tag: "Unclear stage",
    question: ({ row, proposed, linked }) => {
      if (linked === false) return proposed ? `This email may mean ${proposed}. ${WHICH_ONE}` : `This email doesn't say what stage it's at. ${WHICH_ONE}`;
      return proposed
        ? `Does this email mean ${row ?? "your application"} is now at ${proposed}?`
        : `This email doesn't say what stage ${row ?? "your application"} is at. Update it yourself?`;
    },
  },
  conflicting_stages: { tag: "Mixed stages", question: () => "This email mentions more than one stage. Which one is right?" },
  conflicting_cycles: { tag: "Several cycles", question: () => "This email mentions more than one hiring cycle. Which one is it?" },
  cycle_conflict: {
    tag: "Cycle conflict",
    question: ({ row, proposedCycle, rowCycle }) =>
      `This email says ${proposedCycle ?? "a different cycle"}, but ${row ?? "your row"} says ${rowCycle ?? "otherwise"}. Which is right?`,
  },
  status_regression: {
    tag: "Status would go backwards",
    question: ({ row, current, proposed, linked }) => (linked === false
      ? `This would move a row back to ${proposed ?? "an earlier stage"}. ${WHICH_ONE}`
      : `This would move ${row ?? "your row"} from ${current ?? "its status"} back to ${proposed ?? "an earlier stage"}. Keep ${current ?? "the current status"}?`),
  },
  round_regression: {
    tag: "Round would go backwards",
    question: ({ row, proposed, linked }) => (linked === false
      ? `This email names an earlier interview round (${proposed ?? "an earlier round"}). ${WHICH_ONE}`
      : `This email names an earlier interview round than ${row ?? "your row"} has: ${proposed ?? "an earlier round"}. Use it anyway?`),
  },
  older_evidence: {
    tag: "Older email",
    question: ({ proposed, linked }) => `A newer update may already cover this. ${linked === false ? WHICH_ONE : `Set ${proposed ?? "it"} anyway?`}`,
  },
  nonaffirmative_event: {
    tag: "Not confirmed",
    question: ({ proposed, linked }) => `The wording doesn't confirm ${proposed ?? "this update"}. ${linked === false ? WHICH_ONE : "Set it anyway?"}`,
  },
  subject_only_event: SUBJECT_ONLY,
  status_in_subject_only: SUBJECT_ONLY,
  unparseable_message: {
    tag: "Couldn't read",
    question: () => "We couldn't read this email automatically. Is it about one of your applications?",
  },
  invalid_create: {
    tag: "Needs details",
    question: () => "AI wanted to add a row, but key details were missing. Create it yourself?",
  },
  ai_invalid_output: { tag: "AI unsure", question: () => "AI couldn't make sense of this email. What should happen to it?" },
  ai_proposal: {
    tag: "AI suggestion",
    question: ({ proposed, linked }) => `AI suggests ${proposed ?? "a change"}. ${linked === false ? WHICH_ONE : "Apply it?"}`,
  },
  needs_look: { tag: "Needs a look", question: () => "This email needs your decision." },
};

const FALLBACK: ReasonCopy = REVIEW_REASONS.needs_look;

const WRAPPERS = new Set(["ai_proposal", "needs_look"]);

/** The reason that explains a review: AI and needs-a-look wrappers carry the underlying rule reason. */
export function reviewReasonKey(review: ReviewItem): string {
  return WRAPPERS.has(review.reason) && review.rule_reason ? review.rule_reason : review.reason;
}

export function reviewCopy(review: ReviewItem): ReasonCopy {
  return REVIEW_REASONS[reviewReasonKey(review)] ?? FALLBACK;
}

export const AI_NOTES: Record<string, string> = {
  ai_unavailable: "AI was not used for this email.",
  ai_budget_exhausted: "AI was not used: daily limit reached.",
  ai_key_invalid: "AI was not used: your API key was rejected.",
};

export const AI_KIND_LABELS: Record<NonNullable<AiProposal["kind"]>, string> = {
  application_update: "Application update",
  job_alert: "Job alert",
  recruiter_outreach: "Recruiter outreach",
  newsletter_or_event: "Newsletter or event",
  other: "Other",
};
