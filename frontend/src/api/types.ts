export type RoleType =
  | "internship"
  | "co_op"
  | "full_time_new_grad"
  | "unknown";
export type Season = "summer" | "fall" | "spring" | "winter";
export type ApplicationStatus =
  | "applied"
  | "oa_received"
  | "interviewing"
  | "offer"
  | "offer_accepted"
  | "offer_declined"
  | "rejected"
  | "withdrawn";
export type EventType = "created" | "updated" | "deleted" | "attached" | "merged";
export type EventOrigin = "user" | "rules" | "ai";
export type FieldValue = string | number | null;
export type AutoApplyMode = "off" | "plan" | "on";

export interface PlanLine {
  message_id: string;
  action: "create" | "update" | "ignore" | "needs_look";
  reason: string;
  company: string | null;
  role: string | null;
  status: ApplicationStatus | null;
  season: Season | null;
  year: number | null;
  target: string | null;
  subject: string | null;
  sender: string | null;
  source_url: string | null;
}

export interface PlanReportResponse {
  analyzed: number;
  waiting: number;
  report: {
    counts: Record<string, number>;
    reasons: Record<string, number>;
    sample: PlanLine[];
  };
}

export interface PlanExpectedCounts {
  analyzed: number;
  create: number;
  update: number;
}

export interface Application {
  application_id: string;
  company: string | null;
  role: string | null;
  role_type: RoleType | null;
  season: Season | null;
  year: number | null;
  status: ApplicationStatus | null;
  application_date: string | null;
  /** 1, 2, 3, …; null is unknown (never defaulted). Meaningful from interviewing on. */
  interview_round: number | null;
  created_at: string;
  updated_at: string;
  version: number;
}

export interface ApplicationPage {
  items: Application[];
  next_cursor: string | null;
}

export interface ApplicationEvent {
  event_id: string;
  application_id: string;
  event_type: EventType;
  origin: EventOrigin;
  occurred_at: string;
  changes: Record<string, { before: FieldValue; after: FieldValue }>;
  source_message_id?: string | null;
  thread_id?: string | null;
  merged_application_id?: string | null;
  merge_resolutions?: Record<string, "keep" | "duplicate"> | null;
}

/** The latest change rules or the AI made to one field of a row, still its value (GET /applications/recent-changes). */
export interface RecentChange {
  application_id: string;
  field: string;
  origin: "rules" | "ai";
  changed_at: string;
  after: FieldValue;
  source_message_id: string | null;
}

export interface AiChange {
  message_id: string;
  received_at: string;
  action: "created" | "updated" | "ignored";
  reason: string;
  application_id: string | null;
  changes: Record<string, { before: FieldValue; after: FieldValue }>;
  subject: string | null;
  sender: string | null;
  source_url: string | null;
  undone_at: string | null;
}

export interface AiChangePage {
  items: AiChange[];
  next_cursor: string | null;
}

export interface ApplicationCreate {
  company: string;
  role: string;
  role_type: RoleType;
  season: Season | null;
  year: number | null;
  status: ApplicationStatus;
  application_date: string | null;
  interview_round: number | null;
}

// What the form produces. Creating requires company, role, and status; editing
// may leave them null when they were already unknown.
export interface ApplicationValues {
  company: string | null;
  role: string | null;
  role_type: RoleType;
  season: Season | null;
  year: number | null;
  status: ApplicationStatus | null;
  application_date: string | null;
  interview_round: number | null;
}

export type ApplicationPatch = Partial<ApplicationValues> & {
  expected_version: number;
};

export interface ReviewItem {
  message_id: string;
  review_version?: number;
  reason: string;
  subject: string | null;
  sender: string | null;
  evidence: string;
  received_at: string | null;
  thread_id: string | null;
  source_url: string | null;
  application_id: string | null;
  proposed_status: ApplicationStatus | null;
  proposed_season: Season | null;
  proposed_year: number | null;
  /** Only from an email that names the round explicitly; absent on older reviews. */
  proposed_interview_round?: number | null;
  ai_proposal?: AiProposal | null;
  rule_reason?: string | null;
  ai_note?: string | null;
  ai_provider?: string | null;
}

export interface AiProposal {
  company?: string | null;
  role?: string | null;
  employment_type?: RoleType | null;
  season?: Season | null;
  year?: number | null;
  status?: ApplicationStatus | null;
  requisition_id?: string | null;
  interview_round?: number | null;
  kind?:
    | null
    | "application_update"
    | "job_alert"
    | "recruiter_outreach"
    | "newsletter_or_event"
    | "other";
  evidence: Record<string, string>;
}

