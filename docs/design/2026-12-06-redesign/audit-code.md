# Static UX/visual audit: application-tracker frontend
Paths relative to `frontend/src/`. Read-only; nothing edited.

## 1. Information architecture
**Shell.** Header has an "AT" mark, "Application Tracker", the user email and "Sign out" (App.tsx:92-103). Sign-in is a bare "Sign in with Google" screen (auth/AuthGate.tsx:56-67). There is no router, so every screen is local state inside `Sheet`.

**Toolbar** (sheet/Sheet.tsx:153-160):
- H1 "Applications", caption "N of M applications".
- Buttons: primary "New application" (applications tab only), "Activity (n)" (n = all pending reviews), and "Settings". Both Activity and Settings are expand toggles.

**Activity** is a toggle (Sheet.tsx:157). It reveals a tablist (164-169) with four tabs:
1. "Applications (n)"
2. "Needs a look (n)" (decision reviews)
3. "Unparsed mail (n)"
4. "AI changes (n)"

Arrow keys move between tabs (114-120). Reviews are split in two by `reason === "unparseable_message"` (47-48).

**Settings** is an inline panel above the grid, not a modal (SettingsPanel.tsx:34-44). It contains, in order:
- Copy: "Automatic tracking creates and updates applications from recruiting emails, with a plan shown for your approval first."
- Start/Turn off automatic tracking.
- Gmail connection: Connect Gmail, Sync now, Disconnect Gmail, and the sync status line (gmail/GmailConnection.tsx:134-184).
- AI assistance: provider, key, consent, Replace key, Delete key (settings/AiSettings.tsx:100-177).
- Danger zone with delete account (settings/DeleteAccount.tsx).

**Other screens**, each replacing the grid (Sheet.tsx:144-151):
- Application detail: "← Back", Edit, Merge duplicate, History H2 (ApplicationDetail.tsx:110-156).
- "New application" form.
- A right drawer (RowMenu.tsx:129-137, styles.css:651) holding History or Merge, with a focus trap and Escape to close.

**Grid** (SheetGrid.tsx:11-16, 114-131):
- Columns: Company, Role, Cycle, Status, and an unlabeled Actions column.
- Company, Role, Cycle and Status are all sortable.
- Company cell has an "↗" detail button.
- Actions column is a "⋯" menu: History, Merge duplicate, Delete row (RowMenu.tsx:123-127). Delete uses `window.confirm`.
- Cells edit inline: Enter edits, Esc cancels, Enter saves, Tab moves to the adjacent cell (EditableCell.tsx:156-182).
- Cycle edits as a season select plus a year input.

**Filters** (Sheet.tsx:172-177):
- Search ("Company or role"), Season, Year, Status. Each dropdown has an "All …" option and an "Unknown" option.
- No role-type filter, although the PRD wants internships as the default.

**Not in the grid or UI:** role type, application date, last update, summary counts, last-sync indicator, and a Sync now button. The PRD asks for several of these (PRD §3). Role type and application date appear only in the form and detail views.

**States and copy:**
- Loading: "Loading applications…" (App.tsx:128).
- Load error: "Could not load applications: …" with Retry (118-121).
- Access denied: "Access denied / Ask the app administrator to approve your account." (111-112)
- Empty: "No applications yet." and "No applications match these filters." (Sheet.tsx:178)
- Save error banner: "Couldn't save {field} for {company}: …" with Dismiss (136-143).
- AI queue line (AiQueueStatus.tsx:18-23):
  - "N emails are waiting for AI analysis: add a working AI provider key in Settings to analyze them."
  - or "…today's limit of N AI requests is used up; analysis resumes tomorrow (UTC)."
  - or "x of y AI requests used today."
