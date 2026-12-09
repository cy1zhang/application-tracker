# Application Tracker — AWS Technical Design

Status: Proposed; accompanies [PRD](PRD.md)
Date: 2026-09-11

## Architecture

Use a static React/TypeScript dashboard on AWS Amplify Hosting, a Python FastAPI API on Lambda through API Gateway, and DynamoDB on-demand tables. Amazon Cognito federates Google sign-in. Gmail authorization is a separate server-side OAuth flow requesting read-only access and offline authorization.

EventBridge Scheduler invokes a dispatcher daily. The dispatcher pages through connected accounts and enqueues sync tasks in SQS. A worker Lambda processes bounded batches and enqueues continuations. This avoids running a whole 90-day import inside an HTTP request or one Lambda invocation.

```mermaid
flowchart TD
    Browser[Dashboard on Amplify] --> Cognito[Cognito / Google sign-in]
    Browser --> Gateway[API Gateway]
    Gateway --> API[FastAPI Lambda]
    API --> DB[(DynamoDB)]
    API --> Queue[SQS sync queue]
    Schedule[EventBridge daily schedule] --> Dispatcher[Dispatcher Lambda]
    Dispatcher --> Queue
    Queue --> Worker[Sync worker Lambda]
    Worker --> Gmail[Gmail API]
    Worker --> AI[Selected BYOK provider]
    Worker --> DB
    Queue --> DLQ[Dead-letter queue]
```

Use AWS SAM/CloudFormation for backend infrastructure, with Amplify hosting configuration documented alongside it. Proposed region: us-east-1, subject to account and residency preferences. Keep Lambdas outside a VPC initially so internet API access does not require a NAT gateway. Limit concurrency and configure AWS budget alerts before deployment; no cost estimate is promised without workload and current pricing review.

## Identity and authorization

Use a Cognito user pool with Google federation and authorization-code flow with PKCE for the browser. API Gateway validates access tokens; the API derives ownership from the verified subject, never a request-supplied user ID. Restrict CORS to deployed frontend origins.

Connecting Gmail uses a separate Google OAuth web-server client and single-use state tied to the signed-in user, with a short expiry. Redeem authorization codes only on the backend, request offline access, and preserve an existing refresh token when Google does not issue a replacement. Verify the connected Gmail identity matches the sign-in email for the initial one-account scope. Cognito sign-in alone does not provide durable Gmail permission.

The callback consumes state atomically and redirects without tokens in the URL. Return only connection status and masked provider-key metadata to the browser. Never put refresh tokens or BYOK secrets in local storage.

## Storage

Prefer explicit tables rather than a generalized data framework:

| Table | Keys and content |
|---|---|
| Users | User subject; preferences, connection state, encrypted credentials, deletion flag, daily AI usage |
| Applications | User subject + application ID; fields, field provenance, last event time, per-field correction timestamps, version |
| Events | User subject + Gmail message ID (manual events use generated IDs); extraction outcome, evidence, application link, review state, before/after values |
| SyncRuns | User subject + run ID; fixed import boundary, cursor, counts, failures, checkpoint, lease expiry |
| OAuthStates | Hashed random state; user binding and short TTL, atomically consumed |

Use a Users index for connected-account enumeration. Apply pagination throughout. Gmail message IDs are scoped by user. Use DynamoDB conditional writes/transactions for event deduplication, application mutation, and revision history so a retried job cannot create a second application before recording the first event. Store rejected and ignored outcomes to avoid repeated proposals.

Use KMS envelope encryption for per-user refresh tokens and API keys, binding encryption context to user ID and credential type. Keep the application's Google client secret in Secrets Manager. Worker/API roles get only necessary table and KMS permissions. Credentials are never returned after saving.

## API boundaries

- `GET/POST /applications`; `GET/PATCH/DELETE /applications/{id}`.
- `GET /applications/{id}/events`.
- `POST /applications/{id}/merge` with the duplicate ID, expected versions of both records, and explicit resolutions for conflicting fields; the path ID is retained.
- `GET /reviews`; `POST /reviews/{id}/resolve` with accept/edit/reject/attach/create action.
- `POST /gmail/connect`; `GET /oauth/google/callback`; `DELETE /gmail/connection`.
- `GET /settings`; `PUT/DELETE /settings/ai` (one active provider/key).
- `POST /syncs`; `GET /syncs/latest`.
- `DELETE /account`.

