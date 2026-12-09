# Handoff: tracker refresh

## December 9, 2026 — UI redesign complete on `claude/redesign` (not merged, not deployed)

- An unattended orchestrator run built phases P0–P8 of `docs/superpowers/plans/2026-12-06-ui-redesign.md`. It is on `claude/redesign` (37672b2..827d14a), in draft PR #2 against `claude/fable-review`. Full morning summary, decisions and verification log are in that plan.
- **What changed:**
  - Spreadsheet grid with totals, Needs-you triage, Ignored mail with sender-ignore rules.
  - A history inspector panel and rules/AI change tints.
  - Journey (Sankey) with exports.
  - Manual-only statuses `offer_accepted` / `offer_declined`, plus a nullable `interview_round`. Rules and AI raise the round only from explicit invitations; ambiguous mail goes to review.
  - Local stack without Docker (`scripts/dev-local.sh up --seed`).
- **Checks on 827d14a:** backend 2,224 passed, ruff clean, evaluation gate exit 0; frontend 772 passed, lint, typecheck and build clean; `npm audit` 0; deploy tests OK. Codex reviewed each phase plus the whole branch, Codex dynamic and formal tests cover P3, P4, P6 and P7, and Claude app-use passes ran on the local stack.
- **Not verified:** live Gmail and live providers; real-inbox quality of the stricter round rules (expect lower round recall); AWS deployment; `sam validate` (no SAM CLI in WSL); screen readers; Firefox/Safari.
- The development deployment still runs `claude/fable-review` (a19c9de). Merging PR #2 and deploying both need the owner.
- `claude/redesign-wip` (aab3e37) is superseded by 32bce31 and can be deleted.

## November 20, 2026 — `claude/fable-review` deployed to development

- Deployed `a19c9de` with `./scripts/deploy.sh` on the owner's request. CloudFormation `app-tracker-dev` `UPDATE_COMPLETE` at 15:48 UTC; all four Lambda packages (API, sync worker, dispatcher, account deletion) verified to contain `ai_queue_drain.py`. API health `ok`; `/ai-queue/status` without a token returns 401. Hosted app serves the verified build (`index-C9aPzKaH.js`, `index-C8Vr4Xtr.css`). SAM lint and 14 deploy tests passed on the Mac before deploying.
- Model IDs unchanged: Gemini `gemini-3.5-flash-lite`, OpenAI and Anthropic set, Hugging Face blank. Alarm email is off (`ALARM_NOTIFICATIONS` unset in `.env.deploy`).
- Not yet verified live: no Gemini key is saved, so no drain has run and no provider call has been made. Next: the owner saves the Gemini key in Settings with AI enabled; a drain starts immediately and the recovery pass retries every 15 minutes. Confirm the "waiting for AI analysis" count falls and entries appear under AI changes.
- `main` is unchanged and nothing is pushed to GitHub.

## November 17, 2026 — review branch `claude/fable-review`

- The automatic-tracking AI queue is now drained in the cloud by the owner's configured hosted provider within the daily limit of 50 requests (`backend/app/services/ai_queue_drain.py`). This supersedes the November 12 note that ambiguous mail waits for the removed local worker, **for this branch only**: the development deployment still has the old behavior until the owner deploys. Verified offline only, with fake providers; no live provider call has been made.
- Drain triggers: a completed sync run, `PUT /settings/ai` with AI enabled, `PUT /settings/auto-apply` with `plan`, and the 15-minute recovery pass. Each job makes at most five provider calls and re-enqueues itself only after a full page that made progress. A per-owner lease prevents paying twice for one message. Results are discarded if the AI settings or the Gmail connection changed during the call. `GET /ai-queue/status` drives one line under the sheet toolbar ("N emails are waiting for AI analysis: …"). No template change was needed.
- Also on this branch: the four merged `fable/*` fix branches (see `docs/superpowers/plans/2026-11-16-fable-review.md`) and three fixes from a whole-branch Codex review (two drain races, Tab navigation over the Cycle column hidden on phones).
- Checks on asus at the final commit: backend 1,386 passed, ruff clean, evaluation gate exit 0; frontend 236 passed, lint/typecheck/build clean; 14 deploy tests passed. SAM lint and browser checks were not possible in WSL.
- Before deploying: set `GEMINI_MODEL_ID` in `.env.deploy` (already recorded as `gemini-3.5-flash-lite`), save the Gemini key in Settings, then confirm one live drain (the status line count falls and AI changes appear). Until then, do not describe tracking as fully automatic.

