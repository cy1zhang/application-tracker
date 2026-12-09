# Design brief: Application Tracker redesign directions

## Product
A personal job-application tracker for students who'd otherwise keep a Google Sheet / Excel tracker
of hundreds of internship applications. The difference: it fills itself in from Gmail.
Deterministic rules run first, AI assists on what rules can't parse, and ambiguous mail goes to a
manual review queue. The user still owns the sheet: every cell is editable, every automated
change is visible and undoable. Key product values: trust/provenance of automated edits, unknown
stays unknown (never guess dates/cycles/status — show "Unknown" honestly), speed of scanning
hundreds of rows.

Typical user: ~400 rows, mostly Summer 2027 SWE internships, many rejections, a handful of
interviews/offers, a few needing review each day.

## Data model (use these exact fields/values)
Application row: company, role, role_type (Internship | Co-op | New grad full-time | Unknown),
cycle = season+year (renders "Summer 2027", "Summer (year unknown)", "2027 (season unknown)",
"Unknown"), status (Applied | OA received | Interviewing | Offer | Rejected | Withdrawn | Unknown),
application_date (date or unknown), updated_at, source (Manual | Rules | AI), plus history events
(created/updated/merged; origin user|rules|ai; per-field before→after).

AI change: received_at, action (created | updated | ignored), changes {field: before→after},
email subject, sender, link "Open email", Undo (can fail: "This cell changed after the AI set it.").
Ignored items offer "This was an application".