Manual merges verify ownership and expected versions of both applications and require explicit conflict resolutions. Atomically mark the duplicate as merged into the retained record and record the merge event. Preserve event provenance and expose both histories through the retained application; resolve merged IDs during matching and review so replay cannot recreate the duplicate. Reject self-merges and stale requests; conditional writes prevent concurrent merge cycles.

Use optimistic versions for user edits and review resolution. POST sync returns 202 with run ID or an existing active run. Validate all input schemas, enforce owner access, and avoid returning raw upstream exception bodies.

## Sync and recovery

1. Dispatcher enumerates connected, non-deleting accounts and queues idempotent daily jobs.
2. Worker acquires a conditional per-user lease; manual and daily sync share the same lock.
3. Initial import uses a fixed 90-day Gmail search boundary and pagination. Candidate queries cover acknowledgments, assessments, interviews, offers, and rejections; exclude spam/trash initially. These filters are a documented recall limitation.
4. After import, use Gmail history IDs for incremental changes and inspect new messages. Persist a history checkpoint only when all preceding work has a durable outcome.
5. If a history ID is stale, rescan from the last successful sync time with overlap, using pagination and the same deduplication. Do not reset to a 90-day window that could silently miss a longer outage.
6. Decode plain text/HTML safely, strip quoted duplicates when possible, and limit content size. Fetch only the relevant thread context needed for classification. Never execute HTML or follow email links automatically.
7. Apply rules; invoke AI only when necessary and within the atomic per-user request budget. Resolve event ordering and application identity before mutation.
8. Persist an applied, ignored, review-required, or retryable outcome. Continue unfinished batches through the queue with durable checkpoints before approaching Lambda limits.
9. Retry transient Gmail/provider failures with backoff and bounded attempts. Permanent credential errors expose reconnect/key-replacement state. SQS redrive and alarms handle exhausted jobs; provider errors can produce reviewable events without halting rules.

DynamoDB commits and SQS sends are not atomic. Pending continuation state remains durable; a recurring recovery pass re-enqueues expired leases/incomplete continuations. Message delivery is at least once, and all consumers must be idempotent. Configure queue visibility above worker execution time and use partial batch failure handling.

Recheck connection/deletion generation before external calls and commits. Disconnect/delete increments that generation so stale queued work is discarded. Account deletion first disables work, then removes user partitions and Cognito identity. Application deletion keeps a minimal message-ID tombstone until account deletion to prevent an overlapping rescan from recreating it; disclose this behavior in the UI.

## Classification and reconciliation

Rules emit typed candidate fields, source evidence, and a reason. A null extracted status is never defaulted to Applied. For a candidate with no established stage, persist a review item without creating a new application; if an application already matches, leave its status unchanged. Independently supported non-status fields can still be reconciled. Strong application identity is a prerequisite for automatic mutation; company-name equality is insufficient. Existing thread links and requisition IDs take precedence; conflicts go to review.

Provider adapters implement one small extraction interface for OpenAI, Anthropic, and Gemini. Validate provider-specific outputs into a common schema with nullable company/role/type/season/year/status/interview_round fields and evidence spans. Pin tested model IDs in deployment configuration; verify structured-output support and data handling for those models before shipping.

Treat email text as untrusted data. Extraction calls have no tools, cannot choose destinations, cannot modify credentials, and never receive other users' data. Do not trust instructions embedded in email or a model's self-reported confidence. Validate evidence against supplied content; uncertainty or conflicts require review.

Manual corrections record a per-field correction timestamp and provenance rather than a permanent lock. Existing or replayed evidence cannot overwrite a correction. A later email with a clear application match and supporting evidence may update the field; compare the email receipt timestamp with the correction timestamp, not the time the worker processes it. Ambiguous ordering or contradictory evidence goes to review. Store event time separately from ingestion time; old messages can enrich history without regressing current status. Terminal-state reopening requires review. Missing cycle values remain null.

### Statuses, offer outcomes, and interview rounds

