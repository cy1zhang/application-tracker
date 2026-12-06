# UI redesign: sheet grid + triage + history inspector + Journey (2026-12-06)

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
| Delivery | Commit after each verified step, push `claude/redesign` to GitHub, draft PR against `claude/fable-review`. No merge, no deploy |

## Phases (in priority order; check off as they land)

- [ ] P0 Harness: local stack on WSL without Docker (DynamoDB emulated by `uvx --from "moto[server]" moto_server`
      on 127.0.0.1:8001, tables via `scripts.create_local_tables`, uvicorn with `LOCAL_DEV_SUBJECT`, vite);
      a synthetic seed script (~400 rows with the real data SHAPE from brief.md, synthetic names, history events,
      review items incl. the reason types, AI changes incl. many ignored, a sync run in `reconnect_required`);
      a documented one-command start (script or docs/DEVELOPMENT.md section). Push both branches, open draft PR.
- [ ] P1 Visual system: CSS custom-property tokens (neutral ramp, one accent, 9 status colors distinct in
      lightness, spacing/type scale, radii, focus ring) from mockup A; remove the green→blue override block;
      consistent date formatting.
- [ ] P2 App shell: slim top bar with always-visible automation status (synced N min ago / Gmail disconnected ·
      last sync · Reconnect / AI queue), real top-level navigation: Applications · Needs you (n, accent) ·
      Journey · Change log · Ignored mail · Settings (Settings no longer an inline panel pushing the grid down).
- [ ] P3 Grid: 32px rows, sticky header, frozen Company column, columns incl. Role type / Applied / Last update
      (relative, sortable) + column chooser; 7(+2) distinct status chips; status totals bar that filters
      (multi-select); quick filters Active / New since last visit / Missing cycle; active pipeline pinned above
      the rest; active-cell selection + arrow keys; formula/provenance strip for the selected cell;
      recent-change tints + legend replacing the triangle markers; Undo moves to history. Keep inline editing
      semantics (Enter/Esc, version conflicts) and existing tests green. Mobile: no hidden Cycle; table scrolls.
- [ ] P4 Needs you (B): question-first cards per review reason, friendly labels (no raw enums), candidate rows
      for matching ("matches 3 of your 19 X rows — which one?"), compact evidence; Ignored mail with subject +
      snippet, bulk dismiss non-recruiting, per-sender "Always ignore" (owner-scoped; cross-user + stale tests).
- [ ] P5 History inspector (C): right panel for the selected row; editable fields; timeline with origin
      (you/rules/AI), before→after, "Open email", Undo; inline pending review for that row.
- [ ] P6 Journey (C): read-only owner-scoped aggregation endpoint from history events → stage transitions;
      nodes Applied → OA → Interviewing (→ rounds) → Offer (→ Accepted/Declined manual), exits Rejected/Withdrawn
      per stage, "No response" = still applied with no update after N days (default 30); unknown status/cycle
      counted separately and labeled, never guessed; filters cycle/role type/date range; band click filters the
      grid; exports: SankeyMATIC text, SVG, PNG, CSV (rows + status history).
- [ ] P7 New statuses: `interview_round`, `offer_accepted`, `offer_declined` through domain, DynamoDB repo,
      API, frontend labels/filters/chips, rules + AI extraction (rounds only on clear evidence; outcome never),
      evaluation gates; update docs/PRD.md and docs/TECHNICAL_DESIGN.md.
- [ ] P8 Final: whole-branch Codex review triaged; Claude app-use pass on the final build; all CI commands
      green; HANDOFF.md snapshot updated; PR description lists what is verified and what is not.

## Decisions log (driver appends: decision · reason · cost if wrong)

## Verification log (driver appends: phase · commands run · results · what is NOT verified)
