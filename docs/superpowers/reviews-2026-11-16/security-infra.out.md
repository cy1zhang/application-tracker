Reviewed checkout `0603249` read-only. No repository files changed. **Three verified P2 findings; no verified P0/P1 issues.**

1. **P2 — Account deletion can repeatedly time out scanning unrelated OAuth states.**  
   [account_deletion.py:162](/Users/alexz/Projects/application-tracker/backend/app/services/account_deletion.py:162), [account_deletion.py:203](/Users/alexz/Projects/application-tracker/backend/app/services/account_deletion.py:203)  
   **Scenario:** The OAuth-state table contains many other owners’ records. Filtered scans return empty pages, so `_delete_keys()` never checks the deadline. The verification scan also has no deadline check. A sufficiently long scan exhausts the 300-second Lambda timeout; subsequent deliveries restart from the beginning, leaving deletion unfinished. An in-memory reproduction completed five scan pages despite an already-expired deadline.  
   **Fix:** Check the budget after every page, including empty pages, and persist scan progress across continuations. Apply the same bound to the verification scan.  
   **Confidence: high.**

2. **P2 — API Lambda timeouts and runtime failures bypass the configured API alarm.**  
   [template.yaml:786](/Users/alexz/Projects/application-tracker/infra/template.yaml:786)  
   **Scenario:** An API request exceeds the 29-second Lambda timeout or the process fails during initialization. The middleware cannot emit `api_unhandled_error`, so `ApiUnhandledErrorAlarm` stays quiet despite failed requests. Unlike the worker functions, `ApiFunction` has no native Lambda `Errors` alarm.  
   **Fix:** Add an `AWS/Lambda Errors` alarm scoped to `ApiFunction`, using the existing notification configuration.  
   **Confidence: high.**

3. **P2 — The known audit failure prevents frontend correctness checks from running in CI.**  
   [ci.yml:62](/Users/alexz/Projects/application-tracker/.github/workflows/ci.yml:62)  
   **Scenario:** `npm audit` exits nonzero for the existing moderate findings. GitHub Actions then skips frontend lint, tests, type-checking, and build—even when a change introduces an unrelated regression.  
   **Fix:** Run audit in a separate required job, preserving its failure while allowing the correctness checks to execute.  
   **Confidence: high.**

**Dependency assessment:** Live `npm audit` failed with registry DNS resolution blocked, so I could not independently refresh the reported count of ten. The lockfile verifies `minimatch@10.2.6` is development-only, reached through ESLint and TypeScript ESLint tooling. It is absent from the production dependency set: React, React DOM, scheduler, `oidc-client-ts`, and `jwt-decode`.

The matching advisory requires attacker-controlled glob patterns with `optimizationLevel >= 2`; the inspected lint callers use the default options. I found **no production reachability for this advisory**. The published fix is `11.0.1`, outside every declared `^10.2.x` range. There is **no in-range, non-breaking fix** for the locked dependency chain; a major override needs compatibility testing because version 11 removes APIs. [Maintainer advisory](https://github.com/isaacs/minimatch/security/advisories/GHSA-g3hv-75wg-m249), [changelog](https://github.com/isaacs/minimatch/blob/main/changelog.md).

**Verification:** 114 focused tests passed. Additional log/auth tests requiring temporary files were blocked by the read-only sandbox. Deployment tests were inspected rather than executed because they create files. No live AWS verification was performed.

Checked and found fine:

- **IAM/auth/CORS:** Resource-scoped application policies and credential-type KMS conditions; JWT authorizer covers the proxy routes. Only health, preflight, and the state-protected OAuth callback are public. CORS names the hosted origin explicitly.
- **Subject handling:** Verified JWT subject and approved-group checks; no caller-selected owner. `LOCAL_DEV_SUBJECT` requires loopback and is rejected in Lambda.
- **OAuth/credentials/BYOK:** Random, hashed, expiring, atomically consumed state; mailbox identity and generation checks; server-derived redirects; AES-GCM with owner/type binding; masked key responses, consent checks, and sanitized provider errors. BYOK requests refuse redirects.
- **Logging:** Inspected application log calls exclude email bodies, tokens, and keys; errors log exception classes rather than messages.
- **Deletion:** Owner partitions, soft-deleted records, profile credentials/preferences, and Cognito identity are covered. Lease/retry protections are present; Gmail revocation is explicitly best effort.
- **Infrastructure/deployment/frontend:** Both queues have DLQs and visibility at six times their worker timeout; operational log retention is 14 days. Missing explicit encryption properties do not imply plaintext: [DynamoDB encryption is mandatory](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/encryption.usagenotes.html), and [new SQS queues default to encryption](https://docs.aws.amazon.com/AWSSimpleQueueService/latest/SQSDeveloperGuide/sqs-configure-sse-existing-queue.html). Deploy guards and offline tests cover configuration failures without fetching secret values. Frontend uses authorization code with PKCE, session-scoped user storage, bearer tokens, and session clearing.