## November 11, 2026 — current state

- Working branch: `codex/tracker-refresh` in the managed tracker-refresh worktree. Main remains unmerged. UI commit `8911316`; matching fix `11f42bb`.
- Development app: https://main.d2pqicgf5e8l1p.amplifyapp.com/ . Matching fix `11f42bb` and UI/provider cleanup `67122af` are live. Latest CloudFormation update completed and Amplify job 27 succeeded. Hosted UI assets match the verified build byte-for-byte (`index-Dbcxkj2i.js`, `index-DsCYC1Tf.css`), provider allowlist source verified in the deployed API package, health `ok`.
- UI: removed the Type column/filter, contained the table inside the viewport, added status pills, and hid maintenance tabs behind Activity. Synthetic viewport checks passed at 1440px and 390px; 233 frontend tests, lint, typecheck, and production build passed.
- November 11 paginated live snapshot: **371 active applications**, with 277 applied, 12 interviewing, 77 rejected, 2 assessments, 1 offer, and 2 withdrawn. AI queue was empty; **one review remained**, a Point72 rejection with no role identified. Owner also does not know which role it concerns; leave both application statuses unchanged until new evidence identifies it.
- Gmail is reconnected. Last scheduled sync completed November 11 at 09:00:26 UTC and processed 10 messages. Cleared the authorized backlog and individually reviewed uncertain recruiting mail, preserving missing dates/identity as unknown. Merged three proven CME/Lutron duplicates, removed an account-activation placeholder via soft deletion, and corrected statuses using the source emails. These are live data corrections, not a measured quality score.
- At the owner's request, uninstalled `com.applicationtracker.worker` and verified its LaunchAgent plist absent and service unloaded. Ollama app/models remain. **No local tracker worker is running.**
- November 12 cleanup: settings offer only Gemini, OpenAI (GPT), and Anthropic (Claude). Hugging Face is excluded by the API allowlist and its model config is blank. Model IDs are `gemini-3.5-flash-lite`, `gpt-6.1-sol`, and `claude-sonnet-5-5`; saved in the original checkout's ignored `.env.deploy`. Provider calls remain unverified with owner keys. Automatic mode remains `on`, but ambiguous mail queues for the removed local worker; unattended cloud Gemini classification is therefore still pending. Do not describe this as fully automatic.
- Removed Applied and Last update grid columns, Analyze with Ollama, and the Settings Danger zone. Dates/history and deletion-in-progress recovery remain stored/functional. Four data columns plus compact row actions; no document overflow at 1440px or 390px. Full final checks: 233 frontend tests, 1,289 backend tests (one existing warning), lint/typecheck/build, synthetic gates, SAM lint, 14 deploy tests. Scoped read-only review found no regressions. No live mail or account data changed in this UI cleanup.
- Backend fix prevents shared Gmail threads from suppressing different roles/companies and prevents distinct requisitions disappearing behind applied rows. Review found and fixed fallback duplication; all 38 focused tests pass on the final code, including authoritative same-requisition protection. Full backend run passed 1,287 tests during the fix (before the last fallback revision; final focused tests were rerun). Ruff, synthetic evaluation, SAM lint, 14 deploy tests, and the Linux Lambda container build passed. One existing asyncio deprecation warning remains.
- `npm audit` reports 10 moderate findings (zero high/critical), retained as a separate dependency issue.
- Freshly verified current CME/Lutron merge events, IBM Austin assessment correction, and Workday-to-Merck employer correction through authenticated audit APIs. Matching tests rerun: 38 passed. No new live-mail processing was needed for deployment verification.
- Active details and remaining checkboxes: `docs/superpowers/plans/2026-11-10-tracker-refresh.md`. Next: configure and verify cloud Gemini after the owner supplies their key. Ask before merging main.

