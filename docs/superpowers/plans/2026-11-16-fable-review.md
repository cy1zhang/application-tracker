# Full project review and fix pass

**Goal:** Review code, UI and flow of the whole project; fix bugs, UX problems and dead code. No redesign, no deploy, no merge to `main`.
**Driver:** Claude (Fable) orchestrating; Codex reviews read-only and implements in worktrees; Claude reviews every diff and commits.
**Branch:** `claude/fable-review`, based on `codex/tracker-refresh` at `53b7af4` (7 commits ahead of `main`, deployed in development).

## Owner decisions (2026-11-16)

- Codex may write code in parallel worktrees; the read-only-reviewer and one-editor rules were removed from `AGENTS.md`.
- Scope: bugs, UX and cleanup. UI: polish the current design. Verification: local only, no AWS deploy.
- The automatic-tracking AI queue must be processed by the owner's hosted provider (ideally the free Gemini tier, about 50 calls a day). The owner believed this already worked.

## Decisions made by the driver

- Base on `codex/tracker-refresh`, not `main`. Reason: `main` is a strict ancestor and the refresh is what is deployed. Cost if wrong: none; merging to `main` still needs the owner.
- Worktrees under `.worktrees/` (ignored through `.git/info/exclude`), branches `fable/frontend`, `fable/backend`, `fable/pipeline`, `fable/infra-docs`. Codex cannot commit from its sandbox; Claude commits after review.
- Local review ran the backend with `.env.example` because the owner's `.env` predates `USERS_TABLE`, `SYNC_RUNS_TABLE` and `OAUTH_STATES_TABLE`. The owner's `.env` was not modified.
- Doc-wording tests and file-absence tests that Codex added were removed as brittle. Cost: none.

## Baseline (before changes)

- Backend: ruff clean, 1,289 passed, evaluation gate exit 0. The checked-in venv had stale shebangs from a moved checkout; rebuilt with `uv venv --clear`.
- Frontend on Node 22.23.3: 233 passed, lint, typecheck, build clean. Node 23 (machine default) crashes in `undici` before tests.

## Findings and status

Sources: five Codex read-only reviews (backend core, pipeline, security/infra, frontend, quality), Claude's own code reading, and Claude's walk-through of the local app at 1440px and 375px.

Status is filled in as each item lands; see the end-of-pass summary at the bottom.

### Pipeline and AI
1. Automatic mode parks every non-applied message in `pending_ai`, read only by the removed local worker (`email_processing.py:71`). Fix: hosted-provider queue drain within the daily limit.
2. Name fallback advances an application whose known requisition conflicts with the email's (`application_matching.py`).
3. Same requisition with a conflicting cycle creates a duplicate (`auto_apply.py` `_cycle_conflicts`). Ruling: send to review. Cost if wrong: one extra review item.
4. Short AI evidence quotes bypass negation and conditional guards (`ai_extraction.py`).
5. Hosted reconciliation ignores the extracted email kind (`ai_reconcile.py`).
6. `Winter 2026-27` validates as year 2026 in AI validation.
7. MIME charset ignored when decoding bodies (`gmail_message.py`).
8. Every provider 403 marks the key invalid (`ai_providers`).
9. One sync page reuses stale candidate versions after its own update (`sync_worker.py`).
10. (Claude) `build_prompt` crashes with `AttributeError` when any application has a null company (`ai_extraction.py:119`); the grid lets users clear Company.
11. (Claude) Requisition regex captures ordinary words: `requirements` -> `uirements`, `Requisition for` -> `for`, producing false `conflicting_requisitions` reviews (`email_rules.py:65`).
12. (Claude) `Thank you for applying.` yields a role named `applying`, producing false `conflicting_roles` reviews (`email_rules.py:70`).

### Backend core
13. Plan workers can write during account deletion (`dynamodb_email.py` plan guard).
14. Undo after a merge overwrites the retained application (`ai_undo.py`).
15. Resolved backfilled reviews stay in the AI queue (`is_queued`, `save_plan`).
16. Account deletion scan ignores its deadline on empty pages (`account_deletion.py`).

### Frontend state
17. Review "Edit and apply" diffs against a reloaded record. 18. Typing during an inline save is dropped. 19. Two quick edits on one row conflict with each other. 20. No 200-character limit in grid editors. 21. Sync completion leaves the grid stale. 22. Plan banner never refreshes while waiting. 23. AI changes feed has no refresh or retry. 24. Reviews show "0 pending" while loading. 25. Saved key shown as "working".

