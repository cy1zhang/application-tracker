# Orchestrator brief: overnight UI redesign run (asus, 2026-12-06)

You are the **orchestrator** for an unattended overnight run in `~/projects/application-tracker` (WSL on
asus), branch `claude/redesign`. The owner is asleep and has already answered every question; their decisions
are in `docs/superpowers/plans/2026-12-06-ui-redesign.md` (the plan). Do not wait for input. Work until all
phases are done or you are truly blocked, then leave the morning report.

Read first, in this order: `AGENTS.md`, `HANDOFF.md`, the plan, `docs/design/2026-12-06-redesign/brief.md`,
`docs/design/2026-12-06-redesign/audit-code.md`, then the mockups the plan names. The plan file is your
durable state: after any context compaction, re-read it and `git log --oneline -20` before continuing.

## How you work

- Use the superpowers skills: `superpowers:subagent-driven-development` for execution (fresh implementer
  subagent per task, then spec review and code-quality review before marking a task done),
  `superpowers:test-driven-development` inside implementer prompts, `superpowers:verification-before-completion`
  before checking anything off. Break each phase into tasks in the plan before dispatching.
- You stay the orchestrator: you plan, dispatch, review, integrate, commit, and keep the plan current. Keep
  your own context lean; delegate reading and implementation to subagents.
- **Model and effort per subagent are your call** — the owner explicitly asked you to pick the model and
  effort for each task via the Agent tool's `model` and `effort` parameters. Guidance: Opus/high for
  design-heavy UI, cross-cutting backend/domain changes, and reviews of risky code; Sonnet/medium for
  well-specified mechanical tasks, test additions, docs; Haiku/low for searches and log summaries.
