Read-only review at `0603249`: **12 findings**. All **657 targeted existing tests passed**; additional in-memory reproductions confirmed the failures below. No repository files changed, and no live inbox or provider calls were made.

1. **P1 — Automatic processing queues mail for a removed worker.** [email_processing.py:71](/Users/alexz/Projects/application-tracker/backend/app/services/email_processing.py:71)  
   With automatic mode `on`, every non-applied rule decision returns `pending_ai` before hosted escalation. New applications therefore remain queued indefinitely despite configured cloud AI; recovery only executes already-saved plans. **Fix:** connect pending extraction to the supported cloud providers, with manual-review fallback. **Confidence: high.**

2. **P1 — Different requisitions can update the wrong application.** [application_matching.py:141](/Users/alexz/Projects/application-tracker/backend/app/services/application_matching.py:141)  
   Existing Acme/SWE application has `R-OLD`; an assessment email names `R-NEW` on another thread. Requisition lookup misses, name fallback matches `R-OLD`, and `decide()` advances that application while attaching `R-NEW`. The distinct-requisition protection only handles Applied confirmations. **Fix:** reject name matches with explicitly conflicting known requisitions; route unresolved identity to review. **Confidence: high.**

3. **P1 — A conflicting cycle creates a duplicate despite an exact requisition match.** [auto_apply.py:154](/Users/alexz/Projects/application-tracker/backend/app/services/auto_apply.py:154)  
   An existing Summer application and incoming Fall interview both identify `R-1`. `_cycle_conflicts()` converts the authoritative match into `NoMatch`, then creates another application for `R-1`. An existing test explicitly expects this behavior. **Fix:** send conflicting facts for the same requisition to review instead of creating another identity. **Confidence: high.**

4. **P1 — Short evidence quotes bypass negation and conditional guards.** [ai_extraction.py:203](/Users/alexz/Projects/application-tracker/backend/app/services/ai_extraction.py:203)  
   Both “We cannot schedule an interview” and “If selected, we will schedule an interview” validate as Interviewing when the model quotes only “schedule an interview.” Guards inspect the shortened quote rather than its source sentence. **Fix:** validate affirmation, negation, and conditions against the containing source context before accepting a status. **Confidence: high.**

5. **P1 — Hosted reconciliation ignores the extracted email kind.** [ai_reconcile.py:78](/Users/alexz/Projects/application-tracker/backend/app/services/ai_reconcile.py:78)  
   A linked recruiting email offering to schedule a call produces `unknown_stage`. Even when the model correctly labels it `recruiter_outreach`, reconciliation can automatically advance the existing application to Interviewing. **Fix:** require `APPLICATION_UPDATE` before automatic reconciliation; preserve other kinds without application mutations. **Confidence: high.**

6. **P1 — Plan execution bypasses account-deletion fencing.** [dynamodb_email.py:1124](/Users/alexz/Projects/application-tracker/backend/app/repositories/dynamodb_email.py:1124)  
   The plan-worker guard checks only `auto_apply_mode == "on"`. Beginning deletion leaves that field intact, so a saved plan still creates applications while `deletion_state="deleting"`. A worker holding plans across the partition sweep can recreate deleted records. **Fix:** transactionally reject deletion states and bind execution to the saved Gmail generation. **Confidence: high.**

7. **P2 — Recovery can prevent retry exhaustion indefinitely.** [sync_dispatch.py:110](/Users/alexz/Projects/application-tracker/backend/app/services/sync_dispatch.py:110)  
   A permanent failure leaves a 12-minute lease; recovery publishes a fresh SQS message every 15 minutes. Each fresh delivery starts at receive count 1. If recovery claims first, the original redelivery returns `None` and is acknowledged, bypassing the handler’s five-attempt limit and DLQ alarm. **Fix:** persist failure attempts per run/checkpoint rather than relying solely on SQS receive counts. **Confidence: high.**

8. **P2 — Successful updates make subsequent messages in the same page stale.** [sync_worker.py:53](/Users/alexz/Projects/application-tracker/backend/app/services/sync_worker.py:53)  
   Candidates load once. An assessment updates application version 1→2; a following interview still uses version 1 and raises `RetryableSyncOutcome`. Ordinary related messages require repeated whole-page deliveries and can consume the failure limit. **Fix:** refresh candidates after committed mutations, or update the in-memory candidate state. **Confidence: high.**

9. **P2 — “No change” discards newly learned identity links.** [auto_apply.py:214](/Users/alexz/Projects/application-tracker/backend/app/services/auto_apply.py:214)  
   A confirmation matching an existing Applied row introduces a requisition and new thread but changes no displayed fields. The ignored outcome retains neither link in application history. A later message naming that requisition with different role wording can create a duplicate. **Fix:** persist verified thread/requisition associations even for no-op field updates. **Confidence: high.**

10. **P2 — AI validation accepts an inferred single year from a year range.** [ai_extraction.py:199](/Users/alexz/Projects/application-tracker/backend/app/services/ai_extraction.py:199)  
    `Winter 2026-27` validates as Winter **2026** because year support is a substring check. This contradicts the deterministic parser’s explicit rejection of ranges naming no single year. **Fix:** share the range-aware cycle validation and leave ambiguous years null. **Confidence: high.**

11. **P2 — MIME charset is ignored, corrupting application identity.** [gmail_message.py:189](/Users/alexz/Projects/application-tracker/backend/app/services/gmail_message.py:189)  
    A valid ISO-8859-1 body declaring its charset decodes `Nestlé` as `Nestl�`. That corrupted name reaches extraction and matching, potentially creating a separate company/application. **Fix:** carry each MIME part’s declared charset into decoding, with a controlled fallback for invalid declarations. **Confidence: high.**

12. **P2 — Permission/configuration failures permanently invalidate valid provider keys.** [ai_providers/__init__.py:83](/Users/alexz/Projects/application-tracker/backend/app/services/ai_providers/__init__.py:83)  
    Every HTTP 403 becomes `invalid_key`. A Gemini `PERMISSION_DENIED` response with `SERVICE_DISABLED` consequently marks a valid key invalid; enabling the service later does not restore processing. **Fix:** classify explicit credential failures separately from service, permission, and model-access errors. **Confidence: high.**

Checked and found fine:

- Owner-scoped repository keys, atomic application/audit writes, and same-message replay protection.
- Gmail OAuth state expiry/replay protection, mailbox identity checks, and refresh-token `invalid_grant` handling.
- Initial history snapshots, final-page cursor commits, and expired-history rescan overlap.
- Attachment/quoted-reply exclusion, bounded AI inputs/responses, provider timeouts, redirect blocking, and sanitized errors.
- Hugging Face exclusion is enforced by the API allowlist. Its adapter remains in source; its presence alone is not a functional defect.

