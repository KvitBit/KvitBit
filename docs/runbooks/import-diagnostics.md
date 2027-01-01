# Investigating a bulk import

Ask for the support reference and the time of submission. Never request an export, screenshot of source rows, access token or request body.

Use an individually authenticated database session with the production incident responder role. The database owner grants that role only EXECUTE on public.import_diagnostics(uuid) for this workflow. The migration revokes public execution. Verify the database log records the session identity and resolved attempt before enabling access. Bind the reference as a UUID parameter.

```sql
SELECT public.import_diagnostics($1::uuid);
```

A null result means no retained preparation or admitted attempt was found. Check the trusted request ID in ingress logs for a rejection before admission. Missing evidence cannot establish rollback. The application accepts a preparation handle through imports.status for the submitting member only. A handle cannot authorize operator access.

A prepared result identifies a reservation only. The support reference stays valid if the request reaches admission later. Ask the member to check status again and investigate delivery before advising a new submission. No worker lease runs for a preparation. Never infer rejection from elapsed time.

Read steps in sequence. For each kind and ordinal, use the latest disposition. On a fatal stop, unfinished active items are stopped. Count a proved start and its matching committed result once. A proved start records the mutation in the same transaction as the core audit entry. A matched read, lookup or replay creates nothing. An unfinished mutation without proof or an unknown acknowledgement needs reconciliation. Record the last confirmed operation, first unresolved operation, failure class and reason. A dependency retry delay gives no assurance that a repeated mutation is safe.

For new imports, historical documents commit atomically with their source number at `document.import` (or `document.issue` for `#877` writers). A duplicate rolls back that invoice cleanly without leaving a stray document or wasting a series number. Earlier items can still be saved. Check existing documents before correcting a number. The conflicting number may belong to a prior import, even after a later edit moved that document to another number.

Older importers committed issuance before applying the source number. A proved issuance followed by an edit rejected with duplicate leaves a saved document and a stopped import. Have the member review the saved record and numbering conflict. Do not issue it again. When a running lease expires, review the evidence with the workspace owner. Leave the attempt unresolved in the absence of terminal proof. Escalate ambiguous matches or changed source accounts to engineering. Do not delete claims, edit attempt rows or replay the export to diagnose the failure.

## Import sessions

Web and mobile import through sessions ([ADR 0019](../adr/0019-import-sessions.md)). The support reference is the session id. `import_diagnostics` answers with the latest run of the session. One session has many runs, because every decision, retry or replaced worker starts another. Each run is an ordinary attempt with its own lease and steps.

A session settles its own uncertain saves. Once the lease has ended, a row in `import_effects` proves the save and its absence proves that nothing was saved, so the worker continues without anybody's help. Do not ask the member to start again, and do not clear leases, attempts or effects to hurry it.

| State | What it waits for |
| --- | --- |
| `running` | The worker. If it has been silent for two minutes, the next read starts another. Otherwise the daily housekeeping does after an hour. |
| `checking` | The end of a lost worker's lease, five minutes at most. |
| `review` | The member's decision. |
| `paused` | A permission the import needs. The member resumes it by opening it once the permission is back. |
| `abandoning` | A save in flight, then it closes. |

A dependency that does not answer leaves its item pending. The worker tries again after 5 seconds, then doubles the pause up to 15 minutes. After about four hours it stops until the next read or the daily housekeeping. A session needs the `KVITBIT_SECRETS_KEYS` that sealed its files. Removing a key that is still in use makes its open sessions unreadable, and they answer `Unavailable`.

Closing a session deletes its sealed files and everything the member typed in the same transaction. The labels of items that were not added stay for 30 days after closing, and then the session goes. `import_effects` stays for the lifetime of the workspace.

An item held with `import.failed` hit a defect. The log line `An import session item failed unexpectedly` carries the attempt id and the kind of item, and nothing from the file.

## Operating defaults

