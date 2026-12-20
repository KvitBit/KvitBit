# Investigating a bulk import

Ask for the support reference and the time of submission. Never request an export, screenshot of source rows, access token or request body.

Use an individually authenticated database session with the production incident responder role. The database owner grants that role only EXECUTE on public.import_diagnostics(uuid) for this workflow. The migration revokes public execution. Verify the database log records the session identity and resolved attempt before enabling access. Bind the reference as a UUID parameter.

```sql
SELECT public.import_diagnostics($1::uuid);
```

A null result means no retained admitted attempt was found. Check the trusted request ID in ingress logs for a rejection before admission. Missing evidence cannot establish rollback. The application accepts a preparation handle through imports.status for the submitting member only. A handle cannot authorize operator access.

Read steps in sequence. For each kind and ordinal, use the latest disposition. On a fatal stop, unfinished active items are stopped. Count a proved start and its matching committed result once. A proved start records the mutation in the same transaction as the core audit entry. A matched read, lookup or replay creates nothing. An unfinished mutation without proof or an unknown acknowledgement needs reconciliation. Record the last confirmed operation, first unresolved operation, failure class and reason. A dependency retry delay gives no assurance that a repeated mutation is safe.

For example, a proved issuance followed by an edit rejected with duplicate leaves a saved document and a stopped import. Have the member review the saved record and numbering conflict. Do not issue it again. When a running lease expires, review the evidence with the workspace owner. Leave the attempt unresolved in the absence of terminal proof. Escalate ambiguous matches or changed source accounts to engineering. Do not delete claims, edit attempt rows or replay the export to diagnose the failure.

## Operating defaults

There is no automatic resume window. Clients prepare a handle before execution, retain it across delivery failure and query status. Exact continuity requires the same workspace, submitting member, parser version, provider, files and selection. File-only inputs do not authenticate a provider account. A matched fingerprint links attempts for investigation and grants no permission to bypass replay checks.

A worker renews its five-minute lease with progress. Status lookup and admission fence expired workers, and daily housekeeping sweeps idle workspaces. Diagnostic rows become unavailable after 30 days and housekeeping deletes them. Private mutation digests persist for the lifetime of the workspace to guard against duplicate issuance, payment, contact and expense creation, number edits and cancellation after the request log expires. Drain older import workers before applying the migration. It preserves existing import request keys as private digests with sequence zero. Claims already lost before migration cannot be reconstructed. Treat those older imports as ambiguous.

Investigate any unresolved attempt, unknown classification or diagnostic delivery failure. Compare starts with terminal events after five minutes without progress, deduplicating by attempt and transition. Check database evidence if telemetry is missing. Use bounded state, operation, provider and reason dimensions for alerts. Keep all references out of metric labels. Use an independently authorized second responder to confirm the conclusion before advising a correction.

## Rollout check

Before enabling the responder grant, run the synthetic import checks against the migrated database in the test harness.

```sh
bun test --timeout 30000 apps/server/test/persistence/import-evidence.test.ts apps/server/test/persistence/import-replay.test.ts apps/server/test/http/import-outcomes.test.ts
```

The role test compares results from separate restricted roles. It runs under one test connection, so it cannot verify individual production login identities or log retention. In staging, give two responders only the trusted reference for a synthetic failure. Have each record their conclusion independently, then compare the state, last confirmed effect, failing operation, reason, unknowns and next safe action. Verify separate login identities in the audit log. Neither responder needs access to the application tables.

A parser rejection precedes selection. Keep it separate from a selected item skipped during execution. When checking a lost response, use the execution request or attempt reference. A status check before admission has its own request reference and cannot establish that execution started.
