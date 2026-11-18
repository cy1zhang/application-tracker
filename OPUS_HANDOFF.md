# Handoff: finish the review and fix pass (unattended agent on asus)

Updated 2026-11-17 by Claude (Opus) on the owner's Mac. The next driver is a Claude Code agent running headless in WSL on the asus machine, in `~/projects/application-tracker`, while the owner's Mac is off. Read this file, then `docs/superpowers/plans/2026-11-16-fable-review.md` (numbered findings and rulings), then `AGENTS.md`.

## What the owner asked for

A full review and fix pass on code, UI and flow. Decisions already made by the owner:

- Scope: bugs, UX problems, cleanup. Polish the current UI, no redesign. No new features except the cloud queue drain below.
- **Do not deploy, do not touch AWS, do not merge to `main`, do not push to GitHub.** Commit on `claude/fable-review` only. The owner reviews and merges.
- **Connect the automatic-tracking AI queue to the hosted BYOK provider.** The owner wants the free Gemini tier, about 50 calls a day, which matches `AI_DAILY_LIMIT = 50`. The owner believed this already worked; it does not (see below).

## Current state (all on `claude/fable-review`, head `e67604d` or later)

Done, reviewed and merged (merge commits `7458bc8`, `b5dc7f6`, `604415d`, `e67604d`):

- `fable/infra-docs`: adds a Lambda error alarm for the API, runs `npm audit` in its own CI job, enforces the Node pin with `frontend/.npmrc`, and refreshes the docs.
- `fable/backend`: fences plan writes during account deletion, blocks undo across merges, removes resolved backfilled reviews from the AI queue, and bounds the deletion scans by their deadline.
- `fable/pipeline`: fixes requisition and cycle conflicts in matching, checks AI status evidence against its sentence prefix, keeps years unless they are part of a range, requires the `application_update` kind before reconciling, decodes MIME charsets, treats only real credential errors as an invalid key, and refreshes sync-page candidates. It also fixes the `build_prompt` crash on applications without a company, requisition IDs captured from words like "requirements", and stock phrases ("for applying") being read as roles.
- `fable/frontend`: removes dead code; fixes review edit snapshots, inline save state, the 200-character limit and per-row save ordering; rebases the draft after a 409; refreshes data after sync; makes the plan banner poll and retry; refreshes and retries AI changes; shows a loading state for reviews. It also fixes key-status wording, accessible names, the drawer as a modal dialog, Escape on AI popovers, the phone layout (Status visible, Cycle hidden, words not split), naming, the Activity count, the Settings heading and explanation, a "Turn off automatic tracking" control, the Gmail status error and date formatting. The browser was checked on the Mac at 1440px and 375px.

Verified on asus at `e67604d`: ruff clean; backend 1,344 passed (one existing asyncio warning); `evaluation.run --check` exit 0; frontend 229 passed; lint, typecheck and build clean. `python3 scripts/test_deploy.py -q` passed on the Mac (14 tests) but **hangs in WSL**; do not block on it. SAM CLI is not installed in WSL.

The `fable/*` branches are fully merged and can be deleted after the owner agrees.

## Your tasks, in order

### 1. Cloud drain of the AI queue (the main remaining item)

With automatic tracking `on` or `plan`, `backend/app/services/email_processing.py:71` records every message the rules cannot apply as `pending_ai`. Only the removed local Ollama worker read that queue, so those emails reach neither Applications nor Needs a look. The full design is in `docs/superpowers/reviews-2026-11-16/drain.txt`. In short:

- New `backend/app/services/ai_queue_drain.py`. Per queued message (oldest first, small page), it reserves one request against the daily budget, calls `AiQueueService.prepare` to get the prompt, calls the hosted provider, then calls `AiQueueService.submit`. Submit already validates evidence, saves the plan, executes it when the mode is `on`, and sends a message to review after three invalid outputs.
- The existing `reserve_request` is bound to a sync run. Add the smallest variant that keeps the AI-ready, settings-version, deletion-state and daily-limit conditions without the sync-run guard. Do not weaken the existing one.
- Stop the drain on: budget exhausted, invalid key (also mark it), rate limit or provider unavailable, settings changed, Gmail connection problems, or auto-apply off. Skip to the next message on: invalid output, or the message being unavailable, stale or not found.
- New SQS job mode `ai_drain`, handled next to `apply_plan` in `sync_handler.py`. Trigger it when a sync run completes, from the recovery pass in `sync_dispatch.py`, and best-effort after `PUT /settings/ai` (enabled) and `PUT /settings/auto-apply`. Re-enqueue only when the page made progress and items remain.
- Add `GET /ai-queue/status` returning waiting count, requests today, daily limit and provider readiness. Add one line of UI near the Activity/Settings controls showing how many emails are waiting and why (no key, or daily limit reached).
- Check `infra/template.yaml`: the API function needs `sqs:SendMessage` and `SYNC_QUEUE_URL` (probably already present).
- Never log email content, prompts, model output or keys. Cover with tests (moto plus a fake provider, synthetic data only): budget exhaustion, invalid key, `plan` versus `on`, mode `off` and no provider, a second owner left untouched, deletion state, the re-enqueue rule, handler dispatch and the status endpoint.
- Update the "removed local worker" sentences in `README.md`, `AGENTS.md`, `HANDOFF.md` and `docs/TECHNICAL_DESIGN.md`: the queue is drained by the configured hosted provider within the daily limit, **verified offline only with fake providers**.

You may implement it yourself or hand it to Codex and review the diff closely (budget reservation, deletion fencing, cross-owner isolation, logging). Codex on asus is logged in at `~/.codex/packages/app-server-daemon/releases/0.167.0-x86_64-unknown-linux-musl/bin/codex` (not on PATH). Pass `</dev/null` and prefix the prompt with "YOUR TASK, to perform now without asking questions:". Commit in small steps with conventional prefixes.

### 2. Whole-branch review

Run a read-only Codex review of the branch against the deployed base: `<codex> exec review -c sandbox_mode='"read-only"' --base codex/tracker-refresh </dev/null`. Triage every finding: fix it, or record a ruling in the plan file.

### 3. Finish

- Run the full check set in "Commands" below.
- Update the plan file's status, `HANDOFF.md` (current-state section) and this file with what was done and what is still unverified.
- Leave a clean, committed tree on `claude/fable-review`. Stop there; the owner decides on pushing, merging and deploying.

## Commands in WSL on asus

```bash
export PATH="$HOME/.local/bin:$PATH"; . ~/.nvm/nvm.sh   # uv and Node 22.23.3
cd ~/projects/application-tracker/backend
uv run ruff check . && uv run pytest -q && uv run python -m evaluation.run --check
cd ../frontend && npm test && npm run lint && npm run typecheck && npm run build
```

No Docker in WSL, so the local app (DynamoDB Local) cannot run here and browser checks are not possible. Say so in your notes for any UI change, and keep UI changes small and covered by tests.

## Reported to the owner, not to be changed without asking

Listed at the bottom of the plan file: scale of queue/plan/history reads, sync recovery bypassing the DLQ, discarded identity links on "no change", half-retired Hugging Face, `backend/local_tools`, `npm audit` moderate findings, unreachable account-deletion start control. Also: the grid's Status select saves only on blur or Enter.

Review inputs and Codex reports are in `docs/superpowers/reviews-2026-11-16/`. The owner should decide before merging to `main` whether that folder stays in Git.