- Plan banner, mode `off` (PlanBanner.tsx:119): "Start automatic tracking (plan first)".
- Plan banner, mode `plan` (126-152): "AI analyzed X of Y emails", "Review plan", "Plan report" (Actions and Reasons counts plus a sample table), then "Apply", "Create N and update M applications?", "Confirm apply", "Applying…".
- Sync labels: "Sync queued/Syncing/Sync complete (n)", "Sync stopped after N messages. Try again.", "Sync could not finish." (GmailConnection.tsx:191-200).
- Gmail note: "In Google Testing mode, Gmail access may expire after seven days." (142-145)
- AI marker popover: date, "Open email", "Undo".
- AI changes list: "Added Co · Role", "Co → Status", "Ignored: reason", "Already undone.", "This was an application", "Show more".
- Review actions: "Accept proposal", "Edit and apply", "Attach to application", "Create application", "Dismiss". The "AI suggestion" heading and a "{n} reviews have AI suggestions (shown first)" line also appear (ReviewQueue.tsx:165-215).
- Review reason strings, for example "The email could match more than one application." (ReviewQueue.tsx:15-29).

## 2. Visual design system (styles.css, 805 lines)
- **No design tokens.** There are no CSS custom properties at all; `:root` only sets color, background and font (1-7).
- **Palette.** 35 distinct hex values across 84 uses, plus one alpha shadow `#0002`. No tokens.
  - Neutral green-grey: border `#d4ddd7` (13 uses), `#b9c7be`, `#e3e9e5`, `#f3f6f3`, `#f9faf8`, `#eef2ef`; text `#1b2923`, `#14231c`, `#52625a`, `#5e6b64`, `#3b4a43`.
  - Cool blue-grey, from a second palette: `#243047` (body text), `#f4f6fa` (page background), `#f7f9fc`, `#59667c`, `#65738a`, `#dce2ec`.
  - Brand green: `#276146`, `#1f4f39`, `#348060`, `#82a993`, `#246747`, `#eaf6ef`.
  - Brand blue: `#345caa`.
  - Danger: `#7a1f1f`, `#fbeeee`, `#e9c3c3`.
  - Status chips: `#edf2fb`/`#285797`, `#fbf0f2`/`#884251`, `#f2eef9`/`#6a4b97`.
- **Rebrand by override.** Lines 773-777 repaint the primary button, wordmark, selected tab, AI marker and detail arrow from green `#276146` to blue `#345caa`. The green originals remain at 229-248, 575 and 710-714. Focus rings (260) and links (242) are still green, so green and blue are mixed.
- **Type.** The font is "Avenir Next", Avenir, "Segoe UI", sans-serif (4). That is Apple-first with no web font, so it renders differently on Windows and Linux. Sizes are all rem one-offs: 0.72, 0.8, 0.85, 0.88, 0.9, 0.92, 0.96, 1.1, 1.5 and 1.8. Only h1 (1.8rem), h2 (1.1rem) and h3 are styled. Grid body text is 0.88rem and header text 0.8rem, which is small for a data-dense sheet.
- **Spacing.** One-off values: 4, 6, 7, 8, 9, 10, 12, 14, 16, 18, 20, 24, 28, 32, 36, 48 px. There is no scale.
- **Radius.** 4px on 8 uses; 6px on status chips (508); 8px on tabs (701). The grid scroll wrapper has no radius.
- **Shadow.** Three ad hoc shadows: 0 2px 8px, 0 4px 12px and -4px 0 18px, all `#0002` (589, 648, 662).
- **Focus.** `:focus-visible` is defined only for button, input and select, as a 2px `#348060` outline (259-264). Links, the grid scroll region (tabIndex 0) and tabpanels (tabIndex 0) get the browser default. The focused cell has no visible active-cell treatment like a spreadsheet's selected-cell box.
- **Contrast problems:**
  - `.sheet-ai-marker` is `opacity: 0.5`, 10px, blue on white (776, 567-578). That falls well below 3:1 for a non-text indicator, and the target is tiny.
  - The status chips use `#edf2fb`/`#285797`. `applied` and `oa_received` share the default blue chip, and `withdrawn` shares it too. Only rejected, interviewing and offer are differentiated (508-517).
  - `#65738a` on white is roughly 4.6:1, marginal. `.sheet-caption` is 0.9rem.