The following handoff is historical and does not override this snapshot.

# Historical handoff: automatic tracking

**Updated:** 2026-10-26

**Branch:** `claude/auto-apply-sheet`, stacked on `codex/local-ollama-review` and the earlier milestone branches. Unmerged and not pushed.

**Dev app:** <https://main.d2pqicgf5e8l1p.amplifyapp.com/>

## October 26 update

- Gmail connected and content fetch worked; the import completed at 09:28 UTC with 1,144 messages. Mode was `on`. The October 25 counts and reconnect warning below are historical.
- A guarded development recheck of the 13 `ambiguous_match` and 9 `status_regression` reviews created 7 separate applications and cleared 12 reviews without changing a rejected status. Two more interview-link logistics were resolved with no application change. That reduced the queue to 89. One IBM interview email remains ambiguous because it names no role among several applications.
- The new **Unparsed mail** tab separates parse failures from other reviews. A guarded header-only filter moved 37 clearly unrelated messages out of the pending queue while preserving 8 plausible application messages, including five Tradeweb recruiting emails sent through Oracle Cloud. The latest development read is **297 active applications and 52 pending reviews**: 43 subject-only, 8 unparsed, 1 IBM ambiguous. No application row changed in this cleanup. Commit `30ba94b` is deployed; the hosted bundle and API health returned HTTP 200. The subject-only reviews are a separate follow-up.
- Commits `5f5e481` and `a207746` are deployed to development. The backend handles the same decisions for future messages, recognizes a recruiting-team company suffix, and supports conditional rechecks of unchanged AI reviews. The hosted app and API health endpoint both returned HTTP 200 after deployment. See the October 26 follow-up in `docs/superpowers/plans/2026-10-24-auto-apply-2-pipeline.md`.
- AWS login and Docker Desktop are available again. The pinned Node 22.23.3 frontend checks passed in a Docker container; the Mac's default Node 23 cannot run the updated `undici` test dependency.
- Separate data-quality lead: one IBM row may have been advanced to Interviewing by an email about another IBM role. Its status and requisition linkage need an audited correction. No IBM application row was changed in this follow-up.

## October 25 snapshot (historical)

- **Fill complete at 21:09 UTC.** The tracker holds **291 applications**: 229 applied, 54 rejected, 7 interviewing and 1 withdrawn. They span 227 distinct companies; every row has a status, 161 have a cycle, and 41 have no role.
- **No exact duplicate rows**, comparing normalized company, role and cycle.
- **Needs a look: 110.** 65 are AI cases the system routed for review (ambiguous match, status regression, invalid output after 3 tries). 45 are unparseable messages carried over from the old import.
- **3 queue items** fail on every attempt and stay queued.
- **Mode is `on`.** The worker LaunchAgent `com.applicationtracker.worker` was installed with the owner's OK on 2026-10-25. It runs at login and every 30 minutes, and logs counts to `~/Library/Logs/application-tracker/worker.log`. Remove it with `cd backend && uv run --group local python -m local_tools.launchagent uninstall`.
- **Gmail needs reconnecting.** Since about 21:30 UTC every message read returns 503 `gmail_connection_unavailable`, while `/gmail/connection` still reports connected. This is most likely the 7-day refresh-token expiry for Google OAuth apps in Testing mode. Reconnect in Settings → Gmail. Until then, worker runs stop immediately with no effect.
- **Final answer-key score:** started 21:20 UTC; results go in the plan files.