### Accessibility and polish
26. Cell buttons named only "Edit Company". 27. Drawer traps focus without dialog semantics. 28. AI popover ignores Escape. 29. Inline editors about 90px wide. 30. Cycle editor overflows on phones. 31. Status column off-screen at 375px. 32. New-application form has seven equal columns. 33. "New row" vs "New application", "Needs a look" vs "Needs review". 34. Header count and back link shown on every tab. 35. Pending review count hidden behind Activity. 36. Settings panel has no heading or explanation. 37. No way to turn automatic tracking off. 38. "Gmail is not connected" shown when status failed to load. 39. Application date shown as raw ISO.

### Infra, CI, docs, cleanup
40. No Lambda Errors alarm on the API function. 41. `npm audit` failure skips frontend CI checks. 42. Node pin not enforced locally. 43. Docs drift (README, AGENTS status, DEVELOPMENT, VERIFICATION, TECHNICAL_DESIGN). 44. Dead frontend code (old list, browser Ollama panel, unused CSS).

## Reported, not changed (needs the owner or a design pass)

- Queue, plan and AI-change routes read the owner's whole Gmail-event partition on every call; `load_candidates` loads full history per application; backfill is a synchronous loop. Fine at about 1,500 messages, needs indexes before real growth.
- Sync recovery can republish a permanently failing page forever, bypassing the DLQ (`sync_dispatch.py:110`). Needs persisted attempt counts.
- A "no change" AI decision discards newly learned thread and requisition links (`auto_apply.py:214`).
- Hugging Face is half retired (blocked in the API, still configurable in the worker). The Nov 12 decision kept the adapter; finishing the retirement touches the SAM parameter.
- `backend/local_tools` (CLI worker, LaunchAgent code) is still reachable by hand and shares auth with the answer-key tools; left in place.
- `npm audit`: moderate findings are dev-only (`minimatch` through ESLint); no in-range fix.
- The account-deletion start control is no longer reachable in the UI (only the resume screen); backend API remains.
- Deterministic rules are deliberately narrow; recall depends on the AI path.

## Cloud drain of the AI queue (asus pass, 2026-11-17)

Driver: Claude (Opus) running unattended on asus. Implemented directly, not handed to Codex, so the budget, deletion and isolation paths are written and reviewed in one place.

- [x] `reserve_queue_request`: the run-bound reservation body is shared through a private helper; the drain variant keeps the AI-ready, settings-version and daily-limit conditions and replaces the sync-run guard with "Gmail token present and no `deletion_state`". The run-bound variant keeps its exact conditions (existing tests unchanged).
- [x] `ai_queue_drain.drain_ai_queue_page`: oldest first, up to 5 provider calls per page, each preceded by `reserve_queue_request`; `AiQueueService.prepare`/`submit` do the Gmail fetch, validation, plan save and (mode `on`) execution. Stops on budget, invalid key (marked), rate limit, provider outage, settings change, Gmail problems, auto-apply off, or a failed apply-plan enqueue. Skips a message on invalid output, not-found, unavailable or stale.
  - Decision: a provider `invalid_output` (non-JSON, oversized) counts through `record_invalid_output` like a schema failure, so one bad message reaches review after three tries instead of retrying daily. Cost if wrong: such a message reaches review sooner.
  - Decision: provider outages are not retried within the page (the sync-time escalator retries once). The 15-minute recovery pass and the next sync retry. Cost if wrong: a short delay.
  - Decision: a per-owner drain lease (`ai_drain_lease`/`ai_drain_until` on the Users item, 600 s, the worker timeout) prevents a recovery-triggered drain and a re-enqueued one from paying twice for the same message out of a 50-a-day budget. Released before re-enqueueing. Cost if wrong: a crashed drain delays the next one by at most 10 minutes.
  - Decision: an up-front budget check skips the Gmail fetch when the day's limit is already spent.
  - Decision: re-enqueue only after a full page that made at least one request and has unexamined items; the daily limit bounds the chain.
  - Known cost: `prepare` and `submit` each fetch the message from Gmail (existing service behavior); not changed.