- **Dated or default look.** Native-looking buttons with 4px radius, native `<select>` and `<input>`, a heavy bordered 1440px column with side borders (26-33), a 76px header, and an "AT" tile as the logo. It reads as a generic form app, not a spreadsheet: no sticky header or first column, no row numbers, no cell borders, no selection model, no density control. Row padding is 16px 12px (502), so rows are tall (a sheet usually has about 28-32px).
- **Rule ordering.** Late appended overrides and a second `@media` for the same widths (480px at 752 and 800; 760px at 396 and 778) make cascade order fragile.

## 3. Pain points from code
- **Toolbar and navigation.**
  - "Activity" is an ambiguous name for a toggle that reveals a tab strip. The strip appears only after the click, is then sandwiched between Settings, the plan banner and the grid, and Activity forces `setTab("applications")` (157).
  - The review count lives only on the Activity label, which is the only signal that review items exist. A new user will not know that "Needs a look" or "Unparsed mail" exist.
  - There are four stacked layers above the grid (toolbar, queue caption, settings panel, plan banner, then the tab bar), with no hierarchy.
- **Jargon.** "Unparsed mail", "Needs a look", "Plan first", "Plan report", "Reasons" (raw keys printed via `{reason}: {count}`, PlanBanner.tsx:135), "OA received", "Cycle", "Attach", "Merge duplicate", "Reconsider" (the button reads "This was an application"), "UTC", "Google Testing mode", and "Key saved (not yet verified by a provider call)".
- **Raw copy leaks:**
  - The plan "Actions" counts print the action key capitalized.
  - Ignored AI changes print the reason with underscores replaced (AiChangesTab.tsx:19).
- **AI markers.**
  - The marker is a 10px corner triangle on a cell (567-578) with a hover/focus popover showing only a date, "Open email" and "Undo". It never says "AI" visibly, only via aria-label. It carries no before/after value, no confidence and no source subject.
  - The marker disappears when a cell is edited or no longer matches (aiMarkers.ts:20-22).
  - The popover is `white-space: nowrap` and opens on hover, so on mobile the tap target is tiny.
- **Hidden actions.**
  - Delete, merge and history are all behind a 'more' icon (a bare "⋯" character).
  - The company cell carries both an edit button and an "↗" detail button, with the arrow drawn via CSS `::after` (626-628).
  - Sync now is only reachable by opening Settings.
- **Modal and panel overload.**
  - Detail is a full-page swap. History and Merge are a 520px modal drawer opened from the row menu, and the same ApplicationDetail also appears inside it.
  - Delete and turn-off-tracking use native `window.confirm`. Rows have no undo toast.
- **Keyboard.** Cell Enter, Esc and Tab plus tab-arrows are good. Missing:
  - Arrow-key cell navigation. Tab is hijacked to move between cells (EditableCell.tsx:176-182), which breaks normal tabbing out of the grid.
  - Shortcuts, bulk select, and a visible active cell.
  - Status is edited via a select that needs Enter first. There is no "click to edit", and no hint text such as "Press Enter to edit".
- **Status meaning.** Status is a plain text chip with no icon or legend. `null` status shows "Unknown". AI-created rows and rule-created rows look identical, and nothing distinguishes "needs review" rows in the grid; the review count lives in a separate tab.
- **Narrow width:**
  - At 560px and below the grid hides the Cycle column entirely (790-791), so the user cannot see or edit cycle on a phone.
  - Table `min-width` is 640px (487), so small screens scroll horizontally until the 560px rule.
  - Filters collapse to a 2-column grid.
  - The header wraps.
  - The drawer is full width.
  - Row padding stays tall.
- **Sorting.** Header buttons show a text arrow via `::after`. Sort is client-side only, default `updated_at`, which is not a visible column (Sheet.tsx:39).
- **Empty state.** The empty state is a single muted line with no call to action (for example, "Connect Gmail" is not suggested when there are no rows).