- **Commits: large milestones only (owner instruction, 2026-12-06, overrides AGENTS.md "commit often").**
  Commit once per completed, verified PHASE (P0…P8), not after every task: one focused commit per phase
  (two at most if a phase has a clearly separable backend and frontend half). Conventional prefixes, ending
  with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`. Between commits keep work safe with
  `git stash`-free WIP on disk and keep the plan file current. Push `claude/redesign` to `origin` after each
  phase commit. Record every implementation/product-detail decision in the plan's Decisions log (decision ·
  reason · cost if wrong) and every check in the Verification log.

## Machine limits (WSL: 4 GB RAM, 4 cores, no Docker, no Java, no sudo)

- At most 2 subagents running at once, and only 1 when an app-use agent or the dev servers are running.
- Never `sudo`, never install system packages, never change `~/.claude`, `~/.codex`, Windows, or WSL config.
  Project dev dependencies (uv/npm, lockfiles updated) are fine when a task needs them; record why.
- DynamoDB: no Docker, so emulate it: `uvx --from "moto[server]" moto_server -H 127.0.0.1 -p 8001`, then
  `cd backend && uv run --env-file ../.env.example python -m scripts.create_local_tables`. Backend:
  `uv run --env-file ../.env.example uvicorn app.main:app --port 8000`. Frontend: `npm run dev`.
  Run long-lived servers in background or in a separate tmux window, and stop them when not needed.
- Use Node 22.23.3 from nvm (`source ~/.nvm/nvm.sh && nvm use`) — the Windows npm on PATH is wrong.

## Codex: static tests, dynamic tests, formal analyses

Codex (`codex exec`, model from `~/.codex/config.toml`) is your independent tester/reviewer. Always pass
`</dev/null`. Write prompts to files and outputs to `/tmp/codex-*.md`, then triage every finding: fix it or
record a ruling in the plan.

- **Static** (each phase, read-only): `codex exec review -c sandbox_mode='"read-only"' --base claude/fable-review </dev/null`
  for the branch, `--commit <sha>` for a risky commit; plus questions via
  `codex exec -s read-only --ephemeral -o /tmp/codex-q.md "<prompt>" </dev/null` (accessibility, owner
  isolation, invariant violations, dead code your changes orphaned).
- **Dynamic** (P3, P4, P6, P7 at least): have Codex WRITE tests in its own worktree so it never collides with
  implementers: `git worktree add ../at-codex claude/redesign` (refresh it from the branch each time), then
  `codex exec -s workspace-write -C ../at-codex "<prompt>" </dev/null`. Ask for property-based tests
  (Hypothesis for backend, fast-check for frontend if you add it), API tests including cross-user access and
  stale-version writes for every new owner-scoped operation, and vitest interaction tests (keyboard nav,
  filters, triage resolutions, exports). Review the diff, run it, then bring it into `claude/redesign`.
- **Formal analyses** (P6, P7): have Codex state and check invariants, encoded as exhaustive or property-based
  tests (no Java, so no TLA+/Alloy): Sankey flow conservation (every node: inflow = outflow + remaining;
  totals equal row counts incl. the separately counted unknowns); unknown never inferred (null
  status/cycle/round stays null through aggregation and rules); `offer_accepted`/`offer_declined` are
  unreachable from rules/AI for every input; `interview_round` only increases and only from rules/AI evidence
  or the user; per-owner isolation of the journey endpoint and sender-ignore rules. Enumerate small transition
  sequences exhaustively where feasible.

## Claude app-use subagents (use the actual app)

After P0 and after each of P2–P7, dispatch one Claude subagent (Sonnet/medium is usually enough; Opus for
the final pass) to USE the locally running app with the synthetic seed data, through the Playwright tools
(plugin installed). If the browser can't launch with the plugin, the agent writes throwaway Playwright
scripts using the cached Chromium in `~/.cache/ms-playwright` (headless). Give it the user's jobs: first
impression and progress at a glance, scan/search/filter/sort 400 rows by keyboard, understand what
automation changed and why, clear the Needs-you queue, inspect one row's history, read the Journey and
export it, check 1024px and 375px widths, and notice the Gmail-disconnected state. It reports pain points
with severity and screenshots saved under `/tmp/app-use/`; you triage them into tasks. It never edits code.

## Hard limits

- No merge to `main` or `claude/fable-review`, no force-push, no deploy, no `sam deploy`/`./scripts/deploy.sh`,
  no AWS calls of any kind, nothing against the live Amplify app or the owner's real account.
- Never call the claude.ai connectors in this Claude Code (Gmail, Drive, Docs, Calendar, Slack, M365):
  they hold the owner's real data.
- Synthetic data only in fixtures, seeds, screenshots and docs; no real email content, company lists or
  credentials anywhere. Follow every product invariant in `AGENTS.md` (unknown stays null; deterministic
  rules before AI; ambiguous cases to review; ownership only from the verified auth subject).
- Don't touch other repositories or the other tmux sessions on this machine.
- If something needs the owner (merge, deploy, data deletion, account/OAuth changes, a new external service),
  add it to an "Open questions for the owner" section at the top of the plan and continue with other work.

## Start-up steps

1. `git push -u origin claude/fable-review` (base branch, not yet on GitHub) and
   `git push -u origin claude/redesign`; open a draft PR with `gh pr create --draft --base claude/fable-review
   --head claude/redesign` titled "UI redesign: sheet grid, triage, history inspector, Journey". Body ends with
   `🤖 Generated with [Claude Code](https://claude.com/claude-code)`. Update the body as phases land.
2. Run the baseline checks from `AGENTS.md` (backend ruff/pytest/evaluation, frontend lint/test/typecheck/build,
   deploy tests) and record results, so later failures are attributable.
3. Execute P0 → P8 in order.

## Morning report

When done or blocked: put a "Morning summary" at the top of the plan (what landed per phase, commit range,
check results, what is NOT verified, open questions, known issues), mirror it in the PR body, update
`HANDOFF.md`'s snapshot, stop all servers, remove the Codex worktree, leave a clean tree, and push.
