All eight findings are **FIXED**, with regressions verified failing before the fixes and passing afterward. The full-suite requirement remains blocked by sandbox socket restrictions.

Paths below are relative to `backend/`.

1. **FIXED — Conflicting requisitions.** Name fallback now returns an ambiguous match when an explicit requisition conflicts with a candidate’s known ID. Rejected-application timing safeguards remain intact. Files: `app/services/application_matching.py`, `app/services/auto_apply.py`, `tests/test_application_matching.py`, `tests/test_auto_apply.py`. Regression: `test_assessment_with_conflicting_requisition_needs_look`. Three existing review-reason assertions now expect `ambiguous_match`.

2. **FIXED — Conflicting cycle on an exact requisition.** The decision now routes to review instead of creating a duplicate. Files: `app/services/auto_apply.py`, `tests/test_auto_apply.py`. Updated the existing buggy-behavior test to `test_requisition_match_with_conflicting_cycle_needs_look`.

3. **FIXED — Short evidence quotes.** Negation, hedging, and conditional checks now inspect the containing source sentence, preserving accepted courtesy wording. Files: `app/services/ai_extraction.py`, `tests/test_ai_extraction.py`, `tests/test_ai_pipeline.py`. Regression: `test_short_status_quote_cannot_bypass_source_sentence_guards`. Updated the existing integration assertion that retained a hedged status.

4. **FIXED — Hosted reconciliation kind.** Automatic updates require `application_update`; other or missing kinds remain proposals for review. Files: `app/services/ai_reconcile.py`, `tests/test_ai_reconcile.py`. Regression: `test_non_application_kind_cannot_advance_linked_application`. The positive-test helper now supplies the required kind.

5. **FIXED — Ambiguous year ranges.** Year evidence uses the deterministic parser’s range-aware cycle rule against source text, including shortened quotes. Files: `app/services/ai_extraction.py`, `app/services/email_rules.py`, `tests/test_ai_extraction.py`. Regression: `test_year_range_cannot_validate_an_inferred_single_year`.

6. **FIXED — MIME charset.** Each part uses its declared charset, with UTF-8 replacement decoding as the fallback for unknown or invalid charsets. Files: `app/services/gmail_message.py`, `tests/test_gmail_message.py`. Regression: `test_each_mime_part_uses_its_declared_charset`.

7. **FIXED — Provider HTTP 403 classification.** Unexplained permission failures become `provider_unavailable`; explicit credential failures remain `invalid_key`. Response bodies are not logged. Files: `app/services/ai_providers/__init__.py`, `app/services/ai_providers/gemini_adapter.py`, `tests/test_ai_providers.py`. Regression: `test_gemini_service_disabled_403_is_unavailable`. Updated the existing blanket-403 expectation.

8. **FIXED — Stale sync-page candidates.** Candidates refresh after committed updates, preserving owner isolation and version guards. Files: `app/services/sync_worker.py`, `tests/test_sync_worker.py`. Regression: `test_same_page_updates_refresh_application_version`, which verifies two updates reach version 3 without redelivery.

Final verification, using the exact requested binaries:

- `.venv/bin/ruff check .` — `All checks passed!`
- `.venv/bin/python -m evaluation.run --check` — exit **0**.
- `.venv/bin/python -m pytest -q` — exit **1**. Exact final line:

```text
7 failed, 1307 passed, 1 warning, 10 errors in 401.14s (0:06:41)
```

All seven failures in `test_answer_key_score.py` and ten setup errors in `test_local_tools_auth.py` are unchanged tests denied local HTTP-server binding: `PermissionError: [Errno 1] Operation not permitted`. Complete names and tracebacks are in the [final test log](/private/tmp/pipeline-final-pytest.log).

Left unchanged: those socket-dependent tests, the Mangum deprecation warning, and existing evaluation-label disagreements. The account-concurrency test failed in the initial run but passed both its focused rerun and final suite run. No commits or branch changes were made.