Review item ("needs your decision"): reason (e.g. ambiguous application, unknown stage,
conflicting stages, status regression e.g. Interviewing→Applied, cycle conflict, forwarded message,
couldn't parse email), email subject, sender, received date, an evidence quote, proposed
status/season/year, optional AI proposal with per-field quoted evidence. Resolutions: Accept,
Edit, Attach to existing row, Create new row, Dismiss.

Automation state: Gmail connected (last sync time, Sync now), automatic tracking mode
(off | plan-first | on), AI provider (Gemini/OpenAI/Anthropic, "key ends in …"), AI queue
(N emails waiting, requests today / daily limit).

## Synthetic data only
Invent realistic but FAKE companies and roles. Do NOT use real company names. Use invented ones like:
Northwind Robotics, Halcyon Bio, Larkspur Capital, Tessellate AI, Quarry Labs, Brightwater Health,
Fernhill Systems, Copperline Trading, Orbital Freight, Meridian Grid, Juniper Mobility, Stonebridge
Analytics, Alder & Finch, Pinecrest Games, Vantage Orbital, Cobalt Ridge, Kestrel Security,
Saltmarsh Energy, Lumen Fabrication, Riverbend Logistics.
Roles should be realistically long and messy, e.g. "2027 Summer Intern, BS/MS, Software
Engineering – Perception", "Software Engineer Intern (Backend) – Summer 2027", "Quant Developer
Intern", "Ground Software Engineering Intern", "SWE Co-op – Spring 2027". Mix of statuses roughly:
55% Rejected, 30% Applied, 5% OA received, 4% Interviewing, 1% Offer, 3% Withdrawn, 2% Unknown.
~10% Unknown/partial cycle. Show ~18–30 rows in the main grid view.
Example email subjects: "Your application to Northwind Robotics", "Next steps: Online assessment",
"Update on your candidacy", "Interview availability – Tessellate AI". Senders like
"careers@northwind-robotics.example". No real people, no real email addresses.

## Canvas artboard format (MUST follow exactly — files are rendered by a design-canvas runtime)
Each artboard is one file `project/<Name>.dc.html`:

```html
<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>Screen name</title>
<script src="./support.js"></script>
</head>
<body>
<x-dc>
<helmet>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600&display=swap">
<style>
body{margin:0}
a{color:#2456c4}a:hover{color:#1a3f8f}
/* keep helmet CSS under ~25 lines: page basics, a few shared classes (e.g. .cell, .chip, table resets) */
</style>
</helmet>
<div style="...fluid root: width:100%; min-height: ...px; font-family: ...">
  ... markup ...
  <sc-for list="{{rows}}" as="r" hint-placeholder-count="12">
    <tr>...<td>{{r.company}}</td>...</tr>
  </sc-for>
</div>
</x-dc>
<script type="text/x-dc" data-dc-script data-props='{"$preview":{"width":1440,"height":960}}'>
class Component extends DCLogic {
  renderVals() {
    return { rows: [ { company: 'Northwind Robotics', statusStyle: 'background:#...;color:#...', ... } ] };
  }
}
</script>
</body>
</html>
```

Rules (each fails silently if broken):
- Keep `<script src="./support.js"></script>` exactly. Close every non-void element, quote every attribute.
- `{{hole}}` is ONLY a dotted lookup into renderVals() (e.g. `{{r.company}}`, `{{$index}}`). NEVER an
  expression (`{{a+b}}`, `{{!x}}`, `{{fn()}}`). Precompute per-row values (labels, chip styles,
  flags) in renderVals(). A style hole is OK for per-row computed values: `style="{{r.chipStyle}}"`.
- Conditionals: `<sc-if value="{{r.hasAi}}" hint-placeholder-val="{{ true }}">…</sc-if>`.
  Loops: `<sc-for list="{{rows}}" as="r" hint-placeholder-count="10">…</sc-for>`. Inside a
  `<table>`, put `<sc-for>` inside `<tbody>` wrapping `<tr>`; if that's risky, use CSS-grid divs for rows.
- Events allowed: `onClick="{{ pick }}"` with functions from renderVals(); state via this.state /
  this.setState. Optional — static comps are fine. Light interactivity (e.g. selecting a row to
  populate an inspector, switching tabs) is welcome if simple.
- No innerHTML/appendChild/script-built UI, no iframes, no emoji, no global key handlers, no network
  except a Google Fonts css2 `<link>` in `<helmet>`. Icons: small inline stroke `<svg>` (aria-hidden).
- Mostly inline `style="…"`; helmet `<style>` only for basics + a handful of shared classes.
- Fluid page root (no fixed px width; max-width ok). Use flex/grid with gap. Wide tables in an
  `overflow-x:auto` box. Should not break at phone width (it's fine if a table scrolls).
- Accessible: real `<button>`, `<a href>`, `<input>` + `<label>`, `aria-label` on icon-only buttons.
  Text contrast ≥4.5:1 including small grey labels. Status colors must differ in lightness too, not hue alone.
- No AI-slop tropes: no gradient washes, no left-border accent cards, no emoji, no sparkle icons
  everywhere. Keep markup lean (~12–20k chars per artboard). Don't put design rationale text in the artboard.
- `data-props` `$preview` width/height = the frame size. Use width 1440. Height: estimate the
  content height (be generous; over-tall beats clipped).

When done, report for each artboard: file path, the $preview height you used, and a 2–3 sentence
rationale + which pain points it addresses. Do NOT publish anything; the orchestrator publishes.
Do not verify by rendering or opening a browser.

## Required in every direction: "Journey" Sankey view + export (owner request)
The owner wants to export their search as a Sankey flow diagram (like the popular SankeyMATIC
"200 Applications → 86 Rejected / 105 No answer / 15 Interviews → 6 2nd round → 2 3rd round →
1 Offer → 1 Accepted" posts). This is why per-row status HISTORY matters: the flow is computed from
each application's status transitions, not just its current status.
- Design an in-app "Journey" (or "Insights") view showing the Sankey for the selected cycle
  (e.g. Summer 2027), in your direction's visual language, drawn with inline SVG paths.
- Nodes derivable from the data model: Applied → OA received → Interviewing → Offer, with
  Rejected and Withdrawn as exits from any stage, and "No response" = still Applied with no update
  after N days (N configurable, e.g. 30). Offer → Accepted/Declined is NOT tracked today — you may
  show it as an optional manual step, clearly marked.
- Clicking a node/band filters the grid to those applications (show the affordance).
- Export options: "Copy SankeyMATIC text" (shows the text format, e.g. `Applied [86] Rejected`),
  "Download PNG/SVG", "Download CSV" (rows + status history). Show the export UI (a popover or
  dialog) in the mock.
- Filters on the Journey: cycle, role type, date range. Rows with Unknown status/cycle are counted
  separately and labeled honestly ("12 with unknown status not shown"), never guessed.
Synthetic numbers for a cycle, e.g.: 212 applied; 118 rejected without interview; 61 no response;
22 OA received → 9 rejected after OA; 15 interviewing (incl. some straight from Applied) → 8
rejected after interview, 2 withdrew; 3 offers; 4 withdrawn early; 8 unknown status. Make the
numbers add up.

## Pain points found by using the live app (address these)
1. Sync failure invisible: Gmail access expired 9 days ago; only Settings says so; main screen shows no
   last-synced time or stale warning. → Global, always-visible automation status ("Synced 3 min ago" /
   "Gmail disconnected · last sync Nov 27 · Reconnect").
2. No at-a-glance progress: header only says "398 of 398 applications". → Clickable status counts that
   double as filters; "New since last visit" signal.
3. What needs the user is hidden behind a neutral "Activity (21)" toggle. → Always-visible navigation;
   "Needs you (6)" promoted with an accent badge.
4. Unparsed-mail queue is ~95% promotions/newsletters, cleared one by one. → Auto-ignore, bulk "Dismiss
   all non-recruiting", per-sender "Always ignore", show subject + one-line snippet inline.
5. Review cards don't say WHY: generic "This email needs your decision", raw enum values ("oa_received"),
   evidence duplicated under each field, 500–780px tall. → Lead with the question ("Matches 3 existing
   rows at Halcyon Bio — pick one or create new"), show candidate rows inline, friendly labels, evidence
   as small secondary quote, compact.
6. Density: 71px rows, ~9 rows per screen, header doesn't stick. → 32–36px rows, sticky header, sticky
   company column; feel like a real spreadsheet.
7. Missing columns: no Last update / Applied date / Role type in grid; can't sort by recency. → Add
   "Last update" (relative time, sortable) + column chooser.
8. AI markers on 92% of rows (1,262 tiny 10px triangles at 50% opacity) = noise; popover lacks before→after.
   → Mark only recent/unreviewed automated changes; provenance shows "Applied → OA received · from email
   Nov 6 · by rules/AI"; Undo lives in history, not next to the cell editor.
9. "AI changes" log is 97% "Ignored" entries without subjects. → Split "Changes" from collapsed "Ignored mail".
10. Cycle: ~39% Unknown, ~23% "2027 (season unknown)" even when the role title says "Summer 2027".
    → Style Unknown as a "needs input" state, "Missing cycle" quick filter, bulk "Set cycle".
Also: Applied/OA/Withdrawn/Unknown pills share one blue (make all 7 distinct, OA/Interviewing/Offer
stand out as "active"); heavy bordered ⋯ box on every row; "↗" detail icon reads as external link;
Settings expands inline and pushes the grid down; mixed date formats; mobile pushes first row below fold.
The live pipeline is tiny (~17 active of ~400) → consider pinning/grouping active rows above the long tail.

Keep: instant search; honest Unknown values; inline editing (Enter/Esc); the detail History timeline
("Created by AI · Updated by AI · Status: Applied → OA received · Open source email") — this is the model
for provenance; calm, readable tone; candid AI settings copy ("0 of 50 AI requests used today").
Real data shape: ~400 rows, ~280 companies (one company has 19 rows), Applied ~70%, Rejected ~24%,
Interviewing 3%, OA 1%, Withdrawn 1%, Offer 1 row. Role titles median ~41 chars, max ~123 (Workday-style
with requisition ids). (Use this SHAPE with synthetic names — overrides the earlier status mix.)
