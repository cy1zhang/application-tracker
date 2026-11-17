All five items are **FIXED**. Changes are uncommitted for the orchestrator; nothing was deployed and no Git history or branches were changed.

1. **FIXED — API alarm.** Added `ApiErrorsAlarm` with the worker alarms’ thresholds and conditional notifications. Files: `infra/template.yaml`, `backend/tests/test_infra_operations.py`. Extended `test_functions_have_error_alarms`, whose expectations previously omitted the API. Full deploy-test final line: `OK`.

2. **FIXED — CI audit isolation.** Moved `npm audit` into an independent, visibly failing job. Files: `.github/workflows/ci.yml`, new `backend/tests/test_ci.py`. Regression: `test_frontend_audit_cannot_skip_correctness_checks`. Full deploy-test final line: `OK`.

3. **FIXED — Node enforcement.** Added `frontend/.npmrc`, documented `nvm use` before installation, and added the troubleshooting note. Files: `.npmrc`, `docs/DEVELOPMENT.md`, `scripts/test_deploy.py`. Regressions: `test_npm_rejects_unsupported_node_engine_offline`, `test_local_setup_selects_node_before_npm_ci`. Full deploy-test final line: `OK`.

4. **FIXED — Local setup docs.** Added the stale-`.env` warning and replaced obsolete Ollama instructions with a historical note. Files: `docs/DEVELOPMENT.md`, `scripts/test_deploy.py`. Regression: `test_stale_env_and_removed_ollama_control_are_documented`. Full deploy-test final line: `OK`.

5. **FIXED — Documentation drift.** Updated README, only the Project status section of AGENTS, deletion guidance, and the automatic queue’s local-worker dependency. Files: `README.md`, `AGENTS.md`, `docs/VERIFICATION.md`, `docs/TECHNICAL_DESIGN.md`, `scripts/test_deploy.py`. Regressions: `test_current_docs_disclose_worker_dependency_and_provider_boundary`, `test_verification_guide_documents_delete_row`. Full deploy-test final line: `OK`.

Validation:

- SAM lint passed without network access.
- `python3 scripts/test_deploy.py -q`: `Ran 19 tests in 18.546s`; final line `OK`.
- Infrastructure/CI tests: `13 passed in 2.43s`.
- Backend lint and `git diff --check` passed.
- Full backend run ended exactly: `7 failed, 1273 passed, 1 warning, 10 errors in 315.15s (0:05:15)`.

Unchanged issues: all 17 backend failures/errors were sandbox-denied local HTTP-server binds in these existing tests:

- `test_answer_key_score.py`: `test_ollama_provider_uses_cache_on_second_call`, `test_ollama_cache_is_private`, `test_ollama_errors_become_provider_error_and_needs_look` (2 cases), `test_ollama_corrupt_cache_entry_is_refetched` (3 cases).
- `test_local_tools_auth.py`: `test_login_rejects_mismatched_state`, `test_login_stores_refresh_token`, `test_access_token_refreshes_and_caches`, `test_access_token_raises_login_required_on_invalid_grant`, `test_access_token_raises_login_required_without_stored_token`, `test_login_reports_cancelled_callback_without_leaking` (3 cases), `test_login_ignores_stray_requests_before_callback`, `test_login_times_out_without_callback`.

The existing asyncio deprecation warning and known npm audit findings remain. Frontend correctness checks were not run locally because this worktree has Node 23 and no installed frontend dependencies. No existing test asserted the buggy behavior; the alarm test had incomplete coverage.

