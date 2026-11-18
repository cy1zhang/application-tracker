# Codex read-only reviews, 2026-11-17 (asus)

## Branch review: `codex exec review --base codex/tracker-refresh` at aa15197

The 176 focused backend tests passed, but additional synthetic checks reproduced both hosted-drain lifecycle races. The responsive layout also introduces a keyboard-navigation regression.

Full review comments:

- [P2] Guard hosted results with the AI settings version — backend/app/services/ai_queue_drain.py:179-182
  If the owner disables AI, deletes the key, or replaces it during `provider.extract()`, this submission still saves and executes the old result. `AiQueueService.submit()` checks Gmail generation and automatic-tracking mode, but not hosted AI settings. A synthetic reproduction disabled AI during the call and still created an application. Carry `runtime.settings_version` through conditional plan/application writes so stale results are discarded, matching the existing sync-time behavior.

- [P2] Bind queue reservations to the prepared Gmail generation — backend/app/repositories/dynamodb_ai.py:175-180
  If Gmail is reconnected after `prepare()` fetches the message but before reservation, this guard accepts the new connection's token and sends the stale prompt to the provider. Submission later detects the generation change, but the email has already been transmitted and budget consumed. Pass `prepared.generation` into the reservation and condition it on the stored generation, as required by the external-call check in [the technical design](docs/TECHNICAL_DESIGN.md#L83).

- [P2] Skip hidden Cycle cells during keyboard navigation — frontend/src/styles.css:790-791
  At widths of 560px or less, hiding Cycle breaks the grid's custom Tab navigation: `EditableCell.focusAdjacent()` still selects its hidden button when tabbing from Role or Shift-tabbing from Status. Focusing that button has no effect, but the handler prevents normal Tab navigation and saves the editor without restoring focus. Exclude hidden cells from the navigation sequence when applying this responsive layout.

## Fix review: `codex exec review --commit 5c72e63`

No actionable regressions were identified. The Gmail-generation and AI-settings guards are propagated consistently, and all 47 targeted budget and queue-drain tests passed.
