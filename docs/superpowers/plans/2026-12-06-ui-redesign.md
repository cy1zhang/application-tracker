# UI redesign: sheet grid + triage + history inspector + Journey (2026-12-06)

## Morning summary (2026-12-09, run complete)

**All phases P0–P8 landed on `claude/redesign`** (commits 37672b2..827d14a, all pushed to draft PR #2, base
`claude/fable-review`). Nothing merged, nothing deployed, no AWS calls, no connector use; synthetic data only.

| Phase | What landed | Commit(s) |
|---|---|---|
| P0 | Local stack without Docker (`scripts/dev-local.sh`, moto) + deterministic synthetic seed | 37672b2 |
| P1 | Design tokens, status colours, shared date formatting | 749529d |
| P2 | App shell, top-level navigation, automation status, Gmail chip | 3563c96 |
| P3 / P4 | Spreadsheet grid (sort, filter, quick filters, inline edit, totals); Needs-you triage, Ignored mail, owner-scoped sender-ignore rules, bulk dismiss | efc59b1, b8353ed |
| P5 | History inspector (replaces detail page and drawer), rules/AI change tints, narrow-screen menu, totals above the grid, Clear filters | cd51b0b, 32bce31 |
| P6 | Journey (`GET /journey`): Sankey with table alternative, grid hand-off, dated status history, SankeyMATIC/SVG/PNG/CSV exports | cd51b0b, 32bce31 |
| P7 | Manual-only `offer_accepted` / `offer_declined`; nullable `interview_round` (Round column, editors, chips); shared automation guards on every path; rules/AI raise rounds only from explicit, unconditional, present invitations; Journey round stages, "Offer open", outcomes; Journey/inspector follow-ups (Task 6.5) | f3b59a3, 3c7bd87 |
| P8 | Final-review fixes: fail-closed AI quote checks, undo with retained rounds (no 500), inspector drafts kept across failed saves, Journey fits a 1440 desktop, searchable merge picker, mouse status save, skip link and focus fixes | 827d14a |

**Checks on 827d14a's tree:** backend ruff clean, pytest 2224 passed, `evaluation.run --check` exit 0 (AI precision
100%); frontend lint/typecheck/build clean, vitest 772/772, `npm audit` 0 vulnerabilities; `scripts/test_deploy.py`
OK. Every task passed a spec + quality review (at most 1 fix round each). Codex static review per phase, Codex
dynamic + formal tests for P3, P4, P6 and P7 (outcomes unreachable from automation, rounds only increase, Journey
conservation, per-owner isolation), a final whole-branch Codex review (3 findings, all fixed), and Claude app-use
passes after P0, P2, P3/P4, P5/P6, P7 and P8. A targeted browser re-check of the P8 fixes on 827d14a (p8b) found no blockers or majors.

**NOT verified:** live Gmail sync and live AI providers with the owner's keys; real-inbox quality of the new round
rules (the checks are deliberately strict, so live round recall will be lower and some genuine invitations will go
to review); AWS deployment; `sam validate` (SAM CLI not installed in WSL; CI runs it); screen readers; Firefox and
Safari native-select behaviour (Chromium only); exactly 375 px.

**Superseded:** branch `claude/redesign-wip` (aab3e37) — its Task 6.4 work was finished, reviewed and landed in
32bce31. It was left untouched as instructed; it can be deleted.

**Open questions for the owner:** none blocking. Decide when to merge PR #2 into `claude/fable-review` (and later
`main`) and when to deploy.

**Known issues / deferred minors** (none blocking; full list per task in the Decisions log):
- Automation recall trade-offs (safe direction): rules/AI drop the round for "Following your first interview…",
  "pleased to offer you a second round interview", conditions anywhere in the invitation sentence; the provider
  prompt doesn't ask to quote the invitation clause.
- Journey: a manual jump to an outcome is drawn through Offer; the CSV has no round column; outcome nodes reuse the
  offer colour; PNG export can take over a minute with no busy state; ~50 px of the chart sits below the fold at
  1440×900, and clicking a band there scrolls the page down to the selection panel so the chart leaves the
  screen; the backend's `status_event_count` is no longer used by the UI.
- Grid/inspector: the Change log page is still a plain list; rows can reorder after a second edit; Round shows
  "Unknown" on outcome rows; Esc returns focus to "Row actions" rather than the originating cell; Needs you fires two
  404 fetches for a missing row; the merge picker can't find a row with neither company nor role; closing the
  inspector while a save stalls has no "Saving…" feedback.
- Smaller: Settings › AI gives no way to switch away from an unavailable provider; Delete row's confirm doesn't say
  rows can be recovered; Menu badge repeats the page name; forced-colors mode loses the change tint; react-dom/server
  lazy chunk (62 kB gz) for SVG export; two App tests are flaky under load (pass on rerun).

Branch: `claude/redesign` (off `claude/fable-review` @ 873c000). Draft PR base: `claude/fable-review`.
Driver: Claude (Opus) orchestrator running unattended on asus (WSL), using subagent-driven development.
Reviewer/tester: Codex (`codex exec`), plus Claude app-use subagents against the local stack.

Design package: `docs/design/2026-12-06-redesign/`
- `brief.md` — product context, data model, live-audit pain points (synthetic names only), Journey requirements.
- `audit-code.md` — code-side audit of the current frontend (file:line).
- `mockups/*.dc.html` — design-canvas mockups. Read the markup: inline styles carry exact colors, sizes, copy.
  They need a canvas runtime (`support.js`) to render, which is not in the repo; do not try to render them.
  - `A-Sheet-Grid.dc.html` — **the main grid** (direction A).
  - `B-Command-NeedsYou.dc.html` — **the Needs-you triage** (direction B). `B-Command-Overview.dc.html`
    only for the status tiles / since-last-visit ideas.
  - `C-Inspector-Table.dc.html` — **the history inspector panel** (direction C). Ignore its grouped table.
  - `C-Inspector-Journey.dc.html` — **the Journey/Sankey + export** (direction C).
  - `A-Sheet-Journey.dc.html`, `B-Command-Journey.dc.html` — alternatives, reference only.

## Open questions for the owner

_None yet._

## Owner decisions (2026-12-06, asked before the overnight run)

| Decision | Choice |
|---|---|
| Overall design | A's spreadsheet grid as the core + B's Needs-you triage + C's history inspector + C's Journey |
| Journey screen | C (editorial Sankey, selected band with list, export panel), restyled into A's visual system |
| Backend scope | Allowed, including new statuses (below) and a read-only journey aggregation endpoint |
| Interview rounds | Keep `interviewing` status; add nullable `interview_round` int (1,2,3…). Rules/AI raise it only when an email clearly invites to a NEW round. Existing interviewing rows get `null` (Unknown), never guessed. Sankey shows Interview → 2nd round → 3rd round |
| Offer outcome | New statuses `offer_accepted`, `offer_declined`, MANUAL ONLY. Rules/AI never set them (enforce + test) |
| Priority if time runs out | UI redesign first (order of phases below) |
| asus setup | superpowers + playwright Claude Code plugins installed user-scoped |
| Commits | Large milestones only: one commit per verified phase, not per task (overrides AGENTS.md) |
| Delivery | Commit per phase, push `claude/redesign` to GitHub, draft PR against `claude/fable-review`. No merge, no deploy |

## Phases (in priority order; check off as they land)