The rest of this section covers `imports.execute`, which MCP clients and older apps use. There is no automatic resume window. Clients prepare a handle before execution, retain it across delivery failure and query status. Exact continuity requires the same workspace, submitting member, parser version, provider, files and selection. File-only inputs do not authenticate a provider account. A matched fingerprint links attempts for investigation and grants no permission to bypass replay checks.

A worker renews its five-minute lease with progress. Admission starts a durable `kvitbit/ImportLeaseExpiry` workflow that sleeps until the lease deadline without querying the database. At the deadline it reads that one attempt. If the database clock still trails the wake for an unchanged deadline, the same execution sleeps again for the remaining lease duration before rechecking. A renewed lease arms a new wake at the new deadline. A lapsed lease marks the attempt unresolved and emits `attempt_unresolved` once; Compute Engine workers ship structured diagnostic events and signals directly to Cloud Logging (`KVITBIT_WORKER_DIAGNOSTIC_LOG_ID`) so `MonitoringWorkerMissingTerminalEvidence` alerts alongside the Cloud Run policy. A wake that cannot reach the database retries for about a minute and then ends with a logged failure. Status lookup, admission and daily housekeeping also fence expired workers, so a lost wake delays the signal until one of them runs. Housekeeping prunes completed wake executions after 24 hours. Diagnostic rows become unavailable after 30 days and housekeeping deletes them. Private mutation digests persist for the lifetime of the workspace to guard against duplicate issuance, payment, contact and expense creation, number edits and cancellation after the request log expires. Drain older import workers before applying the migration. It preserves existing import request keys as private digests with sequence zero. Claims already lost before migration cannot be reconstructed. Treat those older imports as ambiguous.

The alert policies flag any unresolved attempt, missing terminal evidence, unknown classification or diagnostic delivery failure observed in a five-minute window. A separate alert groups repeated terminal failures by provider, phase, class and reason at three occurrences in 20 minutes. Investigate individual unresolved attempts even when there is no alert. Compare starts with terminal events after five minutes without progress, deduplicating by attempt and transition. Check database evidence if telemetry is missing. Use bounded state, operation, provider and reason dimensions for alerts. Keep all references out of metric labels. Use an independently authorized second responder to confirm the conclusion before advising a correction.

## Rollout check

Before enabling the responder grant, run the synthetic import checks against the migrated database in the test harness.

```sh
bun test --timeout 30000 apps/server/test/persistence/import-evidence.test.ts apps/server/test/persistence/import-replay.test.ts apps/server/test/http/import-outcomes.test.ts apps/server/test/imports/sessions
```

The role test compares results from separate restricted roles. It runs under one test connection, so it cannot verify individual production login identities or log retention. In staging, give two responders only the trusted reference for a synthetic failure. Have each record their conclusion independently, then compare the state, last confirmed effect, failing operation, reason, unknowns and next safe action. Verify separate login identities in the audit log. Neither responder needs access to the application tables.

A parser rejection precedes selection. Keep it separate from a selected item skipped during execution. When checking a lost response, use the execution request or attempt reference. A status check before admission has its own request reference and cannot establish that execution started.

## Local drill on 2026-12-20

Two independent agent responders used separate PostgreSQL 18 peer-authenticated logins on an isolated local cluster with the import migration and synthetic data. Each received the runbook and the same request reference. Both identified a stopped attempt, a confirmed document issuance and an expense with unknown commit status after an exchange-rate outage. Both recommended reconciling the expense with the workspace owner before any correction, even after the dependency retry delay.

The database log recorded each login against the same attempt. Neither role could read the underlying tables. The response omitted private report and matching data. After advancing the fixture beyond 30 days, lookup returned null. Deleting the expired attempt removed its events and retained the mutation claim. Repeat the access and audit checks with the actual deployment identities and log retention policy before granting production access.

A finalization failure leaves the last confirmed operation intact. Use the finalization phase to distinguish it from a failure of that operation. Generated tax documents and credit notes count toward created records within the initiating transaction. A corrected submission may link a retained predecessor from the same member, workspace and provider. This link never clears a mutation claim.