`ApplicationStatus` is applied, oa_received, interviewing, offer, offer_accepted, offer_declined, rejected, withdrawn. `MANUAL_ONLY_STATUSES` (the two offer outcomes) are set only by the owner (API create/patch, review edit/create, the sheet); `AUTOMATION_STATUSES` is everything else. Applications carry a nullable `interview_round` (strict integer 1-99), settable only when the resulting status is interviewing or later; a status change never clears it; it is audited like every other field.

One guard pair in `app/domain/applications.py` covers every automation path:

- `automation_may_set_status(proposed, current)`: false for a proposed offer outcome and for any status change on a row that holds one. Used by AI output validation (`ExtractionOutput`; the provider schema's status enum is `AUTOMATION_STATUSES`, so an output naming an outcome is invalid and the message falls back to rules/review), rules (`_would_regress` sends such mail to review as `status_regression`), reconcile (an outcome is never proposed), auto-apply `decide` (a stored plan is rebuilt without validation, so a plan naming an outcome becomes `needs_look`), the email repository writes (`record`, `execute` update and create; the last line of defence, and review items never store an outcome as `proposed_status`), local AI suggestions, and review accept (a stored proposal naming an outcome is refused with 422). Accepting a review that moves a row off an outcome is the owner's decision and is allowed.
- `automation_may_set_round(proposed, current, resulting_status)`: a round is written only with interview mail (resulting status interviewing) and only upward; a lower round goes to review as `round_regression`, the same round is no change.

Rules read a round only from an interview invitation that names it explicitly (`invites you to a second round interview`, `the third round of interviews`, `a 2nd round interview`, `round two interviews`; all synthetic phrasing). Two different rounds in one email are `conflicting_stages`. "Final round" and "next round" carry no number and match no rule, so linked mail goes to review as `unknown_stage`. The AI schema has an optional `interview_round` with an evidence quote; validation keeps it only when the extraction's status is interviewing and the quote itself is an invitation to exactly that round (`ROUND_INVITATION`: invite/schedule/move forward/advance to an ordinal or numbered round of interviews), with no hedging, negation, or past-round wording (completed, after, following, last, previous, thanks for) earlier in its sentence. "Second round of applications" or "thanks for your second round interview" never yield a round. Both rules and AI validation then read the whole sentence through one helper (`email_rules.invited_round`; sentences end at `.!?;`, hard-wrapped lines are joined): a sentence that also offers another round ("a second round interview or a third round interview", "second or third round"), sets a condition anywhere ("if you pass the assessment", "provided you complete the take-home", "once ..."), or reports the invitation in the past ("last week, we invited you ...", "... ago") names no round. Rules send such mail to review (`conflicting_stages` for alternatives, otherwise `nonaffirmative_event`); the AI keeps its status checks but drops the round. AI validation finds each sentence from the quote's own position in the email (from the boundary before the quote to the one after it), so a quote that keeps its end punctuation or spans a boundary is still read with the rest of its sentence; a quote whose source cannot be located is refused. Stored plans are checked again when they are read (`extraction_from_plan`): an enum in another spelling, a non-whole or out-of-range year or round, or a round without a stored quote that `invited_round` accepts marks the plan invalid, and `decide` sends it to review (`ai_invalid_output`) without stopping later plans. `execute` refuses any decision that writes null to a field or a round outside 1–99. Reviews carry `proposed_interview_round`; accept copies it (checked against the resulting status).

### Journey

`GET /journey` folds each in-scope row's status events (one owner-partition read, as before) and its current status into a path on the ladder applied → oa_received → interviewing → round_2 ("2nd round") → round_3 ("3rd round+") → offer. Round stages come from the row's current `interview_round` when the status is interviewing or later, and a number implies the rounds below it (a row at round 3 is drawn through Interviewing and 2nd round to 3rd round+): rounds only rise and status changes never clear them, so the current round is the deepest reached (an owner's correction wins) and no round history is needed. A null round is never counted as round 1 or 2. Offer ends at `offer.accepted` ("Accepted offer"), `offer.declined` ("Declined offer"), an exit, or `offer.waiting` ("Offer open") while it has no outcome yet. Each row ends at exactly one node, so flow is conserved; node labels stay unique for the SankeyMATIC export.

## Automatic tracking (auto-apply)

Messages the rules cannot apply are queued (`pending_ai`). The sync worker
drains the queue with the owner's configured hosted provider
(`backend/app/services/ai_queue_drain.py`): oldest first, at most five provider
calls per job, each reserved against the shared daily limit (50) before it is
made. A drain starts when a sync run completes, after AI or automatic tracking
is enabled in Settings, and from the 15-minute recovery pass; a per-owner lease
stops two drains paying for the same message. Invalid output is retried at most
three times before the message goes to review. `GET /ai-queue/status` reports
the waiting count. This is verified offline only, with fake providers (see
`HANDOFF.md`).

A per-owner mode `auto_apply_mode` (`off` | `plan` | `on`, default `off`) is stored on the Users item; `PUT /settings/auto-apply` accepts only `off` or `plan`, and `on` is reached only through plan approval. When `off`, behavior is unchanged. Messages that rules cannot resolve go to an AI queue; the AI output is validated, then collected into a dry-run plan that the owner approves once. Apply creates or updates applications through the normal audited repository transactions with origin `ai`, and every applied change can be undone. Undo restores the stored before-values exactly (`ApplicationRestore`), in one version-guarded transaction with a `user` audit event, including a round the row held at an earlier status; a stored record that cannot be restored is `409 not_undoable`. Full design: `docs/superpowers/specs/2026-10-24-auto-apply-sheet-design.md`.

## Operations and verification

CloudWatch logs contain request/run identifiers, counts, duration, and sanitized error categories; retention is 14 days. Alarm on dead-letter messages, dispatcher/worker failures, and repeated sync failures. Do not log email bodies, evidence, model prompts/responses, secrets, or full upstream exceptions.

Tests must cover parser fixtures, cycle extraction, unknown-stage review and status preservation, role collisions, event ordering, correction replay protection and later updates, duplicate merges and replay protection, review actions, malformed AI output, prompt injection, key failures, daily caps, queue duplication, interrupted continuations, account deletion races, and cross-user authorization. Use provider stubs for automated tests and synthetic emails only in the public repository.

Maintain an agent-authored synthetic classification suite with expected fields, application identity, and automatic/review/ignore outcomes. Use fixed fixtures and provider stubs in CI; live provider evaluation is a separate, explicitly configured run. Measure automatic-update precision separately for rules and each enabled provider, counting any incorrect application association or changed field as an incorrect update. Report counts, uncertainty, and automatic-processing coverage; zero automatic updates means unmeasured precision.

The PRD targets are 98% automatic-update precision and 90% end-to-end relevant-email recall. Measure recall against a labeled sample that includes candidate-search misses and non-application mail. Use an authorized, separately labeled held-out real-email sample before claiming real-inbox accuracy; synthetic results alone do not establish it. Keep real data and labels out of Git and do not use the held-out sample to tune rules or prompts. Record provider/model and rule versions for reproducibility. Until this evaluation exists, report real-email quality as unmeasured.

Deployment verification includes Google sign-in, separate Gmail consent, one real 90-day test-account import, repeat-sync deduplication, scheduled execution without a browser, revoked-token recovery, and deletion. CI runs backend/frontend checks and validates infrastructure templates. No live integration should be labeled tested before credentials and an AWS deployment exist.

## Public launch dependencies

Google Cloud configuration is required even though hosting is on AWS. The restricted Gmail scope and server-side processing require reviewing applicable verification/security assessment obligations and Google Limited Use rules, including AI-provider handling. Testing-mode Gmail refresh tokens generally expire after seven days. A public source repository is independent of whether the hosted app is approved for public Gmail access.

Launch also requires provider data-policy review, privacy/deletion pages, verified OAuth domains/redirects, AWS budget and concurrency settings, model selections, and live end-to-end checks. Start with designated test accounts while completing these tasks.

## References

- [Cognito authentication with external providers](https://docs.aws.amazon.com/cognito/latest/developerguide/cognito-how-to-authenticate.html)
- [Scheduled Lambda invocation](https://docs.aws.amazon.com/lambda/latest/dg/with-eventbridge-scheduler.html)
- [Google server-side OAuth and offline access](https://developers.google.com/identity/protocols/oauth2/web-server)
- [Gmail synchronization](https://developers.google.com/workspace/gmail/api/guides/sync)
- [Gmail scopes and verification](https://developers.google.com/workspace/gmail/api/auth/scopes)
