# Tracker refresh implementation plan

**Goal:** Fix overflow, simplify the tracker, and update recruiting records from email evidence.
**Architecture:** Retain React/FastAPI/DynamoDB and authenticated mutation/audit APIs. Reuse Gemini extraction and evidence validation. No raw email or credentials in Git or logs.
**Spec:** Owner request and screenshots, November 10, 2026.

## Decisions
- Remove Type column and role-type filter; retain stored values and detail editing. Reason: redundant unknowns. Cost: filter may need restoring.
- Move maintenance navigation behind Activity; default to Applications. Retain review and undo. Reason: user rejects persistent bottom tabs. Cost: one extra action for maintenance.
- White/slate palette, blue accent, restrained typography, bounded wrapping columns; keep inline editing. Cost: owner may prefer another palette.
- Owner authorizes Gemini and live tracker updates. Do not infer dates or collapse distinct requisitions/cycles.
- Gmail reconnect and AWS login completed by owner. Gemini key deferred by owner. No merge to main without owner approval.

## UI
- [x] Baseline frontend suite: 233 passed on pinned Node 22.23.3; default Node 23 failed in undici before tests.
- [x] Regression coverage for removed Type and hidden maintenance navigation.
- [x] Implement responsive grid and Activity control; long synthetic content: page width exactly 1440/1440 desktop and 390/390 mobile; internal table scroll 740px.
- [x] Frontend suite (233), lint and typecheck pass; production build verified during publication.
- Read-only reviewer found an inaccessible applications panel label when Activity was closed. Added failing accessible-name assertion, fixed with persistent heading ID, reran all 233 tests green.

## Gemini and reconciliation
- [x] Inspect current provider/sync paths and credentials. Gemini model configured November 12; key still absent. Automatic mode still relies on the now-removed local worker for ambiguous mail; cloud Gemini automation is pending the owner's key, not verified working.
- [ ] Configure Gemini model in development and verify cloud automatic processing after owner saves key (owner explicitly deferred).
- [x] Read recruiting mail and pending reviews; reconcile through version-guarded APIs and audited repository transactions.
- [x] Verify outcomes and record aggregate counts only. November 11 snapshot: 371 applications, 277 applied, 12 interviewing, 77 rejected, 2 assessments, 1 offer, 2 withdrawn; AI queue empty, one unresolved Point72 rejection with no role. Latest scheduled sync completed at 09:00:26 UTC (10 messages).
- Confirmed CME and Lutron identities before merging three duplicates; soft-deleted one account-activation placeholder, corrected IBM Austin to assessment (its interview belonged to a different requisition), and reconciled Moog, EY, Lazard, JPMorgan, and Rippling using explicit source evidence. Created the missing second Addepar role through the ordinary authenticated create API; its original ignored message plan remains unchanged.

## Matching fix
- [x] Reproduced three failures: shared thread suppresses a different role/company; new requisition disappears behind an applied row.
- [x] Retry identity matching without thread evidence on explicit conflicting company/role, retaining authoritative same-requisition matching and rejected chronology guards.
- [x] Read-only review caught duplicate creation when the second role already existed. Added failing regression and fixed fallback; added authoritative same-requisition coverage. All 38 focused tests pass; Ruff passes.
- [x] Publish backend fix after renewed AWS login. CloudFormation update succeeded; API and sync-worker package source verified byte-for-byte against matching fix `11f42bb`.

## Publication
- [x] Local checks and scoped read-only code review. npm audit exception recorded below; GitHub CI not run for this unpushed branch.
- [x] Deploy backend development fix; Amplify job 26 succeeded, expected hosted bundle and API health verified HTTP 200 / `ok`.
- [x] Commit evidence and update handoff. Leave main unmerged.

## Verification
- Backend: Ruff, 1,284 tests (one existing asyncio deprecation warning), synthetic gates passed.
- Infrastructure: SAM lint and 14 deployment tests passed.
- Owner reconnected Gmail and renewed AWS authentication. Gemini key explicitly deferred by owner.
- Removed com.applicationtracker.worker LaunchAgent at owner request; verified plist absent and service unloaded. Ollama app/models retained.
- Live email operations use the authenticated Cognito owner, reviewed exact quotes, and existing repository transaction/version/ordering guards. Mechanical cue false negatives are individually reviewed, not loosened globally. Raw inputs stay in a mode-0700 temporary directory and are removed after reconciliation.

