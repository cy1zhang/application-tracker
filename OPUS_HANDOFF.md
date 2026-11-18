# Handoff: review and fix pass, finished on asus

Updated 2026-11-17 by Claude (Opus), running unattended in WSL on asus. The three tasks the previous version of this file assigned are done. Nothing was pushed, merged or deployed, and nothing outside this repository was changed. The owner decides what happens next.

## What the owner asked for (unchanged)

- Scope: bugs, UX problems, cleanup. Polish the current UI, no redesign. No new features except the cloud queue drain.
- **Do not deploy, do not touch AWS, do not merge to `main`, do not push to GitHub.** Commit on `claude/fable-review` only.
- Connect the automatic-tracking AI queue to the hosted BYOK provider (free Gemini tier, about 50 calls a day, matching `AI_DAILY_LIMIT = 50`).

## Done on asus (commits `9d7fae1`..`5c72e63` and the docs commit that follows)

1. **Cloud drain of the AI queue.** `backend/app/services/ai_queue_drain.py` drains `pending_ai` and backfilled messages, oldest first, with at most five provider calls per `ai_drain` job on the sync queue. Each call first reserves budget with the new `reserve_queue_request` (AI-ready, settings-version and daily-limit conditions; guarded by Gmail generation, token and no `deletion_state` instead of a sync run). `AiQueueService.prepare`/`submit` do the fetch, validation, plan save and, in mode `on`, execution.
   - Triggers: completed sync run, `PUT /settings/ai` (enabled), `PUT /settings/auto-apply` (`plan`), and the 15-minute recovery pass (`recover_ai_queues`).
   - Stops on budget, invalid key (marked), rate limit, provider outage, settings change, Gmail problems, auto-apply off. Skips one message on invalid output (three strikes, then review), not found, unavailable or stale.
   - A per-owner drain lease prevents two drains paying for the same message.
   - `GET /ai-queue/status` plus one status line under the sheet toolbar.
   - Docs updated: `README.md`, `AGENTS.md`, `HANDOFF.md`, `docs/TECHNICAL_DESIGN.md`, `docs/DEVELOPMENT.md`.
2. **Whole-branch Codex review** (`--base codex/tracker-refresh`): three P2 findings, all fixed with regression tests that fail on the old code. A focused review of the fix commit found nothing further. Verdicts are in `docs/superpowers/reviews-2026-11-16/codex-branch-review-2026-11-17.md`.
3. **Checks at the final commit:** backend ruff clean, 1,386 passed (one existing asyncio warning), evaluation gate exit 0. Frontend 236 passed; lint, typecheck and build clean. `scripts/test_deploy.py`: 14 passed (no hang this time).

Every decision, with its cost if wrong, is recorded in `docs/superpowers/plans/2026-11-16-fable-review.md` under "Cloud drain of the AI queue" and "Whole-branch Codex review".

## Still unverified

- No live provider call has been made. The drain is verified offline only, with moto and fake providers.
- The drain has never run in AWS. The development deployment still has the old behavior, where queued mail waits for the removed local worker.
- `sam validate --lint` was not run (no SAM CLI in WSL). `infra/template.yaml` did not change in this pass.
- There was no browser check of the new status line or the Tab fix (no Docker in WSL, so no local DynamoDB). Both are covered by vitest only.

## For the owner

- Review `claude/fable-review` against `codex/tracker-refresh` (or `main`), then decide on pushing, merging and deploying.
- After deploying: make sure `GEMINI_MODEL_ID` is set in `.env.deploy` and the Gemini key is saved in Settings. Then confirm one live drain: the "waiting for AI analysis" count falls and entries appear under AI changes. Record the result in `HANDOFF.md` and `docs/VERIFICATION.md`.
- The `fable/*` branches are fully merged and can be deleted if you agree.
- Decide whether `docs/superpowers/reviews-2026-11-16/` stays in Git before merging to `main`.

## Reported to the owner, not changed without asking

Listed at the bottom of the plan file: scale of queue, plan and history reads; sync recovery bypassing the DLQ; discarded identity links on "no change"; half-retired Hugging Face; `backend/local_tools`; `npm audit` moderate findings; the unreachable account-deletion start control. Also: the grid's Status select saves only on blur or Enter, and `prepare`/`submit` each fetch the message from Gmail once (two fetches per drained message).
