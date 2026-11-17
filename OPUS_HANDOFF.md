# Handoff: finish the full review and fix pass

Written 2026-11-17 by Claude (Fable), who ran out of usage mid-pass. You (Opus) are taking over as driver. Read this file, then `docs/superpowers/plans/2026-11-16-fable-review.md` (numbered findings and rulings), then `AGENTS.md`.

## What the owner asked for

A full review of code, UI and flow, with Codex (`codex exec`) used as reviewer and implementer, and the driver reviewing everything Codex produces because Codex misses things. Owner decisions:

- Scope: bugs, UX problems, cleanup. Polish the current UI; no redesign. No new features except the one below.
- Local verification only. Do not deploy. Do not merge to `main`.
- Codex may write code in worktrees. The read-only-reviewer and one-editor rules were removed from `AGENTS.md` at the owner's request.
- **Wire the automatic-tracking AI queue to the hosted BYOK provider** (owner wants the free Gemini tier, about 50 calls a day, which matches `AI_DAILY_LIMIT = 50`). The owner believed this already worked. It does not: see "Not started" below.

## Where everything is

Main checkout is on `claude/fable-review`, branched from `codex/tracker-refresh` (`53b7af4`, 7 commits ahead of `main`, the deployed state). Fix work is in four worktrees under `.worktrees/` (ignored through `.git/info/exclude`). Nothing has been merged into `claude/fable-review` yet.

| Worktree / branch | State | What to do |
|---|---|---|
| `.worktrees/infra-docs` / `fable/infra-docs` | **Done.** Reviewed, committed `ce9cb2c`. SAM lint, 14 deploy tests, infra tests pass. | Merge. Docs sentences about the "removed local worker" must be updated once the cloud drain exists. |
| `.worktrees/backend` / `fable/backend` | **Reviewed, committed `a307e1d`.** Diff is small and correct. Ruff clean. A full pytest run exited 0 but I did not capture its summary line. | Rerun `uv run pytest -q` once, then merge. |
| `.worktrees/pipeline` / `fable/pipeline` | **Committed as `wip(pipeline)` `7f4a636`, review found two problems (below).** Codex reports 1,307 passed plus 17 sandbox-only failures. | Fix the two problems, add my three own fixes, rerun suite and `evaluation.run --check`, recommit with a real message. |
| `.worktrees/frontend` / `fable/frontend` | `wip(fe1)` cleanup and `wip(fe2)` state fixes committed. **`fe3` (accessibility and polish) was still running in Codex when I stopped**; `run.sh` commits it as `wip(fe3)` when it ends, otherwise the changes sit uncommitted in the worktree. | Review all three, apply the fixes below, verify in the browser, squash into real commits. |

Review inputs and Codex reports are saved in `docs/superpowers/reviews-2026-11-16/`: `*.out.md` are the five read-only reviews, `*.txt` are the briefs I gave Codex, `*.report.md` are Codex's own reports. `drain.txt` is the ready-to-send brief for the cloud queue work. Decide before merging to `main` whether to keep that folder in Git.

## Required changes to Codex's work (from my review)

Pipeline branch (`backend/app/services/ai_extraction.py`):

1. **Status guard is now too strict.** `_unsafe_status_context` applies the hedge and negation checks to the whole sentence and collapses newlines before splitting, so "We received your application and will contact you if there is a match" loses its Applied status. An earlier over-strict validator cut recall to about 9% (see `HANDOFF.md`). Change it to check only the text from the sentence start through the end of the quote (the same idea as `_is_hypothetical` in `email_rules.py`), and split on `[.!?;\n]` of the raw text as the original code did. The new tests `test_short_status_quote_cannot_bypass_source_sentence_guards` and `test_negation_in_different_sentence_keeps_affirmative_status` must still pass; add one for a trailing "if" clause keeping the status.
2. **Year check is now too strict.** It accepts a year only inside a `Season YYYY` match, so "2027 Summer Analyst" and "Class of 2027" lose the year. Replace it with: reject only when the quoted year is part of a range in the source (followed by `-`, `–` or `/` and 2-4 digits, or the tail of such a range).
3. Note, not a blocker: `sync_worker.py` now reloads all candidates after every applied message (one history query per application). Acceptable at about 400 applications; listed with the scale follow-ups.

Frontend branch:

4. `sheet/EditableCell.tsx`: after a 409 the editor now stays open, but `original.current` keeps the stale snapshot, so every retry conflicts again. When the `application` prop changes while the editor is open after a conflict, rebase `original.current` to it so pressing Enter again saves the edit against the latest version.
5. Errors now show both in the cell and in the sheet banner (`onSaveError`). Pick one while the editor is open.
6. Delete `frontend/src/cleanup.test.ts` (asserts files do not exist; brittle).
7. Not yet reviewed by me: the `PlanBanner`, `GmailConnection`, `Sheet`, `App` parts of `fe2`, and all of `fe3`. Review the diff, then check in the browser at 1440px and 375px: inline edit width, cycle editor, Status visible on phone, New application form, Activity count, Settings heading and the new "Turn off automatic tracking" control, drawer as dialog, AI popover Escape.

