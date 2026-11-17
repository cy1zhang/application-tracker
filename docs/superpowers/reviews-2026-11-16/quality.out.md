Reviewed `claude/fable-review` at `0603249`. No repository files changed. **95 targeted backend tests passed.** I reproduced the frontend dependency crash on Node 23.7.0. Full-suite, CI, and live AWS results were not reverified.

No P0 finding emerged. The main defect is that automatic tracking still depends on the removed local worker.

1. **P1 — Automatic mode strands ambiguous messages outside manual review.**  
   [email_processing.py:71](/Users/alexz/Projects/application-tracker/backend/app/services/email_processing.py:71), [Sheet.tsx:177](/Users/alexz/Projects/application-tracker/frontend/src/sheet/Sheet.tsx:177)  
   **Scenario:** With mode `on` or `plan`, a message the rules cannot apply becomes `pending_ai` before hosted AI escalation runs. Both review screens disable Ollama, and the handoff records the worker’s removal. Configuring Gemini therefore does not make these messages progress; they also do not appear as ordinary pending reviews.  
   **Fix:** Connect this queue to the selected hosted provider, with manual-review fallback when no classifier is available. Add a processing-to-visible-result integration test. **Confidence: high.**

2. **P2 — Users cannot stop automatic tracking through the UI.**  
   [SettingsPanel.tsx:14](/Users/alexz/Projects/application-tracker/frontend/src/sheet/SettingsPanel.tsx:14), [AiSettings.tsx:73](/Users/alexz/Projects/application-tracker/frontend/src/settings/AiSettings.tsx:73)  
   **Scenario:** After reaching `on`, Settings exposes no transition back to `off`. “Disable AI” changes only hosted-provider settings; rules and any manually restarted local worker can continue processing automatically.  
   **Fix:** Expose an automatic-tracking stop control using the existing `/settings/auto-apply` endpoint. Label provider enablement separately. **Confidence: high.**

3. **P2 — Plan progress does not track actual work completion.**  
   [PlanBanner.tsx:25](/Users/alexz/Projects/application-tracker/frontend/src/sheet/PlanBanner.tsx:25), [ai_plan.py:104](/Users/alexz/Projects/application-tracker/backend/app/api/ai_plan.py:104)  
   **Scenario:** Analysis finishes after the banner loads, but its report never refreshes because the effect depends only on mode. After approval, the API immediately sets mode `on`; the UI treats that as completion even while SQS still has plans to apply, removes “Applying…”, and stops refreshing applications.  
   **Fix:** Refresh analysis progress while waiting and poll durable remaining-work/job status after approval. Mode alone cannot indicate completion. **Confidence: high.**

4. **P2 — Queue, plan, and activity reads repeatedly materialize the entire owner history.**  
   [dynamodb_email.py:208](/Users/alexz/Projects/application-tracker/backend/app/repositories/dynamodb_email.py:208), [dynamodb_email.py:418](/Users/alexz/Projects/application-tracker/backend/app/repositories/dynamodb_email.py:418), [sync_candidates.py:11](/Users/alexz/Projects/application-tracker/backend/app/services/sync_candidates.py:11)  
   **Scenario:** A queue request with `limit=25` still reads every Gmail event. Plan reports read that history twice and load history separately for every application. Each AI-changes page repeats the full read; the frontend eagerly retrieves all pages.  
   **Fix:** Add indexed queue/plan/activity queries with storage-level pagination and maintain matching metadata without one history query per application.  
   **At ~1,500 messages:** The event read alone does not establish a timeout. The larger risks are application-history fan-out and repeated pagination: 1,500 qualifying changes mean 30 pages materializing roughly 45,000 event records. These are owner-scoped `Query` calls, not table-wide DynamoDB `Scan`s. **Confidence: high.**

5. **P2 — Backfill remains an unbounded synchronous write loop.**  
   [dynamodb_email.py:257](/Users/alexz/Projects/application-tracker/backend/app/repositories/dynamodb_email.py:257)  
   **Scenario:** A backlog of 1,500 eligible messages requires 1,500 sequential updates inside an API Lambda with a 29-second timeout. An average of 20 ms per update already exceeds that deadline before reads and other work. The caller receives failure after partial progress.  
   **Fix:** Run bounded backfill batches through SQS, or return a continuation cursor and progress. Existing conditional marks make retries resumable, but do not prevent timeouts. **Confidence: high.**

