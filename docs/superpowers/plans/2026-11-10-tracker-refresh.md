# Tracker refresh implementation plan

**Goal:** Fix overflow, simplify the tracker, and update recruiting records from email evidence.
**Architecture:** Retain React/FastAPI/DynamoDB and authenticated mutation/audit APIs. Reuse Gemini extraction and evidence validation. No raw email or credentials in Git or logs.
**Spec:** Owner request and screenshots, November 10, 2026.

## Decisions
- Remove Type column and role-type filter; retain stored values and detail editing. Reason: redundant unknowns. Cost: filter may need restoring.
- Move maintenance navigation behind Activity; default to Applications. Retain review and undo. Reason: user rejects persistent bottom tabs. Cost: one extra action for maintenance.
- White/slate palette, blue accent, restrained typography, bounded wrapping columns; keep inline editing. Cost: owner may prefer another palette.
- Owner authorizes Gemini and live tracker updates. Do not infer dates or collapse distinct requisitions/cycles.
- Gmail reconnect and Gemini key require owner input. AWS authentication has expired. No merge to main without owner approval.

## UI
- [x] Baseline frontend suite: 233 passed on pinned Node 22.23.3; default Node 23 failed in undici before tests.
- [x] Regression coverage for removed Type and hidden maintenance navigation.
- [x] Implement responsive grid and Activity control; long synthetic content: page width exactly 1440/1440 desktop and 390/390 mobile; internal table scroll 740px.
- [x] Frontend suite (233), lint and typecheck pass; production build verified during publication.
- Read-only reviewer found an inaccessible applications panel label when Activity was closed. Added failing accessible-name assertion, fixed with persistent heading ID, reran all 233 tests green.

## Gemini and reconciliation
- [ ] Inspect current provider/sync paths and credentials.
- [ ] Configure Gemini model in development after AWS authentication; synthetic check after owner saves key.
- [ ] Read recruiting mail and pending reviews; reconcile through version-guarded APIs with source provenance.
- [ ] Verify outcomes and record aggregate counts only.

## Publication
- [ ] Required CI checks and scoped code review.
- [ ] Deploy development and verify hosted UI/health when credentials permit.
- [ ] Commit evidence and update handoff. Leave main unmerged.

## Verification
- Backend: Ruff, 1,284 tests (one existing asyncio deprecation warning), synthetic gates passed.
- Infrastructure: SAM lint and 14 deployment tests passed.
- Owner reconnected Gmail and renewed AWS authentication. Gemini key explicitly deferred by owner.
- Removed com.applicationtracker.worker LaunchAgent at owner request; verified plist absent and service unloaded. Ollama app/models retained.
- Live email operations use the authenticated Cognito owner, reviewed exact quotes, and existing repository transaction/version/ordering guards. Mechanical cue false negatives are individually reviewed, not loosened globally. Raw inputs stay in a mode-0700 temporary directory and are removed after reconciliation.
