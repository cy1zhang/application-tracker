Implemented all 14 fixes in `frontend/src`. No dependencies added; no commits or branch changes made. All four required commands passed on Node 22.23.3.

**Visual verification remains incomplete:** browser tools required unavailable approval, local Chrome exited at launch, and the computer-use host was unavailable. Responsive CSS checks passed, but they do not establish visual correctness or absence of page overflow at 1440px and 375px.

Paths below are relative to `frontend/src`. The shared full-run result for every item is `Tests  231 passed (231)`.

1. **FIXED** — Editable cell names include the action, current value, and row context. Files: `sheet/EditableCell.tsx` and its test. Regression: `cell names include the edit action, current value and row context`.

2. **FIXED** — History/Merge drawers are named modal dialogs; existing focus-trap, Escape, and focus-restoration tests pass. Files: `sheet/RowMenu.tsx` and its test. Regressions: `test_history_opens_drawer`, `test_merge_opens_existing_form`, and existing keyboard tests. Updated assertions previously requiring `complementary`.

3. **FIXED** — AI popovers use controlled visibility, dismiss with Escape, and expose `aria-expanded` and `aria-controls`. Files: `sheet/SheetGrid.tsx`, `styles.css`, `sheet/aiMarkers.test.tsx`. Regression: `Escape dismisses the AI popover while the marker stays focused`.

4. **FIXED** — Inline inputs/selects fill their available cell width. Files: `styles.css`, `sheet/SheetGrid.tsx`, `sheet/layout.test.tsx`. Regression: `inline text and status editors fill their cells at %ipx`, covering 1440 and 375.

5. **FIXED** — Cycle controls can shrink and wrap within their cell. Files: `styles.css`, `sheet/layout.test.tsx`. Regression: `cycle editors can wrap and shrink within a narrow cell`.

6. **FIXED** — Below 560px, Cycle is hidden and column widths reserve space for Status; the grid’s fixed minimum width is removed. Files: `styles.css`, `sheet/layout.test.tsx`. Regression: `phone grid fits its container and reserves room for Status by hiding Cycle`. Actual overflow still needs browser verification.

7. **FIXED** — Company and Role occupy a spacious first row, with five smaller fields beneath; phones use one column. Files: `styles.css`, `sheet/layout.test.tsx`. Regression: `application form gives text fields room at %ipx`.

8. **FIXED** — Labels consistently use “New application” and “Needs a look.” Files: `sheet/Sheet.tsx`, `reviews/ReviewQueue.tsx`, and affected Sheet, RowMenu, and App tests. Regression: `new application action opens a consistently named form`; existing assertions encoding the old wording were updated.

9. **FIXED** — Application counts appear only on Applications; review tabs omit the redundant back button. Files: `sheet/Sheet.tsx`, `reviews/ReviewQueue.tsx`, `sheet/Sheet.test.tsx`. Regression: `%s omits the application caption and redundant back link`, covering all three activity tabs.

10. **FIXED** — Activity displays the combined pending-review count with an accessible label. Files: `sheet/Sheet.tsx` and affected Sheet, App, RowMenu, AiChangesTab, and aiMarkers tests. Regression: `activity exposes the total pending review count before opening tabs`.

11. **FIXED** — Settings has a visible heading and explains automatic tracking and prior plan approval. Files: `sheet/SettingsPanel.tsx`, `sheet/Sheet.test.tsx`. Regression: `settings has a heading and explains plan approval before automatic tracking`.

12. **FIXED** — Settings offers confirmed shutdown in both `on` and `plan` modes through the existing client function, with failure/retry handling. Files: `sheet/SettingsPanel.tsx`, `sheet/PlanBanner.test.tsx`. Regressions: `turning off %s tracking requires confirmation and updates the visible mode` and `failed turn off keeps automatic tracking enabled and offers retry`.

13. **FIXED** — Unknown Gmail status shows the error and Retry without claiming disconnection. Files: `gmail/GmailConnection.tsx` and its test. Strengthened regression: `API errors leave the manual tracker available`.

14. **FIXED** — Application dates use parsed calendar parts and locale formatting. Files: `applications/ApplicationDetail.tsx` and its test. Regression: `application date uses the local calendar day rather than UTC parsing`. Detail tests also passed under Los Angeles and Tokyo time zones.

`npm test`, `npm run lint`, `npm run typecheck`, and `npm run build` all exited successfully. Exact final nonblank line of the full test run:

```text
   Duration  12.01s (transform 1.64s, setup 6.29s, import 3.54s, tests 28.84s, environment 35.04s)
```

Noticed but unchanged: AI changes already had no back link. No unrelated cleanup was performed.