Codex's tests: my brief forced a regression test per item, which produced some doc-wording and file-absence tests. I removed those on the infra branch; do the same wherever they appear.

## My own findings, verified, not yet fixed

All reproduced with a Python one-liner; fix on the pipeline branch with tests.

- **`build_prompt` crashes when any application has a null company** (`ai_extraction.py`, `app.company.lower()`), raising `AttributeError`. `Application.company` is nullable and the grid lets users clear Company, so one such row breaks AI extraction for the whole account. Skip candidates without a company unless linked by thread or requisition, and do not print `None | None` lines.
- **Requisition regex captures ordinary words** (`email_rules.py` `_REQUISITION`): "requirements" gives `uirements`, "request" gives `uest`, "Requisition for" gives `for`. Two such words in one email produce a false `conflicting_requisitions` review. Require a word boundary after `req`/`requisition` and at least one digit in the captured ID.
- **"Thank you for applying." yields a role named `applying`** (`_ROLE` first pattern), and "Thank you for your interest in Acme." yields `your interest in acme`, producing false `conflicting_roles` reviews. Exclude these stock phrases.
- UX: the grid's Status select saves only on blur or Enter. Consider committing on change.

## Not started

**Cloud drain of the AI queue (plan item 1, the top finding).** With automatic tracking `on` or `plan`, `email_processing.py:71` records every message the rules cannot apply as `pending_ai`. Only the removed local Ollama worker read that queue, so those emails reach neither Applications nor Needs a look. The design is in `docs/superpowers/reviews-2026-11-16/drain.txt`: a new `ai_queue_drain.py` that, per queued message, reserves one request against the daily budget, calls `AiQueueService.prepare`, the hosted provider, then `AiQueueService.submit`; an `ai_drain` SQS job handled in `sync_handler.py`; triggers on sync completion, daily recovery, and settings changes; a `GET /ai-queue/status` endpoint. Send that brief to Codex after the backend and pipeline branches are merged together (both touch `dynamodb_email.py`), then review it closely: budget reservation, deletion fencing, cross-owner isolation, and no email content in logs. It can only be tested offline with fake providers; say so in the docs. Afterwards add a small UI line showing how many emails are waiting and why (no key, or daily limit reached), using the status endpoint.

## Finishing steps

1. Fix and commit pipeline and frontend branches as above.
2. Merge `fable/infra-docs`, `fable/backend`, `fable/pipeline`, `fable/frontend` into `claude/fable-review` (expect small conflicts only in docs).
3. Run the cloud-drain task, review, commit.
4. Full check set from `AGENTS.md`. Frontend needs Node 22.23.3; this machine defaults to Node 23, which crashes in `undici`. I used `PATH=/Users/alexz/.npm/_npx/d18f28baf1132559/node_modules/.bin:$PATH` (from `npx -y -p node@22.23.3`). Baseline before changes: backend 1,289 passed, frontend 233 passed.
5. Ask Codex for a read-only review of the whole branch: `codex exec review -c sandbox_mode='"read-only"' --base codex/tracker-refresh </dev/null`.
6. Update the plan file with final status, update `HANDOFF.md`, remove the worktrees, and ask the owner before merging to `main` or deploying.

## Practical notes

- Running Codex as a writer: `.worktrees/` plus the script pattern in my scratchpad was `codex exec -s workspace-write -c model_reasoning_effort='"high"' -o <report> "<brief>" </dev/null`, run from inside the worktree. Codex's sandbox cannot commit (git metadata is outside the worktree), cannot use `uv` (no network), and cannot bind local ports, so 17 tests in `test_answer_key_score.py` and `test_local_tools_auth.py` fail only inside it. Tell it to use `.venv/bin/python -m pytest` and `.venv/bin/ruff`. Prefix the prompt with "YOUR TASK, to perform now without asking questions:"; one run without it answered with a question instead of working.
- Local app: `docker compose up -d dynamodb`; the owner's `.env` is stale (missing `USERS_TABLE`, `SYNC_RUNS_TABLE`, `OAUTH_STATES_TABLE`) and I did not touch it, so run the backend with `--env-file ../.env.example`. `.claude/launch.json` (ignored) has `backend` and `frontend` preview configs. DynamoDB Local holds 42 synthetic applications I seeded.
- The backend `.venv` in the main checkout was rebuilt (`uv venv --clear`) because its scripts pointed at an old path.

## Reported to the owner, not to be changed without asking

Listed at the bottom of the plan file: scale of queue/plan/history reads, sync recovery bypassing the DLQ, discarded identity links on "no change", half-retired Hugging Face, `backend/local_tools`, `npm audit` moderate findings, unreachable account-deletion start control.