- [x] `sync_handler`: `{"mode": "ai_drain"}` jobs run one drain page; a sync page that completes its run enqueues one drain when auto-apply is not `off`.
- [x] Recovery pass (`recover_ai_queues`, every 15 minutes with the existing `recover` schedule): enqueues `ai_drain` for owners in `on`/`plan` with an enabled, valid key, a Gmail token, no deletion and budget left today, who hold at least one queued message. Bounded like `recover_stranded_plans`. No template change needed: the dispatcher, worker and API already have the table, KMS and SQS permissions and `SYNC_QUEUE_URL`.
- [x] Settings triggers: `PUT /settings/ai` with `enabled: true` and `PUT /settings/auto-apply` with `plan` enqueue one drain, best effort. The publisher is built only when `SYNC_QUEUE_URL` is set, so settings routes never depend on SQS locally (a 422 had become a 500 in tests without a region).
- [x] `GET /ai-queue/status`: `waiting` (0 when auto-apply is `off`), `requests_today`, `daily_limit`, `provider_ready` (an enabled, valid key whose provider has a configured model). Listed in the deletion-guard route table.
- [x] UI: one `role="status"` line under the sheet toolbar while automatic tracking is `on`/`plan` and mail is waiting: the count plus "add a working AI provider key in Settings", "today's limit … resumes tomorrow (UTC)", or today's usage. Hidden when the queue is empty or status fails to load. Reloads on mode change and after a sync (the existing AI revision). Covered by vitest only: no Docker in WSL, so no browser check was possible on asus.
  - Decision: it does not refresh right after a key is saved in Settings (no callback from `AiSettings`); the next sync or reload updates it. Cost if wrong: a stale "add a key" line until reload.

## Whole-branch Codex review (asus, 2026-11-17)

`codex exec review -c sandbox_mode='"read-only"' --base codex/tracker-refresh` returned three P2 findings, all accepted:

- [x] R1. Hosted result saved after the AI settings changed during the provider call (`ai_queue_drain.py` submit). Fixed: `submit` takes an optional `ai_settings_version` (the local CLI path passes nothing and is unchanged); `save_plan` then adds `ai_settings_version`, `ai_enabled` and `ai_key_status` to its Users condition check and raises `AiSettingsChanged`, which stops the drain and leaves the message queued without counting an attempt.
  - Ruling: in mode `on`, execution right after a guarded plan save is not re-checked against AI settings, the same as a saved plan that the apply worker executes later. Cost if wrong: a change made in the milliseconds between plan save and execute still applies.
- [x] R2. Queue reservation not bound to the Gmail generation the prompt was built under (`reserve_queue_request`). Fixed: the reservation takes `generation` from `prepare` and conditions on it; a reconnect between fetch and reservation stops the drain before the provider call and spends nothing.
- [x] R3. Tab from Role / Shift+Tab from Status focused the Cycle cell hidden at 560px and below (`EditableCell.focusAdjacent`). Fixed: navigation skips cells whose computed `display` is `none`; regression test fails on the old code. Not browser-checked (no Docker in WSL).
- [x] Fix review: `codex exec review --commit 5c72e63` found no actionable regressions. Verdicts saved in `docs/superpowers/reviews-2026-11-16/codex-branch-review-2026-11-17.md`.

## Status at end of the asus pass (2026-11-17)

All findings above are fixed or carry a ruling; the cloud drain is implemented. Final checks on asus (WSL, Python 3.12.13, Node 22.23.3):

- Backend: ruff clean; 1,386 passed (one existing asyncio warning); `evaluation.run --check` exit 0.
- Frontend: 236 passed; lint, typecheck and build clean.
- `python3 scripts/test_deploy.py -q`: 14 passed (it did not hang this time, despite the earlier note).
- Not run: `sam validate --lint` (SAM CLI is not installed in WSL; `infra/template.yaml` is unchanged in this pass); browser checks (no Docker, so no local DynamoDB).

Still unverified: no live provider call has been made, the drain has not run in AWS, and nothing was deployed, pushed or merged. The owner decides on pushing, merging to `main` and deploying.

## Development deployment (2026-11-20)

- [x] Owner approved deploying to development. Deployed `a19c9de`; stack `UPDATE_COMPLETE`, all four Lambda packages contain the drain, API health `ok`, unauthenticated status route 401, hosted assets match the build. Alarm email off because `ALARM_NOTIFICATIONS` is unset in `.env.deploy` (the script always passes it).
- [ ] Live drain with the owner's Gemini key (waits on the owner saving the key).