6. **P2 — The Node pin is declared but not activated or enforced locally.**  
   [package.json:7](/Users/alexz/Projects/application-tracker/frontend/package.json:7), [package-lock.json:3102](/Users/alexz/Projects/application-tracker/frontend/package-lock.json:3102), [DEVELOPMENT.md:40](/Users/alexz/Projects/application-tracker/docs/DEVELOPMENT.md:40)  
   **Scenario:** Following the documented commands under default Node 23.7.0 crashes while importing jsdom. Locked jsdom pulls undici 8.12.3, whose decompression module binds the unavailable `zlib.createZstdDecompress`. Test setup never executes.  
   **Smallest fix:** Activate Node 22.23.3 before running npm, then verify `node --version`. Add `nvm use` to setup instructions and enforce the existing engine declaration during installation. Dependency downgrades or test polyfills are unnecessary. CI already selects `.nvmrc`. **Confidence: high.**

7. **P2 — Saving an untested API key displays “Key status: working.”**  
   [dynamodb_ai.py:88](/Users/alexz/Projects/application-tracker/backend/app/repositories/dynamodb_ai.py:88), [AiSettings.tsx:119](/Users/alexz/Projects/application-tracker/frontend/src/settings/AiSettings.tsx:119)  
   **Scenario:** Any syntactically valid key is saved with status `ok`, without a provider request. The UI immediately calls it working—even if the key is invalid or automatic mode prevents any provider call.  
   **Fix:** Display “Saved; not verified” until a successful provider response establishes validity, or use wording that accurately describes the existing status. **Confidence: high.**

8. **P2 — Duplicated form validation has diverged in the spreadsheet editor.**  
   [EditableCell.tsx:81](/Users/alexz/Projects/application-tracker/frontend/src/sheet/EditableCell.tsx:81), [EditableCell.tsx:187](/Users/alexz/Projects/application-tracker/frontend/src/sheet/EditableCell.tsx:187), [ApplicationForm.tsx:66](/Users/alexz/Projects/application-tracker/frontend/src/applications/ApplicationForm.tsx:66)  
   **Scenario:** Grid editing permits clearing known company/role/status values; detail editing rejects the same correction. Grid text inputs also omit the form’s 200-character limit. Pasting a longer role produces a backend 422 and closes the editor through the sheet’s error callback, losing the draft.  
   **Fix:** Share edit validation, retain drafts on validation failure, and consistently permit explicit unknown values where the PATCH API supports them. **Confidence: high.**

9. **P2 — The performance test excludes the expensive production path.**  
   [test_plan_apply.py:179](/Users/alexz/Projects/application-tracker/backend/tests/test_plan_apply.py:179)  
   **Scenario:** `test_report_performance_1200_plans` loads plans before starting its timer and has no existing applications. It can pass despite regressions in history retrieval and per-application history loading. Here it passed with **0.426 seconds** of measured simulation.  
   **Fix:** Add deterministic query-count/bounded-work checks against a populated application/history fixture. Measure end-to-end latency separately; retain this test as a simulation microbenchmark. **Confidence: high.**

10. **P3 — Operational documentation gives contradictory current instructions.**  
    [AGENTS.md:19](/Users/alexz/Projects/application-tracker/AGENTS.md:19), [DEVELOPMENT.md:154](/Users/alexz/Projects/application-tracker/docs/DEVELOPMENT.md:154), [VERIFICATION.md:107](/Users/alexz/Projects/application-tracker/docs/VERIFICATION.md:107), [README.md:1](/Users/alexz/Projects/application-tracker/README.md:1)  
    **Scenario:** A maintainer follows instructions for the removed “Analyze with Ollama” control or tries enabling Hugging Face through its model parameter. AGENTS still advertises account-deletion controls, while VERIFICATION says application deletion has no UI; the current row menu does expose application deletion. README contains only a title.  
    **Fix:** Reconcile current behavior with the handoff, mark historical deployment evidence explicitly, and make README point to setup and current limitations. TECHNICAL_DESIGN’s automatic-tracking section also needs to identify its local-worker dependency. **Confidence: high.**