- [x] P0 Harness: local stack on WSL without Docker (DynamoDB emulated by `uvx --from "moto[server]" moto_server`
      on 127.0.0.1:8001, tables via `scripts.create_local_tables`, uvicorn with `LOCAL_DEV_SUBJECT`, vite);
      a synthetic seed script (~400 rows with the real data SHAPE from brief.md, synthetic names, history events,
      review items incl. the reason types, AI changes incl. many ignored, a sync run in `reconnect_required`);
      a documented one-command start (script or docs/DEVELOPMENT.md section). Push both branches, open draft PR.
- [x] P1 Visual system: CSS custom-property tokens (neutral ramp, one accent, 9 status colors distinct in
      lightness, spacing/type scale, radii, focus ring) from mockup A; remove the green→blue override block;
      consistent date formatting.
- [x] P2 App shell: slim top bar with always-visible automation status (synced N min ago / Gmail disconnected ·
      last sync · Reconnect / AI queue), real top-level navigation: Applications · Needs you (n, accent) ·
      Journey · Change log · Ignored mail · Settings (Settings no longer an inline panel pushing the grid down).
- [x] P3 Grid (rules-origin tints follow in Task 3.5): 32px rows, sticky header, frozen Company column, columns incl. Role type / Applied / Last update
      (relative, sortable) + column chooser; 7(+2) distinct status chips; status totals bar that filters
      (multi-select); quick filters Active / New since last visit / Missing cycle; active pipeline pinned above
      the rest; active-cell selection + arrow keys; formula/provenance strip for the selected cell;
      recent-change tints + legend replacing the triangle markers; Undo moves to history. Keep inline editing
      semantics (Enter/Esc, version conflicts) and existing tests green. Mobile: no hidden Cycle; table scrolls.
- [x] P4 Needs you (B): question-first cards per review reason, friendly labels (no raw enums), candidate rows
      for matching ("matches 3 of your 19 X rows — which one?"), compact evidence; Ignored mail with subject +
      snippet, bulk dismiss non-recruiting, per-sender "Always ignore" (owner-scoped; cross-user + stale tests).
- [x] P5 History inspector (C): right panel for the selected row; editable fields; timeline with origin
      (you/rules/AI), before→after, "Open email", Undo; inline pending review for that row.
- [x] P6 Journey (C): read-only owner-scoped aggregation endpoint from history events → stage transitions;
      nodes Applied → OA → Interviewing (→ rounds) → Offer (→ Accepted/Declined manual), exits Rejected/Withdrawn
      per stage, "No response" = still applied with no update after N days (default 30); unknown status/cycle
      counted separately and labeled, never guessed; filters cycle/role type/date range; band click filters the
      grid; exports: SankeyMATIC text, SVG, PNG, CSV (rows + status history).
- [x] P7 New statuses: `interview_round`, `offer_accepted`, `offer_declined` through domain, DynamoDB repo,
      API, frontend labels/filters/chips, rules + AI extraction (rounds only on clear evidence; outcome never),
      evaluation gates; update docs/PRD.md and docs/TECHNICAL_DESIGN.md.
- [x] P8 Final: whole-branch Codex review triaged; Claude app-use pass on the final build; all CI commands
      green; HANDOFF.md snapshot updated; PR description lists what is verified and what is not.

## Decisions log (driver appends: decision · reason · cost if wrong)

- 2026-12-06 · Resumed after WSL OOM stall (4 GB cap). WSL now 8 GB / 8 cores: up to 3 subagents at once, 2 while the
  app-use agent or dev servers run; check `free -m` before each dispatch. Push unblocked (owner widened access);
  open question 1 removed. `.github/workflows` must not be modified. · Owner instruction on resume. · n/a
- 2026-12-06 · npm audit fix for CI `frontend-audit` (owner note): `npm audit fix` plus exact bumps of dev deps
  `typescript-eslint` 8.70.1→8.73.0 and `eslint` 10.11.0→10.15.0 (the remaining minimatch advisory covers eslint
  ≤10.14.0 and typescript-eslint ≤8.72.2; chose releases ≥2 weeks old, not the newest). `npm audit`: 0
  vulnerabilities; lint/test/typecheck/build green. · Owner instruction; CI gate. · Low: dev-only lint tooling; a
  rule change would surface as lint errors.
- 2026-12-06 · Added Task 0.3 (local identity fallback for `/gmail/*`): the seed revealed `GET /gmail/connection`
  returns 401 locally because `get_current_identity` needs Cognito; the redesign's top bar and the app-use pass must
  see the Gmail-disconnected state. Gated exactly like the existing loopback `LOCAL_DEV_SUBJECT` branch. · Needed to
  judge P2 locally. · Auth-adjacent: if the gating were wrong it would widen local auth; covered by tests and review.
- 2026-12-06 · Task 0.3 dropped and reverted: the identity fallback worked, but `/gmail/*` still fails locally
  because `get_gmail_service` also needs KMS (`get_credential_cipher`) and an API Gateway event for Google OAuth.
  Making it work would put more local-only branches into production auth/crypto wiring. Instead the app-use passes
  stub `GET /api/gmail/connection` in the browser (Playwright route interception) with a synthetic
  `reconnect_required` connection; the top bar's Gmail states are covered by vitest. Snapshot of the dropped work:
  `refs/sdd/snap` history ("task-0.3-before-revert"). · Least production auth surface. · The real-browser check of
  the Gmail states depends on a stub, not the backend.
- 2026-12-06 · Incident (Task 0.3 implementer): one exploratory local `GET /gmail/connection` ran uvicorn without
  `AWS_ENDPOINT_URL_DYNAMODB` and with the fake `.env.example` credentials, so boto3 may have sent one DynamoDB
  request to AWS, which would have been rejected (invalid credentials; nothing read or written). Not repeated;
  `scripts/dev-local.sh` always passes `--env-file ../.env.example`, which sets the local endpoint. · Recorded for
  honesty. · n/a