export type AiProviderName = "openai" | "anthropic" | "gemini" | "huggingface";

export interface AiSettings {
  auto_apply_mode?: AutoApplyMode;
  available_providers: AiProviderName[];
  hugging_face_host: string | null;
  provider: AiProviderName | null;
  key_hint: string | null;
  enabled: boolean;
  key_status: "ok" | "invalid" | null;
  requests_today: number;
  daily_limit: number;
  usage_day: string;
}

export interface AiQueueStatus {
  waiting: number;
  requests_today: number;
  daily_limit: number;
  provider_ready: boolean;
}

export interface AiSettingsUpdate {
  provider: AiProviderName;
  enabled: boolean;
  api_key?: string;
  consent?: boolean;
}

export interface ReviewPage {
  items: ReviewItem[];
  next_cursor: string | null;
}

export interface ReviewApplicationCreate extends Omit<ApplicationCreate, "status"> {
  status: ApplicationStatus | null;
}

export type ReviewResolution =
  | { action: "accept"; expected_version: number; expected_review_version: number }
  | { action: "edit"; application_id: string; patch: ApplicationPatch }
  | { action: "reject" }
  | { action: "attach"; application_id: string; expected_version: number }
  | { action: "create"; application: ReviewApplicationCreate };

/** One review to dismiss in bulk (unparseable-message reviews only). */
export interface ReviewDismissItem {
  message_id: string;
  expected_review_version: number;
}

export interface ReviewDismissResult {
  message_id: string;
  result: "dismissed" | "not_found" | "version_conflict";
}

export interface SenderIgnoreRule {
  rule_id: string;
  kind: "address" | "domain";
  value: string;
  created_at: string;
}

/** The owner's whole rule set; `version` covers every rule and goes up on each add or remove. */
export interface SenderIgnoreRules {
  version: number;
  items: SenderIgnoreRule[];
}

export interface ReviewResolutionResult {
  message_id: string;
  action: ReviewResolution["action"];
  application_id: string | null;
}

export interface MergeRequest {
  duplicate_id: string;
  expected_keep_version: number;
  expected_duplicate_version: number;
  resolutions: Record<string, "keep" | "duplicate">;
}

export interface SyncRun {
  run_id: string;
  mode: "import" | "incremental" | "rescan";
  status: "pending" | "running" | "completed" | "partial" | "failed" | "reconnect_required";
  started_at: string;
  import_after: string | null;
  processed_count: number;
  completed_at?: string | null;
  last_success_at: string | null;
}

export interface AccountStatus {
  state: "active" | "deleting" | "deleted";
}

/** GET /journey (Sankey of status history); see backend app/domain/journey.py for the invariants. */
/** accepted / declined: the owner's offer outcome, after Offer. */
export type JourneyOutcome = "rejected" | "withdrawn" | "no_response" | "waiting" | "accepted" | "declined";

export interface JourneyNode {
  id: string;
  label: string;
  kind: "stage" | "outcome";
  stage: string;
  outcome: JourneyOutcome | null;
  column: number;
  /** Applications flowing in (the root: flow_total). */
  value: number;
  /** Applications whose path ends here. */
  remaining: number;
}

export interface JourneyLink {
  source: string;
  target: string;
  value: number;
  application_ids: string[];
}

export interface JourneyBucket {
  key: "unknown_cycle" | "unknown_role_type" | "unknown_date" | "unknown_status";
  label: string;
  count: number;
  application_ids: string[];
}

/** One recorded status change; `from`/`to` are null when the event recorded no status on that side. */
export interface JourneyStatusChange {
  at: string;
  from: ApplicationStatus | null;
  to: ApplicationStatus | null;
  origin: "user" | "rules" | "ai";
}

/** An in-scope application's status changes, oldest first (rows with none are omitted). */
export interface JourneyStatusHistory {
  application_id: string;
  changes: JourneyStatusChange[];
}

export interface Journey {
  as_of: string;
  no_response_days: number;
  total: number;
  flow_total: number;
  status_event_count: number;
  nodes: JourneyNode[];
  links: JourneyLink[];
  excluded: JourneyBucket[];
  status_history: JourneyStatusHistory[];
}

export interface JourneyQuery {
  cycle_season?: Season;
  cycle_year?: number;
  role_type?: RoleType;
  from?: string;
  to?: string;
  no_response_days?: number;
}
