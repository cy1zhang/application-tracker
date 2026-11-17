All four fixes are implemented. Their regressions pass, but the full-suite pass requirement is blocked by sandbox restrictions.

1. **FIXED — Deletion guard.** Plan transactions now reject accounts with `deletion_state`; workers stop without retrying or re-enqueueing. Changed `backend/app/repositories/dynamodb_email.py` and `backend/tests/test_plan_apply.py`. Regression: `test_apply_page_deletion_before_transaction_stops_without_writes`, covering create, update, ignore, and review writes.

2. **FIXED — Undo after merge.** Undo returns the existing `409 changed_since` conflict when the resolved application ID differs from the original event’s ID, preserving the retained application. Changed `backend/app/services/ai_undo.py` and `backend/tests/test_ai_changes_api.py`. Regression: `test_undo_update_409_after_duplicate_merged_into_retained_application`.

3. **FIXED — Resolved backfill queue.** Resolved items are excluded from queue eligibility and atomically rejected by `save_plan`. Changed `backend/app/repositories/dynamodb_email.py` and `backend/tests/test_ai_plan_api.py`. Regressions: `test_resolved_backfilled_review_does_not_block_plan_apply` and `test_save_plan_rejects_resolved_backfilled_review`, each covering reject and attach.

4. **FIXED — Deletion deadlines.** Empty deletion pages and every verification page now check the deadline and use the existing continuation mechanism. Changed `backend/app/services/account_deletion.py` and `backend/tests/test_account_deletion.py`. Regression: `test_oauth_empty_scan_page_deadline_returns_continue_then_resumes`. Updated existing `test_deadline_returns_continue_with_progress_then_finishes`, whose always-expired deadline relied on buggy behavior, to provide fresh invocation budgets.

Ran the exact requested binaries from `backend/`. Full pytest’s exact final line:

```text
7 failed, 1285 passed, 1 warning, 10 errors in 465.99s (0:07:45)
```

Final Ruff output: `All checks passed!`

Unchanged findings: all seven failures in `test_answer_key_score.py` and ten setup errors in `test_local_tools_auth.py` stem from loopback HTTP-server binds denied with `PermissionError: [Errno 1] Operation not permitted`. The suite also reported a Mangum event-loop deprecation warning. No commits or branch/history changes were made.