- 2026-12-06 · P1 tokens: Interviewing darkened from the mockup's #5236B0 to #43289A and Rejected to a mid tint
  (#e8afa5/#5e1c12) so every filled status differs in lightness; Offer accepted = mid-green fill, Offer declined =
  white with dark-green outline; primary buttons stay accent blue (not the mockup's near-black); existing spacing/type
  values kept, scales defined for later phases. · Binding "lightness, not hue alone" constraint. · Colour taste;
  token-only to change.
- 2026-12-06 · P1 dates: current-year dates drop the year ("Nov 6"), other years "Nov 6, 2025"; 12-hour times;
  relative "just now / N min ago / N hr ago / yesterday / date"; null, invalid and impossible dates → "Unknown";
  date-only strings parsed as local calendar days (no TZ shift). · Mockup A + invariant. · Copy only.
- 2026-12-06 · Delivery mechanics: P1 and P2 ran ahead of the P0 commit with disjoint files; each phase commit is
  built from the reviewed per-phase snapshot diff (`git apply --cached`), so phase commits stay separable while later
  phases continue in the working tree. Each phase commit is re-verified in the `../at-p0` worktree checked out at
  that commit. · Wall-clock. · If a snapshot diff were wrong the worktree checks would catch it.
- 2026-12-06 · P2 shell: one Gmail/sync poller (`GmailSyncProvider`) shared by top bar and Settings, same
  15 s/60 s intervals but now running whenever Gmail is connected (not only while Settings is open) — +1
  `GET /syncs/latest` per idle minute. Routes `#/applications` (default; unknown hash → replaceState),
  `#/needs-you`, `#/change-log`, `#/ignored-mail`, `#/settings`; Google OAuth return (`/?gmail=`) opens Settings.
  Plan banner stays on Applications (Settings links to it in plan mode). Nav counts only on Applications and Needs you
  (Change log / Ignored mail counts return in P4). AiQueueStatus caption removed (moved into the top bar). · Always
  visible status needs live data; brief. · One extra light request per minute.
- 2026-12-06 · P3 grid (3.1/3.2): column order follows mockup A (Company, Role, Cycle, Status, Role type, Applied,
  Last update); Company frozen and not hideable; default sort Last update desc. Totals bar sits in the grid footer (as
  in the mockup), counts follow all other filters (search/season/year/quick filters) but ignore the status selection;
  replaces the Status dropdown. Pinned active pipeline (OA/Interviewing/Offer) above "Everything else" until any
  column header is clicked (even Last update again); "Default order" restores sort + pinning. "New since last visit":
  one visit = one page load; the previous visit's timestamp is read once per load and the load start is saved, so the
  filter is stable all session; first visit → filter disabled. · Mockup + brief. · UX taste; local to Sheet/visits.
- 2026-12-06 · P4 sender-ignore rules (4.2): stored on the owner's existing Users item (no new table, no SAM change;
  wiped with the account); one version for the whole rule set; kinds `address` (exact, case-insensitive; plus-tags not
  merged) and `domain` (also matches subdomains, never `notexample.com` for `example.com`); bare values only; cap 500.
  Filter runs first in every mode (incl. unparseable mail) and records `filtered:sender_ignored`; a rule beats
  application-looking mail (recover via "This was an application"). Forward-only: mail already queued for AI before
  the rule is added is still drained. Bulk dismiss `POST /reviews/dismiss` ≤ 100 items, unparseable reviews only,
  per-item `dismissed|not_found|version_conflict`, 200 on partial success. · Brief + least schema change. · Cap/size
  cost on a hot item (review: consider 100); concurrent identical adds can 409 instead of 200.
- 2026-12-06 · P2 fixes (Task 2.3): plan-apply tracking moved to `usePlanApply` in the always-mounted Sheet (survives
  route changes; re-checks server mode on return); slim bar 53 px at 1440, two DOM-ordered grid rows below 1440
  (wordmark+nav / status+account), 85 px at 375×812; `?gmail=` return read before Settings strips it; top bar says
  "Gmail access expired" and "AI can't run, see Settings" from `provider_ready` (locally `.env.example` has no
  `AI_MODEL_GEMINI`, so the seeded key can't run — real data, not a bug); Settings says "Gmail account: …".
  · Codex review + app-use p2. · Copy only.
- 2026-12-06 · P3 keyboard model: the grid is one Tab stop (ARIA grid, roving tabindex); arrows move the active cell in
  rendered order; Tab/Shift+Tab move between editable cells only while editing (save + move), otherwise leave the
  grid. Replaces the old Tab-between-cells-when-not-editing. · Brief ("no Tab hijack"). · Users used to Tab
  navigation must use arrows.
- 2026-12-06 · P4 triage (4.1/4.3): one question-first card per review with copy for every backend reason key (test
  guards it); unlinked cards list candidate rows by normalized company ("Matches N of your M <company> rows") and
  never pre-select; attach does not change fields (backend attach is identity-only) and the notice says so. Ignored
  mail merges unreadable reviews and AI-ignored mail grouped by sender. Bulk dismiss covers ONLY unreadable,
  unlinked mail from senders the owner chose to always ignore (no inference from other mail's classification;
  confirmation lists senders + counts; irreversible). "Always ignore" offers address or domain, address-only for
  webmail and a built-in list of generic recruiting-platform domains. · Ambiguous → user decides; no silent loss. ·
  Bulk button rarely shows until the owner adds rules; platform list needs upkeep.
- 2026-12-06 · P3 tints (3.4): triangle markers replaced by a tint on cells whose latest AI change (by email
  received time — no applied time exists) is within 7 days, not undone, and still the cell's value; user edits never
  tinted; legend + aria-describedby; Undo moved next to the AI entry in the row history (shown only when the server
  checks would pass; same API call and copy); strip gains "View history". Rules-origin tints need backend data →
  Task 3.5. · Brief. · Mail queued >7 days before processing never tints.
- 2026-12-06 · P3 and P4 commits: P3 (grid) and P4 (triage) frontend work ran interleaved and share `Sheet.tsx` and
  `styles.css`, so they land as one frontend commit plus one P4 backend commit (the brief allows two per phase when
  backend and frontend separate); P2 fixes (Task 2.3) ride in the frontend commit. Task 3.5 (rules-origin tints) lands
  with P6. · Splitting shared files by hunk risks a broken intermediate commit. · Coarser history.
- 2026-12-06 · App-use p34 + Codex static p34 triage: two Codex P2s accepted — row identity across grouping
  changes (folded into 5.1, which restructures the grid) and sender rules unremovable once their mail is gone
  (→ 5.2). App-use majors (375 px top bar clipping, totals bar below the fold) and minors → Task 5.2; "Open
  details" second Tab stop → 5.1; AI tint vs active-column lavender → Task 3.5 (distinct tint). · Fix where the code
  is being touched next. · One more task.
- 2026-12-06 · P6 Journey: every row starts at an "All applications" root (all rows in scope with a known status —
  not an inferred status); a row first recorded at a later stage goes straight there; regressions down the ladder
  are corrections (the current status decides the end); merged duplicates' `created` events only add stages;
  "No response" = still at Applied with no status change by anyone for N days (default 30, 1–365); the date filter
  uses the application date and unknowns go to labelled buckets (a row counted once, in the first matching
  bucket); events are loaded with one owner-partition read. The view uses its own SVG layout with a table
  alternative and a "Skip to table" control; band picks filter the grid by id with a clearable chip and grid
  counts follow the pick. Exports: SankeyMATIC text (unknowns as `//` comments), standalone SVG, 2× PNG, CSV
  (RFC 4180, formula-injection guard); dated history added in Task 6.4. · Brief + unknowns never inferred. ·
  Live-data latency unmeasured.
- 2026-12-08 · P5 inspector and follow-ups: the inspector renders beside the grid (not in a row), opened by
  Shift+Enter on the active row, the row menu or the strip's "View history"; Esc returns focus to the row's actions.
  Inspector fields commit on blur like cells; only an unsaveable draft (invalid year) prompts. The grid and inspector
  share one save queue. Row order freezes while focus is in the grid or inspector. Narrow screens (≤760 px) get a
  "Menu" disclosure; ≤560 px status text is shortened; at ≥1440 px the visible AI/Gmail wording is shortened so the
  header stays ≤56 px (full sentences stay accessible); 1024 px keeps the two-row header (89 px) by design. The
  totals bar sits above the grid. Ignored mail lists always-ignore rules independently of mail. · App-use p34 +
  Codex. · Close/row switch still discards an open review/merge form.
- 2026-12-08 · P6 commit after the owner-ordered stop: cd51b0b held the reviewed P5/P6 part; Task 6.4 (resumed from
  `claude/redesign-wip`, now superseded) and Task 5.2b complete P5/P6 in the next commit. Codex static review of
  cd51b0b found 5 P2s, all fixed in 6.4/5.2b. · Owner instruction. · Two commits for P5/P6.
- 2026-12-08 · App-use p56 triage: both p34 majors confirmed fixed; one new major (Journey selection panel off-screen
  at 390 px) and minors → Task 6.5 (lands with P7). Esc returning focus to the row actions (not the originating
  cell) stays as designed (recorded in 5.1). · Fix before the final pass. · One more task.
- 2026-12-08 · P7 statuses and rounds: `offer_accepted`/`offer_declined` are manual-only (`MANUAL_ONLY_STATUSES`;
  shared guards `automation_may_set_status`/`automation_may_set_round` on every automation path plus the write path;
  automation proposals on outcome rows go to review; AI output naming an outcome is invalid → review).
  `interview_round` is 1–99 or null, settable only with interviewing-or-later, never defaulted, never cleared by a
  status change; rules raise it only from explicit numbered invitations, AI only when its own quote is an
  invitation (past-round wording rejected); upward only (`round_regression` review otherwise); "final/next round"
  → review, no number inferred. Grid gains a Round column; Active excludes outcomes. Journey adds "2nd round",
  "3rd round+" (a known round implies the rounds below it) and the two outcomes after Offer; a null round stays at
  Interviewing. · PRD + invariants. · Live round recall is lower (errs to null).
- 2026-12-08 · P7 Codex triage: static review (3 P2s: rules round from alternative/past invitations, AI round
  ignoring trailing conditions, Journey labels ~4.5 px at min width) and formal tests (5 strict xfails: tampered
  stored plans can clear an outcome or round, write out-of-range rounds, raise a round without evidence, or crash the
  queue on an outcome spelling variant) all accepted → Task 7.3, landing in a P7 follow-up commit. · Automation
  safety. · One more commit for P7.
- 2026-12-08 · Task 7.3 rulings: one sentence helper (`invited_round`) for rules, AI and stored plans; a sentence
  that offers alternative rounds, sets a condition or reports a past invitation ("we invited you", "last week") gives
  no round, and for Interviewing a condition anywhere in an invitation sentence drops the AI status too (rules send
  it to review; the local-AI plan path records it as ignored, visible under Ignored mail). Stored plans fail closed
  (bad spelling, out-of-range or evidence-less round → review, plan marked executed). Journey min width follows the
  layout (labels ≥ 11 px, scrolls in its box, hint when overflowing); Offer gains an "Offer open" leaf. · Ambiguous →
  review. · Some genuine invitations lose their round (recall).
- 2026-12-08 · P8 Codex whole-branch review (`--base claude/fable-review` at 3c7bd87): 3 P2s (AI round quote with
  sentence punctuation bypasses the hedge check; AI undo 500s on a row with a retained round; inspector drafts lost
  when a blur save fails after closing) all accepted → Task 8.1. · Correctness. · One more commit (P8).
- 2026-12-09 · Final app-use p8 triage: no blockers; earlier majors fixed. Two new majors (Journey needs a sideways
  scroll at 1440 since the 11 px fix; inspector merge form overflows and lists 403 rows unordered) plus the mouse
  Status-select save and four small accessibility items → Task 8.2. Deferred minors listed in the Morning summary.
  · Owner-facing quality. · One more commit (P8).
- 2026-12-06 · Per-phase commits: implementers do NOT commit; the orchestrator snapshots the working tree as
  unreferenced commit objects (`refs/sdd/snap`, never pushed) to produce per-task review diffs, and makes one commit
  per verified phase. · Owner commit rule + per-task review still needs diffs. · None on the branch history.
- 2026-12-06 · Machine limits per owner on resume: 8 GB / 8 cores, ≤3 subagents (≤2 with app-use agent or dev
  servers), overriding the brief's 4 GB/≤2 line. · Owner instruction. · n/a

## Verification log (driver appends: phase · commands run · results · what is NOT verified)

- Baseline (resume, 2026-12-06, HEAD 5f63a2c + owner doc edits): backend `ruff` clean, `pytest` 1386 passed
  (1 warning), `evaluation.run --check` exit 0; frontend lint/typecheck clean, vitest 236/236, build OK; deploy tests
  14 OK; `sam` not installed on asus (SAM lint NOT run locally; CI runs it). After the npm audit fix: `npm audit` 0
  vulnerabilities, lint/test(236)/typecheck/build green (re-verified after the 02:31 reboot).
- P0 (Tasks 0.1, 0.2; 0.3 dropped): task reviews clean (0.2 after one fix round: fictitious company names, real
  ignore-reason keys). Backend `ruff` clean, `pytest` 1410 passed (1 warning, pre-existing). Implementers verified
  `scripts/dev-local.sh up --seed` → 400 rows through the Vite proxy (`/api/applications`), `down` frees
  8000/8001/5173. NOT verified: Gmail connection endpoints locally (need KMS/OAuth; stubbed in browser passes);
  company-name fictitiousness is a judgement review, not a trademark search.
  Codex static review of the P0 commit: 2 findings in `scripts/dev-local.sh` (rollback stopped reused services;
  stale pid could signal an unrelated process group) — fixed (pid files carry /proc start time; rollback limited to
  services this run started), re-reviewed, covered by `scripts/test-dev-local.sh` (offline, fake services on
  18000/18001/15173; not in CI because `.github/workflows` is off-limits). Real cycle re-run: `up --seed` →
  `/api/applications` 200 via proxy → `status` → `down` frees all ports.
  App-use p0 baseline (`.superpowers/sdd/…/app-use-p0-report.md`, screenshots `/tmp/app-use/p0/`): no progress
  summary; Gmail disconnected only visible in Settings; attach is a 400-row select; AI changes a flat 365-entry list;
  history says "by you" for automated changes, no email link/undo; raw enums in review copy; no Journey/export;
  Cycle hidden at 375 px. Playwright MCP could not launch (no system Chrome); scripts with cached Chromium used.

- P1 (Tasks 1.1, 1.2): task reviews clean (1.1 after one fix round: Rejected vs Applied lightness). Status fills
  ≥ 9 L* apart (95/86/76/64/40/27), chip text contrast ≥ 5.28:1, focus ring on all focusables; dates via
  `format/dates.ts` everywhere (tests pinned to UTC/LA/Auckland). Exact P1 commit 749529d in `../at-p0`: lint,
  typecheck, build clean; vitest 276/276. NOT verified: browser rendering of P1 alone (seen in later passes).
- P2 (Tasks 2.1, 2.2): task reviews clean (2.1 minors folded into 2.2 and fixed with tests: AI-queue refetch on
  plan→on, stable PlanBanner callback, Retry when the first Gmail lookup fails, single Sync now/alert). Exact P2
  commit 3563c96 in `../at-p0`: lint, typecheck, build clean; vitest 325/325. App-use p2 (headless Chromium, Gmail
  connection stubbed): persistent Gmail/AI status on every route, nav with aria-current and badges, back/forward and
  unknown-hash fallback, no horizontal scroll at 1440/1024/375. Majors/minors (375 px header 28% of the screen,
  101 px desktop header, `?gmail=` return, Settings-vs-bar wording, AI hint not a link, badge latency) → Task 2.3,
  re-checked in app-use p34. NOT verified: the real OAuth return on AWS.
- P3 + P4 (Tasks 2.3, 3.1–3.4, 4.1–4.3): task reviews clean (2.3: tab order; 3.3: one Tab stop + merged provenance;
  3.4: drawer lost after Undo; 4.2: race/limits; 4.3: bulk predicate narrowed to owner rules, recruiting-platform
  domain guard — each after one fix round). Exact commits efc59b1 (P4 backend) + b8353ed (P3/P4 frontend) in
  `../at-p0`: backend ruff clean, pytest 1484 passed (1 warning), `evaluation.run --check` exit 0; frontend lint,
  typecheck, build clean, vitest 476/476, `npm audit` 0. One flaky run of App.test "sync finishing as completed
  refreshes" seen during 3.4 (passed alone and in later full runs) — watch. Codex static/dynamic and app-use p34:
  see below. NOT verified: sender rules against real Gmail headers.

- P5 partial + P6 partial + Task 3.5 (Tasks 5.1, 5.2a, 3.5, 6.1–6.3; Codex P3/P4 interaction tests): task reviews
  clean (5.1, 6.1, 6.2 after one fix round each; 5.2a, 3.5, 6.3 first pass). Codex dynamic p34 found 4 bugs (3
  fixed by 5.1, 1 by 5.2a; tests now normal). Tree checks before the commit: backend ruff clean, pytest 1582 passed;
  frontend lint/typecheck/build clean, vitest 593/593. NOT verified: Codex static review of this commit, P6 Codex
  dynamic/formal tests, app-use passes after P5/P6, real data.

- P5 + P6 complete (Tasks 5.2b, 6.4 on top of cd51b0b): task reviews clean (5.2b after one fix round: 1440 header
  height; 6.4 first pass). Codex static review of cd51b0b: 5 P2s (stale Journey data while loading, skipping bands
  crossing nodes, CSV hidden when nothing to draw, Esc in inline forms, separate save queues) — all fixed with
  tests. Codex dynamic + formal P6: 86 tests (conservation over 400 histories / 80,200 pairs / 5,600 combinations,
  unknown-never-inferred over 960 seeded cases, owner isolation of journey/recent-changes/sender rules,
  recent-change windows) — no product bugs; one CSV test adapted to 6.4's second section. Tree checks: backend ruff
  clean, pytest 1649 passed, `evaluation.run --check` 0; frontend lint/typecheck/build clean, vitest 658/658,
  `npm audit` 0; `scripts/test_deploy.py` OK. `sam validate` not run (sam not installed locally). Codex static review of
  32bce31: no actionable regressions. App-use p56: both p34 majors fixed (53 px header at 1440, Menu at 390/375,
  totals at y=258); one new major (Journey selection off-screen at 390 px) and minors → Task 6.5. NOT verified: real data.

- P7 (Tasks 7.1, 7.2, plus 6.5 Journey/inspector follow-ups): task reviews clean (7.1 and 6.5 first pass; 7.2
  after one fix round: AI round from a non-invitation quote). Ten deliberate guard breakages each caught by a test;
  new evaluation cases (rounds, ambiguous wording, offer accept/decline confirmations) — every gate passes, AI
  precision 100%. Tree checks: backend ruff clean, pytest 1995 passed, `evaluation.run --check` 0; frontend
  lint/typecheck/build clean, vitest 710/710, `npm audit` 0; `scripts/test_deploy.py` OK (commit f3b59a3).
  Codex static review of f3b59a3: 3 P2s (accepted → Task 7.3). Codex dynamic/formal (outcomes unreachable from
  rules/AI over 369 AI × 180 rules × 162 reconcile × 243 persistence × 162 stored-plan cases; rounds only increase,
  810 + 270 + 540 + 324 cases; Journey conservation/unknown rounds over 6,665 histories, seeds 17/613/20261208;
  per-owner isolation and stale 409; 25 UI interaction tests): 5 bugs as strict xfails (tampered stored plans) →
  Task 7.3, now passing with markers removed and assertions unchanged. App-use p7: p56 major fixed, no regressions;
  major = Journey labels ~5 px (same as Codex P2) → 7.3, plus 3 minors → 7.3. Task 7.3 review: one fix round
  (conditional invitation still moved Applied → Interviewing). After 7.3: backend ruff clean, pytest 2210 passed,
  `evaluation.run --check` 0; frontend lint/typecheck/build clean, vitest 747/747, `npm audit` 0;
  `scripts/test_deploy.py` OK. The 7.3 follow-up is covered by the P8 whole-branch Codex review and final app-use
  pass rather than a separate P7 re-run. NOT verified: live providers, real inbox, `sam validate` (not installed).

- P8 (final): Codex whole-branch review `--base claude/fable-review` at 3c7bd87 → 3 P2s fixed in Task 8.1 (review
  clean). Final app-use p8 (Opus) at 3c7bd87: no blockers; earlier majors fixed; 2 majors + 5 items fixed in Task 8.2
  (review clean; follow-up for desktop band-click scroll). Final tree: backend ruff clean, pytest 2224 passed,
  `evaluation.run --check` 0; frontend lint/typecheck/build clean, vitest 772/772, `npm audit` 0;
  `scripts/test_deploy.py` OK. `sam validate` not run (SAM CLI not installed locally; CI runs it). A targeted
  browser re-check of the 8.2 fixes on 827d14a (app-use p8b): no blockers or majors; every 8.2 item confirmed; new
  minor: a band click at 1440 scrolls the chart off screen. NOT verified: live Gmail/AI providers, real
  inbox quality, AWS deployment, screen readers, Firefox/Safari native-select behaviour.

## Global constraints (every task)

- Product invariants from `AGENTS.md`: per-owner isolation, ownership only from the verified auth subject (never a
  header/param choosing an owner); unknown stays `null` and renders "Unknown" (never infer dates, cycles, statuses,
  rounds, identity; status never defaults to "applied"); deterministic rules before AI; ambiguous → manual review.
- Synthetic data only (names from `docs/design/2026-12-06-redesign/brief.md`, `*.example` senders). No real company
  names, people, email addresses, or email content in code, fixtures, seeds, screenshots, or docs.
- Mockups in `docs/design/2026-12-06-redesign/mockups/*.dc.html` are the visual source of truth: read their inline
  styles for exact colors, sizes, copy. Do not try to render them. Use only the mockup the task names.
- Accessibility: real buttons/links/inputs with labels; `aria-label` on icon-only buttons; text contrast ≥ 4.5:1;
  status colors differ in lightness, not hue alone; visible `:focus-visible` on every focusable element; no
  global key handlers that steal typing from inputs.
- No new runtime dependencies or external services (no web fonts from Google, no chart libraries) unless the task
  says so; dev dependencies only with a recorded reason.
- Keep existing behaviour and tests green unless the task replaces that behaviour; when a test asserts replaced
  behaviour, update it in the same commit and say why in the report.
- TDD: write the failing test first. Run the full suite for the side you touched before committing:
  backend `cd backend && uv run ruff check . && uv run pytest -q`; frontend
  `cd frontend && source ~/.nvm/nvm.sh && nvm use >/dev/null && npm run lint && npm test && npm run typecheck && npm run build`.
- Commit with a conventional prefix, ending with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
  Never push, merge, deploy, or call AWS. Never use the claude.ai connectors.

## Tasks

### Task 0.1 — Local stack without Docker

Goal: one command starts the whole local stack on WSL (no Docker, no Java, no sudo).
- Add `scripts/dev-local.sh` (bash, `set -euo pipefail`) with subcommands `up`, `down`, `status`:
  - `up`: start `uvx --from "moto[server]" moto_server -H 127.0.0.1 -p 8001` in the background (pid + log under
    `.local/dev/`, git-ignored), wait until it answers, run
    `cd backend && uv run --env-file ../.env.example python -m scripts.create_local_tables` (idempotent: tolerate
    existing tables), start `uv run --env-file ../.env.example uvicorn app.main:app --port 8000` in the background,
    then `npm run dev` for the frontend with Node from nvm (`source ~/.nvm/nvm.sh && nvm use`) in the background.
    Wait for each to be ready; print the URLs. Optional `--seed` flag runs the seed script from Task 0.2 once it
    exists (wire the flag in Task 0.2, not here).
  - `down`: stop exactly the processes it started (by pid file), nothing else.
  - `status`: print which are up.
- Use `.env.example` values (fake). If `create_local_tables` cannot create tables against moto, fix the minimal
  thing and explain.
- Verify the frontend can load data through the vite proxy in local-dev auth mode (`LOCAL_DEV_SUBJECT`): find how
  the frontend authenticates locally (AuthGate / auth config) and document it. If the frontend cannot reach a
  signed-in state locally without Cognito, add the minimal local-only switch, gated so it can never be active in a
  production build (test it), and record the decision.
- Add a "Local stack without Docker (WSL)" section to `docs/DEVELOPMENT.md`.
- Verification: `scripts/dev-local.sh up` then `curl` the health endpoint and `GET /applications` through
  `http://127.0.0.1:5173/api/...` (or whatever the proxy path is) returning 200 with `[]`/empty list; `down` stops all.
  Add an offline test only if it is cheap (e.g. `bash -n`); do not leave servers running.

### Task 0.2 — Synthetic seed (~400 rows)

Goal: `backend/scripts/seed_synthetic.py` fills the local stack with realistic synthetic data so the redesign can
be judged against the real data SHAPE.
- Refuse to run unless `AWS_ENDPOINT_URL_DYNAMODB` points at 127.0.0.1/localhost (test this guard).
- Deterministic (fixed RNG seed); idempotent (`--reset` clears the owner's local items first, local only).
- Owner = `LOCAL_DEV_SUBJECT`. Write through the existing repositories/services where possible so items have the
  real schema (applications + audit events, review items, AI changes / processed emails, sync runs, settings).
- Shape (brief.md, "Real data shape"): ~400 rows, ~280 companies (one company with 19 rows), statuses ≈ Applied
  70%, Rejected 24%, Interviewing 3%, OA 1%, Withdrawn 1%, Offer 1 row, plus a few `null` (Unknown); role types
  mostly internship, some co-op/new grad/unknown/null; cycles mostly Summer 2027, ~39% unknown, ~23% year-only;
  role titles median ~41 chars, max ~123 (Workday-style with requisition ids); application dates mostly set, some
  null. Generate company names by combining the brief's invented words (e.g. "Northwind", "Halcyon", "Larkspur"…
  × "Robotics", "Bio", "Capital"…) — never real companies.
- History: each row has a `created` event (origins mix of user/rules/ai) and status-transition `updated` events
  consistent with its current status (e.g. Applied → OA received → Interviewing → Rejected), spread over
  Aug–Nov 2026; some with `source_message_id`. A handful of recent (last 3 days) automated changes so
  "recent change" tints have something to show.
- Review items: at least one for each reason type in `api/types.ts` / backend domain (ambiguous_application with
  2–3 candidate rows at the 19-row company, unknown_stage, conflicting_stages, status_regression
  Interviewing→Applied, cycle_conflict, forwarded_message, subject_only_event, unparseable_message ×15 that look like
  promotions/newsletters plus 2 that look like recruiting, ai_proposal with per-field evidence, …).
- AI changes: ~60 created/updated with before→after, ~300 ignored (reasons `not_application:*`/`filtered:*`) with
  subjects and senders.
- Sync run in `reconnect_required` with last success 9 days before "now"; AI settings: provider gemini, key hint
  present, queue with a few waiting.
- Wire `scripts/dev-local.sh up --seed`.
- Tests (moto): the guard, row count/shape bounds, every review reason present, determinism (two runs → same rows),
  all data owned by the local subject only. Run the full backend suite.

### Task 0.3 — Local identity for Gmail endpoints (added by orchestrator; DROPPED, see Decisions log)

Goal: the Gmail connection endpoints work in the local stack, so the app shows the seeded Gmail state
(`reconnect_required`) instead of a 401.
- `get_current_identity` (`backend/app/api/dependencies.py`) needs Cognito claims and `admin_get_user`, so every
  `/gmail/*` route that uses it returns 401 locally. Add a local-dev fallback that applies only under exactly the
  same conditions as the existing loopback branch of `get_current_subject` (`LOCAL_DEV_SUBJECT` set, not in Lambda,
  no `aws.event`, loopback client): return `TrackerIdentity(owner_id=<LOCAL_DEV_SUBJECT>, username="local-dev",
  email="local-dev@example.invalid")` without calling Cognito. No header/param may influence the owner.
- Tests: fallback works on loopback with `LOCAL_DEV_SUBJECT`; refused (401) for a non-loopback client; never used when
  an `aws.event` is present (Cognito path unchanged); `LOCAL_DEV_SUBJECT` in Lambda still raises. Full backend suite.

### Task 1.1 — Design tokens and status colors

Source: `A-Sheet-Grid.dc.html`. In `frontend/src/styles.css`:
- Add CSS custom properties on `:root`: neutral ramp (≈10 steps), one accent (+ hover/subtle), danger/warn/success,
  9 status color pairs (applied, oa_received, interviewing, offer, offer_accepted, offer_declined, rejected,
  withdrawn, unknown) that differ in lightness as well as hue, with OA/Interviewing/Offer reading as "active";
  spacing scale (4px base), type scale, radii, shadows, focus ring.
- Font stack: `Inter, ui-sans-serif, system-ui, "Segoe UI", Roboto, sans-serif` with no web-font download.
- Replace every hard-coded color in styles.css with tokens; delete the green→blue override block and the
  duplicate media blocks, merging their effective result (no visual intent lost).
- Status chip classes for all 9 keys (the two offer outcomes are styled now; their labels arrive in P7 — do not
  add them to types/labels yet).
- `:focus-visible` ring for links, buttons, inputs, selects, `[tabindex]`.
- Test: a vitest test that parses styles.css and asserts no raw hex colors outside the `:root` token block, and
  that the 9 status chip classes exist. Keep all existing tests green.

### Task 1.2 — Consistent date formatting

- One module `frontend/src/format/dates.ts`: `formatDate` (e.g. "Nov 6, 2026"; "Nov 6" in the current year if the
  mockups do so), `formatDateTime`, `formatRelative` ("3 min ago", "yesterday", "Nov 27"), all taking an injectable
  `now` for tests, all returning "Unknown" for null/invalid. Use them everywhere a date renders today.
- Tests for each function including null, invalid, boundaries.

### Task 2.1 — App shell, top bar, automation status

Source: `A-Sheet-Grid.dc.html` (top bar), `B-Command-Overview.dc.html` (status ideas only).
- Slim top bar: wordmark, primary navigation (Task 2.2 fills it), always-visible automation status:
  "Synced 3 min ago" / "Gmail disconnected · last sync Nov 27 · Reconnect" (warn color) / "Syncing…", plus the AI
  queue summary ("4 waiting for AI" / limit reached), Sync now, user menu with Sign out.
- Data from the existing APIs (gmail connection + latest sync run, ai-queue status). Reconnect links to the
  existing Gmail connect flow. Poll no more often than the current code does.
- Remove the duplicated status lines that the top bar replaces (e.g. AiQueueStatus caption) without losing info.
- Tests: connected/recent, reconnect_required, syncing, never connected, AI queue states.

### Task 2.2 — Top-level navigation and Settings page

- Replace the "Activity" toggle + inline Settings panel with real top-level navigation: Applications ·
  Needs you (n, accent badge when n>0) · Change log · Ignored mail · Settings. (Journey is added in P6.)
- Hash-based routing (`#/applications`, `#/needs-you`, …) with no new dependency, so back/forward and reload work.
- Settings becomes its own page (automatic tracking mode, Gmail, AI settings, account), not a panel pushing the
  grid down. Plan banner stays reachable where it makes sense (Applications or Settings) — record the choice.
- Needs you = decision reviews (current "Needs a look"); Ignored mail = unparseable messages + AI-ignored mail
  (current "Unparsed mail" + ignored entries of "AI changes"); Change log = created/updated AI changes. Contents are
  restyled later (P4); here only move them.
- Keyboard: nav is a list of links with `aria-current="page"`.
- Update existing tests to the new structure; add routing tests.

### Task 2.3 — Shell fixes from Codex review and app-use p2 (added by orchestrator)

Sources: Codex branch review (P0–P2) and `.superpowers/sdd/2026-12-06-ui-redesign/app-use-p2-report.md`.
- PlanBanner completion tracking must survive route changes: today `Sheet.tsx` unmounts `PlanBanner` off the
  Applications route, cancelling its 5 s settings poll and `applying` state; returning shows stale plan mode though the
  backend switched to `on`. Keep the tracking in shared state (or always mounted) and re-check the server mode on
  return. Test: apply → navigate away → poll result → return shows `on`.
- Slim top bar per mockup A: one row on desktop (status inline, not its own row; target ≤ 56 px tall at 1440). At
  ≤ 560 px the header must not take more than ~15% of a 375×812 viewport: nav on one horizontally scrollable row (or
  a compact menu), status condensed to one line with the action kept reachable. No document horizontal scroll.
- `/?gmail=connected` must open Settings with its message (check `AuthGate.tsx` stripping/redirect ordering; test).
- Status consistency: the top bar's Gmail and AI-queue wording must agree with Settings for the same data (e.g.
  Settings "Connected … access expired" vs top bar "Gmail disconnected"; top bar "add a working AI provider key" while
  Settings shows a key and "AI is on"). Find the source of each disagreement (frontend logic vs seeded data), fix the
  frontend wording/logic to one truthful story, and record the cause. Never claim a state the data doesn't show.
- AI-queue hint links to `#/settings` (real link).
- Nav count badges present right after reload on every route (app-use saw them missing ~1.8 s after reload; if it is
  only loading latency, show nothing rather than a wrong count, and record it).

### Task 3.1 — Grid layout: density, sticky header, frozen company, columns, chooser

Source: `A-Sheet-Grid.dc.html`.
- 32px rows, sticky header, frozen (sticky-left) Company column, row number gutter if the mockup has one.
- Columns: Company, Role, Role type, Cycle, Status, Applied, Last update (relative via `formatRelative`, sortable,
  default sort = Last update desc). Column chooser (show/hide, persisted in localStorage with try/catch).
- Mobile (≤560px): Cycle stays visible; the table scrolls horizontally inside its box; no document overflow.
- Keep inline editing semantics (Enter edits, Esc cancels, Enter saves, version-conflict handling).

### Task 3.2 — Status chips, totals bar, quick filters, pinned pipeline

- Status chip component for all statuses incl. Unknown ("needs input" style for Unknown cycle/status).
- Status totals bar: one clickable count per status (incl. Unknown); multi-select filter; clear-all.
- Quick filters: Active (OA/Interviewing/Offer), New since last visit (rows whose `updated_at` is after the
  previous visit timestamp in localStorage), Missing cycle.
- Active pipeline rows pinned above the rest (a labeled group), unless the user sorts explicitly — record the rule.
- Existing search/season/year/status filters keep working (status filter becomes the totals bar if the mockup does).

### Task 3.3 — Active cell, arrow keys, provenance strip

- Spreadsheet selection model: one active cell with a visible box; arrow keys move it; Enter edits; Esc cancels;
  Tab leaves the grid normally (no Tab hijack) unless editing; Home/End/PageUp/PageDown if cheap.
- Formula/provenance strip above the grid for the active cell: field, value, and provenance from history
  ("Applied → OA received · from email Nov 6 · by rules"), with "Open email" when a source exists.
- Keep existing EditableCell tests green or update them deliberately.

### Task 3.4 — Recent-change tints and legend; Undo to history

- Replace the triangle AI markers with a subtle tint on cells changed by rules/AI in the last 7 days (or since last
  visit — record the rule), plus a legend ("Changed by automation recently"). No marker on old changes.
- Undo leaves the cell editor; it lives in the row history (P5 inspector; until then in the existing history
  drawer). Keep the undo API calls and their failure copy.

### Task 3.5 — Rules-origin recent-change tints (added by orchestrator)

- Task 3.4 tints only AI changes because no bulk source of rules-originated field changes exists
  (`list_ai_changes` keeps only `is_ai_change` items; application items carry no per-field origin). Add a read-only,
  owner-scoped endpoint returning recent automation field changes (origin `rules` or `ai`, last N days, per
  application+field: latest change time, origin, after value, source message id), built from the owner's audit events
  (sibling of the existing owner-events query), bounded; cross-user + window tests.
- Frontend: tint uses it for rules and AI alike with the same rule as 3.4 (latest automation change, not undone, still
  the cell's value, within 7 days); legend "Changed by automation in the last 7 days"; strip unchanged.
- The tint must be distinguishable from the active-column highlight (app-use p34: both lavender) — distinct hue
  and/or a non-colour marker; contrast ≥ 4.5:1 for text.

### Task 4.1 — Needs you: question-first triage cards

Source: `B-Command-NeedsYou.dc.html`.
- One card per review, leading with a question specific to its reason (friendly copy for every reason key; no raw
  enums anywhere, incl. status values and AI kinds).
- Matching reviews show candidate rows inline ("Matches 3 of your 19 Halcyon Bio rows — which one?") with
  one-click Attach, plus Create new row and Dismiss; other reasons offer Accept / Edit / Dismiss as today.
- Evidence as a compact secondary quote (once, not per field); AI proposal fields with their quote on demand.
- Compact cards (target ≤ 220px at 1440 for the common case), keyboard-operable, count in nav updates on resolve.
- Keep all resolution API calls and version-conflict handling.

### Task 4.2 — Backend: per-sender ignore rules (owner-scoped)

- New owner-scoped sender-ignore rules: `GET/POST/DELETE /sender-ignore-rules` (exact sender address or domain;
  record which). Stored per owner (DynamoDB, existing table conventions; add table/keys via `dynamodb_tables.py`
  and the SAM template only if a new table is truly needed — prefer an existing users/settings table item).
- The deterministic filter stage skips mail from ignored senders before AI (recorded as ignored with reason
  `filtered:sender_ignored`), so it never reaches review or the AI queue.
- Bulk dismiss: endpoint to dismiss many unparseable reviews at once (owner-scoped, version-checked per item).
- Tests: cross-user access (owner B cannot read/delete A's rules or dismiss A's reviews), stale-version writes,
  filter behaviour, idempotency.

### Task 4.3 — Ignored mail view

- Ignored mail page: unparseable messages and AI-ignored mail, each with subject, sender, one-line snippet
  (from existing evidence/subject fields; never store new email content), received date.
- Bulk "Dismiss all non-recruiting" (with count + confirm), per-sender "Always ignore" (uses Task 4.2),
  "This was an application" stays.

### Task 5.1 — History inspector panel

Source: `C-Inspector-Table.dc.html` (panel only; ignore its grouped table).
- Right-side panel for the selected row (opens from the active row / a row action; closes with Esc; on narrow
  screens a full-width sheet). Editable fields (same semantics as cells), timeline with origin badge
  (You / Rules / AI), before→after per field, "Open email", Undo (with failure copy), and any pending review for that
  row inline with its resolution buttons.
- Replaces the full-page detail swap and the RowMenu History drawer (Merge and Delete stay reachable).

### Task 5.2 — Usability follow-ups from app-use p34 and Codex (added by orchestrator)

- Top bar at 375–390 px (major): all five tabs reachable and the active tab visible (wrap or compact menu, or scroll
  the active tab into view with an edge cue); status condensed so the AI notice and its link are reachable.
- Totals bar (major): progress at a glance on the first screen at 1440×900 — move it next to the quick filters (or
  sticky at the window bottom); keep its filter behaviour.
- Ignored mail: saved sender rules stay listed and removable even when no mail from that sender remains (Codex P2);
  per-row accessible names include the sender/subject ("Always ignore careers@…"), focus moves into the choice
  panel; caution when the sender's mail mentions an application; heading count stable while loading.
- Needs you: immediate busy state after Attach/Yes (no focus drop to body); stop the repeated
  `GET /api/applications/<id>` 404s.
- Grid: an edited row keeps its place until the next reload/blur (no jump to the top of the pinned list); empty
  filter state offers "Clear filters".

### Task 7.3 — P7 hardening from Codex static, dynamic and formal checks (added by orchestrator)

- Rules round: an invitation naming alternative rounds ("a second round interview or a third round interview") or
  reported in the past ("Last week, we invited you …") must not set a round — review instead.
- AI round: conditions or conflicting round wording after the quote ("… if you pass the assessment") must not be
  dropped by quoting a prefix — check the rest of the sentence; ambiguous → no round / review.
- Stored-plan execution (tampered plans): a `null` status must not move a row off an outcome; outcome spellings in
  other case/whitespace go to review without starving the queue; `interview_round: null` must not clear a round;
  rounds outside 1–99 or without evidence go to review. The Codex strict-xfail tests documenting these become normal
  tests.
- Journey readability: with round stages and outcomes the layout is ~2,000 units wide; render the SVG at a width tied
  to the layout (scrolling wrapper) so labels stay ≥ 11 px and thin bands visible (app-use p7 measured ~5 px at
  390 and 6–7 px at 1440).
- From app-use p7: rows still at Offer get a band like other stages' remaining rows; the Round cell's validation
  message is legible in the narrow column; the Round column shows unknown without truncation.

### Task 8.1 — Fixes from the final whole-branch Codex review (added by orchestrator)

- AI round evidence: when the quote's containing sentence can't be found (e.g. the quote keeps sentence punctuation:
  "Your interview is scheduled. We might invite you to a second round interview." with quote "invite you to a
  second round interview."), locate the quote's source span or fail closed (no round). Hedges must not slip through.
- AI undo with retained rounds: a row at Applied holding round 1 (Decision 2) that the AI moved to Interviewing
  round 2 must undo cleanly (restore Applied + round 1) — an atomic restoration path compatible with retained
  rounds; never HTTP 500; tests for undo and its endpoint.
- Inspector drafts: closing the inspector or switching rows while a valid cell draft is saving or has failed must
  not lose the draft — await pending saves before closing, or keep failed drafts and include them in the discard
  check; tests.

### Task 8.2 — Fixes from the final app-use pass p8 (added by orchestrator)

- Journey at desktop widths: the whole chart at ≥ 11 px labels with no sideways scroll at 1440×900 (currently a
  1607 px chart in a 932 px box beside a mostly empty Selection panel). For example: tighten column spacing, and/or
  put the Selection panel under the chart (or collapse it) until a band is selected. Narrow screens keep the
  scrolling chart and hint.
- Inspector › Merge with another row: fit the form to the 412 px panel (no overflow, intro readable); list
  same-company rows first and make the target searchable (reuse the Needs-you Attach pattern if it fits); move focus
  into the form when it opens.
- Grid Status select with the mouse: choosing a value saves at once and closes the editor (as Enter does).
- `not_undoable` undo error gets plain copy ("This change can't be undone.").
- Small accessibility fixes: a "Skip to sheet" link; the inspector header labels the cycle value; the Ignored-mail
  bulk-dismiss confirm takes focus; cancelling "Delete row" closes the row menu and returns focus to its trigger.

### Task 6.1 — Backend: journey aggregation endpoint

- `GET /journey?cycle_season=&cycle_year=&role_type=&from=&to=&no_response_days=30` (owner-scoped, read-only) that
  derives each application's stage path from its history events (created/updated status changes) and returns
  nodes + links + counts: Applied → OA received → Interviewing (→ round 2, round 3 when P7 lands) → Offer
  (→ Accepted/Declined), exits Rejected/Withdrawn per stage, "No response" = current status applied with no
  update for N days, "Still applied" for the rest; unknown status and unknown cycle counted separately with labels.
- Flow conservation: for every node inflow = sum(outflow) + remaining; total = number of rows in scope.
- Tests: owner isolation, filters, conservation (property-based with Hypothesis if available as a dev dependency),
  unknowns never inferred, deleted rows excluded, merged rows handled.

### Task 6.2 — Journey view

Source: `C-Inspector-Journey.dc.html`, restyled into A's tokens.
- Nav item "Journey". Inline-SVG Sankey (own layout code, no library), filters (cycle, role type, date range,
  no-response days), honest unknown labels, selected band shows its applications list; band click filters the
  Applications grid (via route state).

### Task 6.3 — Journey exports

- Export panel: Copy SankeyMATIC text (`Applied [86] Rejected` lines), Download SVG, Download PNG (canvas from the
  SVG), Download CSV (rows + status history). Tests for text and CSV generation; PNG/SVG smoke-tested.

### Task 6.4 — Dated status history in the Journey CSV (added by orchestrator)

- `/journey` returns, per application in scope, its status changes (date, from, to, origin) from the events it
  already loads (no extra DynamoDB calls; bounded); unknown stays null. The CSV gains the dated history (a second
  "status changes" section, one row per change), so "rows + status history" holds.
- Also: "data as of" uses the local date like the filenames; object URLs revoked after the download starts; one
  filename per export.

### Task 6.5 — Journey and inspector follow-ups from app-use p56 (added by orchestrator)

- Journey at ≤480 px (major): selecting a band brings its selection panel into view (scroll + focus its heading);
  the horizontally scrolling chart shows a cue (edge fade/"scroll for more") or switches to a compact vertical
  layout; record the choice.
- Journey: stable Tab order after load (the not-shown row must not remount and drop focus); chart labels never
  overlap bands or each other (collision-avoiding placement or leader lines) and click targets match what is drawn;
  PNG export gains a title and date; unknown-bucket copy explains why rows are not shown; export messages say
  "400 applications (395 in chart)"; the source-line status-change count matches the CSV section.
- Inspector: a resolved inline review is removed (or shows "Resolved"); the origin badge fits "Rules".
- Narrow top bar: the Menu toggle text doesn't read as a count for the current page; the Gmail chip keeps
  "access expired" in its accessible name.

### Task 7.1 — New statuses and interview_round through the stack

- Domain: statuses `offer_accepted`, `offer_declined`; nullable int `interview_round` (≥1) on applications;
  DynamoDB repo, audit events, API models, validation (round only meaningful for interviewing and later; never
  defaulted; existing rows stay `null`).
- Frontend: types, labels ("Accepted offer", "Declined offer", "Interview · round 2"), chips, filters, totals bar,
  editors.
- Tests: create/patch/round-trip, cross-user, stale version.

### Task 7.2 — Rules and AI: rounds on evidence, outcomes never

- Rules/AI may raise `interview_round` only when an email clearly invites to a NEW round (and only upward); never set
  `offer_accepted`/`offer_declined` (strip/reject in every path, incl. AI output validation, review accept paths that
  originate from AI/rules, and auto-apply). Users can set both manually.
- Evaluation gates updated (synthetic cases). Docs: `docs/PRD.md`, `docs/TECHNICAL_DESIGN.md`.
- Journey uses rounds (Interview → 2nd round → 3rd round) and the manual outcomes.
