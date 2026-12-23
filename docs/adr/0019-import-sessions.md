# ADR 0019. Import sessions and issue resolution

Status: Accepted

Date: 2026-12-23

## Context

A bulk import ran inside one HTTP request and stopped at the first conflict. The person then chose
between two buttons that both cleared their files. Nothing showed which records were saved, which
invoice conflicted, or how to finish the rest.

## Decision

An **import session** is a durable, server-owned import that stays open until every item is settled.
The person can close the app and return on any device.

### Vocabulary

- **Added**: this session created the record.
- **Matched**: the person, or proof from an earlier import, tied the item to an existing record.
  Nothing on that record changes.
- **Already recorded**: a payment that the target document already has. It is excluded.
- **Skipped**: the person chose not to import the item.
- **Held**: the item waits for a decision. Items that depend on it are held with it.
- **Checking**: a save lost its acknowledgement and the server is establishing what happened.

### Rules

- **I1 Independent progress.** A problem with one item never stops an item that does not depend on it.
  Dependencies are contact → document or expense → payment.
- **I2 The person decides matches.** Similarity only pauses an item. A document pauses when its number
  is taken, or when an existing document has the same customer, currency, total and issue date.
  Documents added by the same session are excluded from the similarity rule, because the source
  already lists them as distinct.
- **I3 No second issue.** A session never creates a document for an item with a saved record.
  Recovery corrects or accepts the saved number. It never merges or deletes records.
  It does not cancel a record an older importer saved, even when the source now shows it as cancelled,
  because the person may have used that record since. New documents are saved with their cancellation.
- **I4 Payments on a matched document.** Each existing payment can account for one imported payment.
  Same amount, currency and date: already recorded. Same amount and currency with another date, or an
  amount above what is outstanding: held. Anything else is new. The person sees this split before
  confirming, and confirmation fails with a conflict if the split has changed since.
- **I5 Uncertain saves settle from proof.** `import_effects` commits in the same transaction as the
  record, and the lease fences late writers. After the lease ends, a row proves the save and its absence
  proves that nothing was saved. Only then does the worker continue. Elapsed time alone proves nothing.
- **I6 Current permission.** Only the member who started a session can read or act on it. The worker
  rebuilds the caller from the current membership before each run. A lost grant pauses the session.
- **I7 Files.** Source files are sealed with `SecretBox` (AAD: workspace and `import:<session>`) and
  stored in Postgres, so closing a session deletes them in the same transaction. They are deleted on
  completion, abandonment, or 30 days after the last activity. UI copy never says "your files are
  deleted", because that reads as files on the person's device.
- **I8 Abandoning** first settles any save in progress, then closes. Added records stay.
- **I9 Decisions are versioned.** Every write carries the session `revision`. A stale revision is a
  `Conflict`. Repeating a request with the same request key returns the first result.

### Execution

`ImportSessionWorkflow` runs on the cluster worker. It is started after commit and by the daily safety
net. Each run is an `import_attempts` row, which keeps the existing journal, fence and diagnostics.
A transient dependency failure is retried with backoff and leaves items pending.

Item identity is `kind:externalId`, with `#n` appended for repeats within a source. Request keys keep the
existing `import:<provider>:<entity>:<externalId>` form, so records from earlier importers are recognised.

### Existing endpoints

`prepare`, `status` and `execute` keep their contract for published clients and MCP (ADR 0013).
Session endpoints need an account session, so agents cannot make match decisions for the member.
Web and mobile move to sessions and drop their device-local recovery records.

## Alternatives rejected

- **Retrying the whole file.** It repeats successful work and is unsafe after the request log expires.
- **Keeping files on the device.** It cannot resume on another device.
- **Blob storage for files.** Deletion could not commit with closing the session.
- **Routing uncertain saves to support.** The server holds the proof, so the person has nothing to add.
  The support reference stays available under import details.
