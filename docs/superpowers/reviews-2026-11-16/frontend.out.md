Found **14 actionable issues**. No P0 findings. This was a read-only code/test review; I did not run tests or browser checks, and changed no files.

1. **P1 — Ambiguous mail becomes invisible after removing Ollama.** [sheet/Sheet.tsx:177](/Users/alexz/Projects/application-tracker/frontend/src/sheet/Sheet.tsx:177)  
   With automatic mode `on` or `plan`, non-applied messages enter `pending_ai` instead of the review queue ([backend routing:71](/Users/alexz/Projects/application-tracker/backend/app/services/email_processing.py:71)). Both review tabs disable the only panel that consumes that queue. With the worker removed, messages appear in neither Applications nor Needs a look; saving a cloud-provider key does not change this routing. **Fix:** provide a visible pending queue with manual resolution, or connect it to cloud processing. **Confidence: high.**

2. **P1 — Review edits can overwrite newer fields without a 409.** [reviews/ReviewQueue.tsx:147](/Users/alexz/Projects/application-tracker/frontend/src/reviews/ReviewQueue.tsx:147)  
   Open “Edit and apply” while the tab-opening reload is pending. The form retains its original values, but the completed reload supplies a newer `application` to `edit()`. Saving compares old form values against the newer record and submits its newer version—potentially reverting a concurrently changed status the user never edited. **Fix:** capture the application snapshot/version when editing starts and build the patch against that snapshot. Add a deferred-reload regression test. **Confidence: high.**

3. **P1 — Changes typed during an inline save are silently discarded.** [sheet/EditableCell.tsx:99](/Users/alexz/Projects/application-tracker/frontend/src/sheet/EditableCell.tsx:99)  
   Press Enter to save, then keep typing before PATCH completes. The editor remains enabled; additional saves return because `saving.current` is true. The first response closes the editor and drops subsequent input. Escape also appears to cancel an already-dispatched write. **Fix:** expose saving state and disable the editor until completion, or explicitly queue subsequent edits. **Confidence: high.**

4. **P1 — “Sync complete” leaves applications and reviews stale.** [gmail/GmailConnection.tsx:27](/Users/alexz/Projects/application-tracker/frontend/src/gmail/GmailConnection.tsx:27)  
   Sync polling updates only `run`. A completed import can show success while Applications still shows its pre-import rows and review counts remain unchanged. Closing Settings does not reload them. **Fix:** notify the parent when a run completes or partially completes, then invalidate applications, reviews, and AI changes. Test this through `App`, rather than only the connection component. **Confidence: high.**

5. **P1 — Plan-first tracking gets stuck on its initial waiting count.** [sheet/PlanBanner.tsx:25](/Users/alexz/Projects/application-tracker/frontend/src/sheet/PlanBanner.tsx:25)  
   If the initial report has `waiting > 0`, Apply is hidden. The report loads only when `mode` changes; completing analysis does not refresh it. Opening “Review plan” does not fetch again, so Apply remains unavailable until remount/reload. An initial report failure similarly has no retry. **Fix:** poll while waiting and provide a refresh/retry action. **Confidence: high.**

6. **P2 — Rapid edits to different cells conflict with the user’s own save.** [sheet/EditableCell.tsx:60](/Users/alexz/Projects/application-tracker/frontend/src/sheet/EditableCell.tsx:60)  
   Edit Company, Tab to Role, and save Role before Company’s PATCH/reload finishes. Both editors capture version N; one succeeds and the other receives 409 and loses its draft. **Fix:** serialize mutations per application, apply returned versions locally, and retain drafts on conflict. Existing tests cover individual cells, not this normal spreadsheet sequence. **Confidence: high.**

7. **P2 — AI changes stay stale and cannot recover from an initial load failure.** [sheet/Sheet.tsx:68](/Users/alexz/Projects/application-tracker/frontend/src/sheet/Sheet.tsx:68)  
   The feed reloads only when `aiRevision` changes after a local AI action. Selecting AI changes does not refresh it. After an initial network failure there is no Retry, and newly processed changes remain absent even after application/review reloads. **Fix:** refresh on tab entry and shared data invalidation; expose Retry. **Confidence: high.**

8. **P2 — Pending review loads are presented as an empty queue.** [App.tsx:20](/Users/alexz/Projects/application-tracker/frontend/src/App.tsx:20)  
   Applications can finish loading before reviews. Opening Needs a look then displays “0 pending” and “No emails need review” while the review request is still running. Tab-entry reloads likewise have no loading indication. **Fix:** track review loading separately and distinguish initial loading, refreshing, and confirmed empty results. **Confidence: high.**