11. **P3 — Hugging Face retirement is incomplete across configuration and runtime.**  
    [dependencies.py:196](/Users/alexz/Projects/application-tracker/backend/app/api/dependencies.py:196), [ai_providers/__init__.py:123](/Users/alexz/Projects/application-tracker/backend/app/services/ai_providers/__init__.py:123), [template.yaml:32](/Users/alexz/Projects/application-tracker/infra/template.yaml:32)  
    **Scenario:** Supplying `HUGGING_FACE_MODEL_ID` still configures the worker, but the API always excludes Hugging Face from selectable providers. Existing stored Hugging Face settings can still reach its adapter in hosted escalation when automatic mode is `off` and its model is configured. Thus it is neither fully removed nor normally configurable.  
    **Fix:** Complete retirement across runtime, stored-setting handling, schema, deployment configuration, tests, and docs; otherwise restore one consistent availability policy. **Confidence: high.**

12. **P3 — Superseded frontend paths remain maintained and tested.**  
    [ApplicationList.tsx:42](/Users/alexz/Projects/application-tracker/frontend/src/applications/ApplicationList.tsx:42), [ReviewQueue.tsx:91](/Users/alexz/Projects/application-tracker/frontend/src/reviews/ReviewQueue.tsx:91)  
    **Scenario:** `ApplicationList` has no application caller, while its old sorting/counting helpers remain alongside sheet sorting. Ollama controls, state, panel, and client calls remain behind a flag disabled by every mounted review screen. Tests can stay green for these paths without exercising accessible product behavior.  
    **Fix:** Remove the superseded list and exclusively owned helpers; remove browser Ollama functionality if its retirement is intended. Preserve shared filtering, labels, and backend dependencies identified below. **Confidence: high.**

Reachability and removal impact:

| Area | Still reachable? | What removal touches |
|---|---|---|
| `backend/local_tools`, worker, LaunchAgent | Yes, through explicit CLI commands; installation is not automatic. Handoff records uninstall. | CLI/auth/keyring/lock code, local dependency group, tests, `.env.local-tools.example`, docs, Cognito `LocalToolsClient`, JWT audience and output. Answer-key tools also use local authentication/API support. |
| `local_review_ai` | Yes. Review routes remain mounted; queue and message-content services import its fetch helper/exceptions. | Extract shared message-fetch functionality before deleting review-specific code/routes/tests. |
| Browser Ollama | No reachable control in the current mounted UI; implementation remains imported. | Panel, Ollama transport, review state/flag, exclusive API helpers and tests. |
| Hugging Face | Blocked for new configuration; conditionally reachable for stored settings. | Finding 11’s runtime/configuration surfaces, including deploy example, SAM parameter/environments, enum/schema, tests and documentation. |
| Frontend dev tooling | Yes. `localOnlyApi` is registered by Vite. | Keep it: it prevents remotely originating proxy requests from inheriting backend loopback authentication. |
| `/messages` routes | Yes, through answer-key export/scoring tools. | Removing them breaks those tools; no dashboard caller does not make them orphaned. |
| Account deletion | API and resumed-deletion UI remain reachable; initiation control is absent. | Preserve deletion handlers, recovery, account events and APIs unless deliberately retiring the feature. |
| Example environment variables / infra parameters | No additional definitively unused entries found. | Local AWS variables feed SDK configuration; local-tool variables feed its parser. `ReserveConcurrency` and alarm parameters remain referenced. Hugging Face is the inconsistent retained configuration. |

Checked and found fine:

- Backend/frontend application-status values agree; active UI labels share `STATUS_LABELS`.
- Owner isolation and stale-write tests exist for CRUD, merges, reviews, queue results, plans and undo. I found no verified ownership bypass or missing version guard in these reviewed paths.
- Deleting/deleted-account router enforcement includes the newer AI and message routes.
- CI uses pinned Node, offline backend/provider tests, infrastructure validation and deploy-script tests; it does not claim live-provider verification.
- No real `.env` contents were read or printed. No slow/flaky-test defect was established beyond the performance-test coverage weakness above.

