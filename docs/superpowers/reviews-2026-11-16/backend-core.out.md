Found **5 issues**. Review was read-only; 109 focused tests passed. Synthetic in-memory probes reproduced findings 1–3.

1. **P1 — Plan workers can write during account deletion.** [dynamodb_email.py:1128](/Users/alexz/Projects/application-tracker/backend/app/repositories/dynamodb_email.py:1128)  
   The plan-worker transaction checks only `auto_apply_mode = on`. Deletion leaves that mode intact until profile wiping. An in-flight worker can therefore recreate applications and events after the deletion sweep has checked those partitions are empty.  
   **Fix:** Add an atomic `attribute_not_exists(deletion_state)` guard and treat deletion as a terminal worker stop. Alternatively, atomically remove the mode when deletion begins. **Confidence: high.**

2. **P1 — Undo can overwrite the retained application with a merged duplicate’s old value.** [ai_undo.py:79](/Users/alexz/Projects/application-tracker/backend/app/services/ai_undo.py:79)  
   A is already Interviewing; AI changes B from Applied to Interviewing. Merge B into A, then undo B’s AI update. `get()` follows the merge redirect, the value comparison passes, and undo changes A to Applied—even though A was Interviewing before the merge.  
   **Fix:** Reject undo when the resolved application ID differs from the event’s original ID. Also validate field provenance to reject intervening merge decisions or corrections. **Confidence: high.**

3. **P2 — Resolved backfilled reviews remain in the AI queue.** [dynamodb_email.py:104](/Users/alexz/Projects/application-tracker/backend/app/repositories/dynamodb_email.py:104)  
   Backfill marks an unresolved review with `ai_backfill=True`. Rejecting or attaching that review preserves the marker, and `is_queued()` ignores `resolution`. The resolved message remains queued and can cause `/ai-plan/apply` to return `analysis_incomplete`. `save_plan()` also lacks a resolution guard.  
   **Fix:** Exclude resolved/undone items from queue eligibility and the conditional plan write; remove the backfill marker when resolving reviews. **Confidence: high.**

4. **P2 — AI queue and change-history pagination repeatedly read the entire Gmail event partition.** [dynamodb_email.py:208](/Users/alexz/Projects/application-tracker/backend/app/repositories/dynamodb_email.py:208), [dynamodb_email.py:422](/Users/alexz/Projects/application-tracker/backend/app/repositories/dynamodb_email.py:422)  
   Even `GET /ai-changes?limit=1` loads every processed Gmail event, then filters, sorts, and slices in memory. Queue limits behave similarly. Each subsequent history page repeats the full read, so request cost and memory grow with lifetime inbox history rather than page size.  
   **Fix:** Maintain queryable owner-scoped queue/history indexes with chronological keys and paginate directly in DynamoDB. Maintain counts separately where needed. **Confidence: high.**

5. **P2 — Application histories are unbounded and multiplied across interactive AI requests.** [dynamodb.py:166](/Users/alexz/Projects/application-tracker/backend/app/repositories/dynamodb.py:166)  
   `list_events()` drains every history page for the retained application and each merged source. The events endpoint returns everything, while `load_candidates()` repeats this operation for every active application during AI preparation/submission. Work grows with all accumulated application history, creating a timeout and memory risk on interactive routes.  
   **Fix:** Paginate the public history endpoint and maintain thread/requisition/status summaries for candidate matching so AI requests do not reload complete histories. **Confidence: high.**

Checked and found fine:

- Authenticated owner selection and owner-scoped repository keys; no cross-owner access path found.
- Ordinary CRUD version guards, atomic application/audit writes, and soft-delete filtering.
- Merge ownership/version checks, explicit conflict resolutions, and combined histories.
- Standard CRUD/review 404, 409, and malformed-cursor mappings.
- Fixed-size transaction construction, atomic undo claims, AI budget/settings guards, and sync-generation checks.
- Lambda authentication, deletion leases, and normal SQS retry handling.

