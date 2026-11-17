All nine items are **FIXED**. Changes are uncommitted, confined to `frontend/src`, and add no dependencies.

1. **FIXED — Review edit snapshot.** Captures values and version when editing starts, preventing a deferred reload from changing the patch baseline. Files: `reviews/ReviewQueue.tsx`, `reviews/ReviewQueue.test.tsx`. Regression: “edit keeps its original snapshot when a deferred reload finishes”.

2. **FIXED — Saving state.** Disables editors with `aria-busy` and ignores Escape while saving. Files: `sheet/EditableCell.tsx`, `sheet/EditableCell.test.tsx`. Regression: “disables the busy editor and ignores Escape until Enter save settles”.

3. **FIXED — Serialized row saves.** Queues PATCHes per application and uses the preceding response’s version. Failed saves retain their draft and error. Files: `sheet/SheetGrid.tsx`, `sheet/EditableCell.tsx`, `sheet/EditableCell.test.tsx`, `sheet/Sheet.test.tsx`. Regressions: “serializes Company and Role saves using the first response version”; “keeps the draft and error open after a %i save failure” for 409/422/503.

4. **FIXED — Text limits.** Company and Role editors enforce `maxLength=200`; failed saves preserve drafts. Files: `sheet/EditableCell.tsx`, `sheet/EditableCell.test.tsx`. Regressions: “inline text cell %i limits pasted input to 200 characters” for both fields, plus the failure tests above.

5. **FIXED — Sync refresh.** Adds an optional completion callback through SettingsPanel to Sheet, refreshing applications, reviews, and AI changes. Files: `gmail/GmailConnection.tsx`, `sheet/SettingsPanel.tsx`, `sheet/Sheet.tsx`, `App.test.tsx`. Regression: “sync finishing as %s refreshes applications, review counts and AI changes through Settings”, covering all four finished states.

6. **FIXED — Plan polling and retry.** Polls every 15 seconds while waiting, cleans up on unmount, and exposes Retry after load failure. Files: `sheet/PlanBanner.tsx`, `sheet/PlanBanner.test.tsx`. Regressions: “polls a waiting plan until Apply is available and stops after completion”; “stops polling a waiting plan on unmount”; “retries a failed first plan report load”.

7. **FIXED — AI feed refresh and retry.** Refreshes on tab entry and provides Retry. Files: `sheet/Sheet.tsx`, `sheet/AiChangesTab.tsx`, `sheet/AiChangesTab.test.tsx`. Regressions: “refreshes AI changes on each tab entry”; “retries a failed AI changes load from the tab”.

8. **FIXED — Review loading.** Shows loading instead of zero pending or an empty queue until the initial request settles. Files: `App.tsx`, `sheet/Sheet.tsx`, `App.test.tsx`. Regression: “Needs a look shows loading until the initial reviews request settles”.

9. **FIXED — Key wording.** Replaces “working” with “Key saved (not yet verified by a provider call)”. Files: `settings/AiSettings.tsx`, `settings/AiSettings.test.tsx`. Regression: “saves the key then clears it from the form”.

Existing tests that assumed editors closed after conflicts or claimed keys were working were updated. The Undo test fixture now accommodates the additional tab-entry refresh. No unrelated issues were identified.

All four required commands passed under Node **v22.23.3**: `npm test`, `npm run lint`, `npm run typecheck`, and `npm run build`. `git diff --check` also passed.

Full test result and exact final nonempty output line:

```text
      Tests  213 passed (213)
   Duration  29.84s (transform 2.80s, setup 17.31s, import 6.81s, tests 73.57s, environment 84.80s)
```