9. **P2 — Newly saved, untested keys are described as “working.”** [settings/AiSettings.tsx:119](/Users/alexz/Projects/application-tracker/frontend/src/settings/AiSettings.tsx:119)  
   Saving a key stores it and initializes `key_status` to `ok`; it makes no provider request. The UI immediately reports “Key status: working,” including for a syntactically accepted but invalid key. **Fix:** say “Saved; no rejection recorded,” or introduce a verified status backed by a successful provider call. **Confidence: high.**

10. **P2 — Drawers trap keyboard focus without modal semantics.** [sheet/RowMenu.tsx:128](/Users/alexz/Projects/application-tracker/frontend/src/sheet/RowMenu.tsx:128)  
    History/Merge behaves modally for Tab navigation, but is exposed as a complementary landmark. Background controls remain available to screen-reader navigation and pointer interaction. **Fix:** use a named dialog with modal semantics and an inert background, or make the drawer consistently nonmodal and remove the focus trap. Existing tests assert the complementary role, preserving this mismatch. **Confidence: high.**

11. **P2 — Cycle editing overlaps neighboring cells on narrow screens.** [styles.css:704](/Users/alexz/Projects/application-tracker/frontend/src/styles.css:704)  
    At the table’s 640px minimum width, Cycle receives 128px before cell padding. Its nonwrapping editor contains a Season select plus an 85px Year input and gap, exceeding the available width and intruding into Status. **Fix:** constrain editors to their cells and wrap or stack the cycle controls. Verify editing at phone width; checking the display-only table misses this state. **Confidence: medium.**

12. **P2 — AI popovers cannot be dismissed with Escape.** [styles.css:621](/Users/alexz/Projects/application-tracker/frontend/src/styles.css:621)  
    Focusing a marked cell reveals the popover through `:focus-within`. Escape cannot close it while retaining focus because visibility has no explicit state or dismissal handler. The marker also advertises a popup without an expanded state or association. **Fix:** implement controlled disclosure, Escape dismissal, and matching ARIA attributes. **Confidence: high.**

13. **P2 — Company edit buttons omit the company from their accessible names.** [sheet/EditableCell.tsx:189](/Users/alexz/Projects/application-tracker/frontend/src/sheet/EditableCell.tsx:189)  
    Every company editor is named exactly “Edit Company”; `aria-label` overrides its visible company text. Across roughly 400 rows, screen-reader button navigation cannot distinguish these controls. **Fix:** include the current company and useful row context in the name, or associate the control with a row header. **Confidence: high.**

14. **P3 — Removed UI remains as unreachable components, branches, CSS, and tests.** [applications/ApplicationList.tsx:42](/Users/alexz/Projects/application-tracker/frontend/src/applications/ApplicationList.tsx:42)  
    `ApplicationList` has no caller and retains the old columns/filter. Both actual `ReviewQueue` callers pass `showOllama={false}`, leaving its Ollama branch and supporting panel unreachable. DeleteAccount is instantiated only with `resumed`, making its initiating form unreachable. Related obsolete styling includes `.tracker-nav`, `.summary`, `.table-wrap`, and `.local-ollama`. **Fix:** remove unreachable frontend branches and their exclusive helpers/tests. Preserve deletion recovery and its shared `.danger-zone` styling, plus dates/type editing in details. **Confidence: high.**

The end-to-end flow is: **Sign in with Google → Applications → Settings → Connect Gmail → Google consent → reopen Settings → Sync now → Activity → Needs a look/Unparsed mail → accept, edit, attach, create, or reject → return to Applications for inline edits or row-menu merge/history → AI changes or cell markers for Undo → Settings for provider/key controls.**

Users are most likely to get stuck after sync reports completion without updated rows, when ambiguous messages disappear into the hidden AI queue, or when a plan never reaches Apply. The separate sign-in and Gmail-consent steps are reachable, but the initially empty tracker gives no direct connection prompt. AI settings’ “working” status adds confidence that the current processing path does not justify.

The tests cover many useful payload and single-action behaviors. The important gaps are deferred requests combined with user interaction: review-form rebasing, continued typing during saves, consecutive same-row edits, and sync-to-dashboard refresh. The “hover shows” marker test actually focuses the marker and checks DOM presence; it does not verify CSS visibility, clipping, Escape behavior, or responsive layout.

Checked and found fine:

- Application/review pagination follows cursors through short and empty pages; there is no first-100-row truncation.
- App-level application/review loads reject older overlapping responses.
- Inline patches retain the version captured when editing starts.
- Detail editing offers explicit 409 recovery; merge conflicts clear choices and request fresh data.
- Row actions handle outside clicks, Escape, and single-menu opening; drawers restore initial/closing focus.
- Tabs support arrow navigation, selected state, and panel associations.
- AI key inputs require consent and clear key text after success or failure.
- Mutations generally wait for server success; I found no unrolled-back optimistic row update.