## 4. Data model for mockups
**Application row** (api/types.ts:63-75):
```
application_id: string (uuid hex)
company: string|null            // max 200
role: string|null               // max 200
role_type: "internship"|"co_op"|"full_time_new_grad"|"unknown"|null
season: "summer"|"fall"|"spring"|"winter"|null
year: number|null
status: "applied"|"oa_received"|"interviewing"|"offer"|"rejected"|"withdrawn"|null
application_date: "YYYY-MM-DD"|null
created_at, updated_at: ISO string
version: int
```
- **Status** labels: Applied, OA received, Interviewing, Offer, Rejected, Withdrawn (applications/labels.ts:24-31).
- **Cycle** is derived from season plus year. Season and year are independently nullable, and `formatCycle` gives "Summer 2027", "Summer (year unknown)", "2027 (season unknown)" or "Unknown" (labels.ts:43-54). It is never inferred from the email date (PRD §4).
- **Source:** manual rows have none. Email-sourced rows link through `source_url` on AI changes, events and reviews.

**Application event** (history; types.ts:77-88):
- `event_type`: created | updated | deleted | attached | merged.
- `origin`: user | rules | ai.
- `changes`: `{field: {before, after}}`.
- Optional: `source_message_id`, `thread_id`, `merged_application_id`, `merge_resolutions`.

**AI change** (types.ts:90-100):
```
message_id, received_at,
action: "created"|"updated"|"ignored",
reason: string  // ignored uses "not_application:<why>" or "filtered:<why>"
application_id|null,
changes: {field: {before, after}},
subject, sender, source_url, undone_at|null
```
- It is undoable unless `undone_at` is set.
- Undo can fail with `changed_since`, shown as "This cell changed after the AI set it." or "This row changed after the AI added it."
- Ignored items offer "This was an application".

**Review item** (types.ts:128-148):
```
message_id, review_version,
reason: ambiguous_application | unknown_stage | conflicting_stages | older_evidence |
        status_regression | cycle_conflict | forwarded_message | conflicting_roles |
        subject_only_event | conflicting_requisitions | nonaffirmative_event |
        unparseable_message | missing_application | ai_proposal
subject, sender, evidence (quoted text), received_at, thread_id, source_url,
application_id|null,
proposed_status|null, proposed_season|null, proposed_year|null,
ai_proposal?: {company, role, employment_type, season, year, status, requisition_id,
               kind: application_update|job_alert|recruiter_outreach|newsletter_or_event|other,
               evidence: {field: quote}},
rule_reason, ai_note: ai_unavailable|ai_budget_exhausted|ai_key_invalid, ai_provider
```
- Resolutions: accept, edit, attach, create, reject (types.ts:177-182).

**Other mock data:**
- Auto-apply mode: off | plan | on.
- Plan report: `{analyzed, waiting, counts:{create,update,ignore,needs_look}, reasons:{...}, sample:[PlanLine]}`. A plan line has company, role, status, season, year, action, reason, subject, sender and source_url.
- AI queue: `{waiting, requests_today, daily_limit, provider_ready}`.
- Sync run: mode import | incremental | rescan; status pending | running | completed | partial | failed | reconnect_required; `processed_count`, `last_success_at`.
- AI providers: Gemini, OpenAI and Anthropic offered, with a key hint ("key ends in …") and `key_status` ok | invalid.

## Top recommendations
1. Introduce tokens: one neutral ramp, one accent, four status colors, a 4px spacing scale, and a type scale. Remove the green-to-blue override block (773-777).
2. Promote a persistent top bar with sync status, "Sync now", and a review badge. Replace the "Activity" toggle with real top-level tabs.
3. Add Role type, Applied date and Updated columns, or a column chooser. Use compact row density. Add a legend and distinct chips for all six statuses.
4. Make the AI marker a visible labeled glyph with before/after in the popover, and a larger tap target.
5. Fix focus styles for links, regions and the active cell. Restore the Cycle column on mobile as a stacked cell.