- Development frontend published from UI commit 8911316 (Amplify job 25 SUCCEED); hosted HTTP 200 serves bundle index-Ct49XJzh.js. Backend unchanged.
- npm audit still fails on 10 moderate dependency findings (0 high/critical); no forced dependency changes made.
- Follow-up verification: full backend run 1,287 passed with one existing warning (run started before final fallback revision); final focused 38 tests and Ruff pass. Synthetic gates, SAM lint, 14 deployment tests, Linux Lambda container build, hosted HTTP 200, and API health `ok` verified. Raw temporary mail copies removed; only aggregate counts and synthetic screenshots retained outside Git.
- After owner renewed AWS login, matching tests rerun (38 passed); live correction/merge audit records verified for CME, Lutron, IBM Austin, and Merck. Owner cannot identify the Point72 role either; keep that review unresolved without changing either application's status. AI queue still empty after deployment.
- November 12 provider visibility fix: Gemini was hidden because its deployment model ID was blank. Set `GeminiModelId=gemini-3.5-flash-lite`, a stable structured-output model per https://ai.google.dev/gemini-api/docs/models/gemini-3.5-flash-lite . Configuration-only change set preserved every other stack parameter, updated API/sync-worker environments and dependent API reference without resource replacement; stack `UPDATE_COMPLETE`. Verified authenticated live settings list `gemini` and `huggingface`, no provider/key stored, AI disabled, health `ok`. Updated original checkout's ignored deployment settings to preserve the model. No provider request or mailbox processing performed. Cost if model unavailable for the owner's key: adjust model after synthetic provider check.

## Reference projects
- Cory's App.jsx implements dashboard/Kanban/table views and persists applications in browser localStorage: https://github.com/cc81972/TrackMyApps/blob/master/src/App.jsx . Useful inspiration: clearer primary navigation and status presentation. Our hosted, owner-scoped persistence and audited changes support a different durability model; this is a code comparison, not an accuracy benchmark.
- Michael's README documents rule-plus-agent classification, evidence sentences, and an audit of confident decisions: https://github.com/michaelxu-dev/inbox-job-tracker . Useful inspiration: audit confident classifications as well as uncertain ones. Our automatic classification still needs real-mail quality measurement; test count does not establish better accuracy.
- The reference Vercel page was inaccessible through the web reader during the November 11 refresh; no claim of a complete live interaction review.

## November 12 decluttering request
- Scope: remove Applied/Last update grid columns, Analyze with Ollama, and the Settings Danger zone; offer Gemini, OpenAI (GPT), and Anthropic (Claude) only. Preserve stored dates/history and existing deletion-in-progress recovery; no account or mail data deletion.
- Keep row actions in a compact, accessibly named actions column. Redistribute the four data columns and verify no document overflow on desktop/phone.
- API provider allowlist excludes Hugging Face even if an old model environment variable remains. Disable its deployment model too. Keep historical adapters/schema compatible rather than deleting unrelated backend code.
- Model settings: retain Gemini `gemini-3.5-flash-lite`, add OpenAI `gpt-6.1-sol` and Anthropic `claude-sonnet-5-5`. These balance extraction quality and cost within the requested providers. IDs verified against https://developers.openai.com/api/docs/models and https://platform.claude.com/docs/en/models/overview . Keys/provider calls remain unverified until supplied; no automatic mailbox processing is added by this UI cleanup.
- [x] Updated regression assertions failed before implementation (three UI failures and provider allowlist failure).
- [x] Implemented removals and clear provider labels. All 233 frontend tests, 22 settings API tests, Ruff, frontend lint/typecheck/build pass.
- [x] Synthetic browser: document equals viewport at 1440px and 390px; only Company/Role/Cycle/Status/Actions headers, no Ollama or Danger zone. Desktop screenshot inspected.
- [x] Full backend verification: 1,289 passed, one existing asyncio warning. Synthetic evaluation gates, SAM lint, and 14 deployment tests pass. npm audit retains the same 10 moderate findings (zero high/critical).
- [x] Scoped read-only review of commit `67122af`: no actionable regressions.
- [x] Development publication: CloudFormation update succeeded, Amplify job 27 succeeded. Verified API package provider allowlist source, blank HF/model parameters, live settings exactly OpenAI/Anthropic/Gemini, API health `ok`, and hosted assets byte-for-byte against the verified build (`index-Dbcxkj2i.js`, `index-DsCYC1Tf.css`). No account/mail data mutations or real provider requests in this cleanup.