## What the owner approved

- Apply automatically, with no Accept step. The dry-run review was waived for tonight, as long as quality was good enough.
- Agents decide within the spec and record each decision (`AGENTS.md`, commit 3f9b7ed).

## Quality evidence before switching on

- **Answer key:** 180 of the owner's emails, labeled by Codex. Only the labels and an id index stay on disk, in `.local/answer-key/`; the raw copies were deleted. 127 of the 180 are application mail, covering 105 distinct jobs.
- **First score:** 0 fake rows, 0 duplicates and 1 wrong status, but recall was only about 9%. The status validator was throwing away most of the model's correct statuses: it accepted only narrow phrasings, rejected quotes over 70 characters, and treated "would" as hedging.
- **Fixes:** `010c22b`, `b346d1f` and `11678eb` widened the phrasings, raised the quote limit to 200 characters, kept the hedge guards, and allowed "would like to invite". Each fix was checked against cached model quotes (counts only) and reviewed by Codex.
- **Live checkpoint:** on the first 128 analyzed emails, there were 13 creates and 4 overlaps with the answer key, all 4 with the correct company and status. 96 non-application emails were correctly ignored. Then mode was set to `on`.

## Built tonight (all reviewed: Claude implements and Codex reviews, or Codex implements and Claude reviews)

- **Plan 2, automatic pipeline:** filters, kind, matching (requisition id with company check, role-type compatibility), create/update decisions, AI queue, plan report and apply, undo, and the scorer.
- **Plan 3, Mac worker:** the worker loop, the CLI with lock and exit codes, the LaunchAgent code (**not installed**), and the browser panel on the AI queue.
- **Plan 4, spreadsheet view (layout B):** the grid with sorting and click-to-edit, AI markers with Undo, the Needs a look and AI changes tabs, the row menu (history, merge, delete), the plan banner, and Settings behind a button. The deployed version is `11678eb`; the final fixes are not yet deployed.
- **Tests at head:** about 1,213 backend and 221 frontend, with ruff, ESLint, TypeScript, the build, SAM lint, the deploy tests and the evaluation gate all green.

## Done this afternoon

1. Deployed `e68e4d0` (all reviewed fixes) and `2c627cf` (API Lambda timeout 29 s and 1024 MB; the queue and plan routes had hit the 15 s limit). The deploy included:
   - `88a6005`: narrows the prompt-injection guard so AI company names stop dropping statuses, and accepts "under review" wording.
   - `c973048` and `b3b821e`: Apply is bound to the counts the owner reviewed; save errors survive tab switches; Tab works in Cycle; stale markers are fixed; "Applying…" refreshes.
   - `3e4f020`: safe LaunchAgent uninstall and reinstall.
2. Re-queued 222 `no_status_no_match` emails with the fixed validator. They added roughly 30 rows; most really have no stated status.

## Not done or needs the owner

1. Reconnect Gmail (see above). Then re-run the answer-key score with normalized company and role comparison. The scorer's exact-string comparison made the raw score read precision 0.284 and recall 0.220, but the errors themselves were 0 fake rows, 0 duplicates, 1 merged row and 4 wrong statuses across 81 automatic changes.
2. Plans 2, 3 and 4 are complete. Each task was reviewed, and each plan had a final whole-branch review with a fix wave that was re-reviewed. The parked items are in the ledgers.
3. Known follow-ups:
   - The AI-queue and plan routes scan every processed email on each call. That is fine at about 1,400 items after the timeout bump, but the scans should become indexed queries.
   - `POST /ai-queue/backfill` can still time out on large backlogs. Repeating the call finishes the job.
   - The answer-key score has not been re-run with the final validator.
   - 15 "application, no status, no match" emails in the first 128 deserve a look.
4. Merging: nothing is merged. Ask before merging.

Rulings and deferred items live in the SDD ledgers under `.superpowers/sdd/` (git-ignored) and in the plan files.
