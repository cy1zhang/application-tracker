All four checks passed with Node **22.23.3** and your exact PATH prefix. All changed files are under `frontend/src`.

1. **FIXED — ApplicationList:** Deleted `applications/ApplicationList.tsx`; removed its exclusive sorting/count helpers and tests from `applications/filtering.ts` and `filtering.test.ts`. Sheet’s filtering, sorting, and shared labels remain. Added `cleanup.test.ts` regression: **“omits the retired application list and its exclusive helpers.”**

2. **FIXED — Browser Ollama:** Removed the prop, branch, and local state from `reviews/ReviewQueue.tsx`, updated its tests and both `sheet/Sheet.tsx` callers. Deleted `LocalOllamaPanel.tsx`, `localOllama.ts`, and their tests. Removed exclusive functions/types/tests from `api/client.ts`, `types.ts`, and `client.test.ts`. Regressions: **“has no browser Ollama entry point”** and **“omits browser Ollama modules and their exclusive API functions.”** Obsolete Ollama tests were deleted.

3. **FIXED — CSS:** Removed search-verified unused `.tracker-nav`, `.summary`, `.table-wrap`, and `.local-ollama` selectors from `styles.css`, preserving shared rules and `.danger-zone`. Regression in `cleanup.test.ts`: **“omits retired screen selectors while preserving danger-zone styles.”**

4. **FIXED — Role filtering:** Removed the unused role-type filter from `applications/filtering.ts` and simplified Sheet’s initialization. Updated `filtering.test.ts`, replacing **“defaults to internships only”** with **“default filters include every role type without a role-type override.”** Sheet continues showing all role types.

All new regressions failed before the fixes and passed afterward. Full suite: **195 passed across 23 files**. Lint, typecheck, build, and `git diff --check` passed. Exact final nonblank test-output line:

```text
   Duration  14.33s (transform 2.18s, setup 7.71s, import 4.54s, tests 31.93s, environment 46.12s)
```

No additional issues identified. Backend, `settings/DeleteAccount.tsx`, and dependencies were untouched. No commits or branch changes.

