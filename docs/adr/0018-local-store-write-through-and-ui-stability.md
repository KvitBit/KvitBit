# ADR 0018. Local store write-through, revision-aware sync, and interaction UI stability

Status: Accepted

Date: 2026-12-21

Extends [ADR 0014](0014-local-first-indexeddb-state.md).

## Context

Interactive mutations on mobile exposed repeated layout jumps and state regressions during ordinary online taps (reproduced and mitigated for bank movements and the notification inbox in `ff8051aa6`..`9f6cc911b`). Root-cause analysis identified four structural gaps in how `LocalStore` and the UI adapters interact:

1. **Diverging sources of truth after online mutations.** Queued writes (`LocalStore.write`) commit their confirmed reply directly to the local cache (`CacheWrite`) before publishing outbox removal. Online-only mutations (`LocalStore.online` — `bankMovements.{ignore,ignoreRemainder,reopen,allocate}`, `documents.{issueDraft,lock,unlock,cancel,correct,issueFinalInvoice,send}`, `expenses.detach`, `contacts.{archive,unarchive}`, `priceList.archive`, etc.) discard their returned view as far as the cache is concerned and fork `Lookups.syncWorkspace` asynchronously. Screens patch their own state via `remote.set(updated)`, creating a window where the screen holds revision `N + 1`, the cache holds revision `N`, and any cache ping reloads the older revision.
2. **Revision-blind feed staleness.** `CachePlanner.planChanges` (`packages/ui-port/src/local/cache.ts`) marks every upserted record in a change-feed page `stale: true` without comparing `change.revision` against `cached.revision`. Even when the cache already stores revision `N + 1` from a local write, the feed echo of that same write marks the record stale and triggers a redundant `GET` refetch.
3. **Transport durability conflated with user-visible pending state.** ADR 0014 routes online writes for offline-capable operations through the persisted outbox (`Queued` → `InFlight` → removed) for crash recovery. Because UI views subscribe directly to raw `store.outbox(scope)` rows and `SyncStatus.unsynced`, every normal ~150 ms online tap broadcasts transient outbox transitions that mount/unmount banners (`PendingWrites`, `PendingRecordRow`, web's `sync-view` header button) and controls (`Discard`), shifting layout on every interaction. A 600 ms timer in `apps/mobile/src/features/shared/pending-writes.tsx` masks this in one component rather than establishing a shared store contract.
4. **Split optimistic ownership and unstable control chrome.** Screens that pair an uncached online list with a queued outbox write (such as mobile `InboxScreen`) split optimistic state between local React state and an outbox overlay, requiring manual `locallyHandled` tracking to stop rows from popping back when the intent drains. Separately, unmounting action buttons (`Discard`) while `InFlight` or rendering empty `<View>` wrappers inside gapped stacks causes vertical layout shifts.

## Decision

### 1. Write-through cache for online mutations returning cached records

Online-only operations in `LOCAL_POLICY` (`packages/ui-port/src/local/policy.ts`) whose 2xx response carries a canonical `GettableCollection` record view declare write-through metadata (collection and response extractor when the view is nested, as in `bankMovements.allocate` or document actions that return a document view).

- When `LocalEngine.online` completes a write-through operation while the session is `Active` (`mode: "stored"`), unpaused, and anchored to a workspace checkpoint, it commits the returned record through `CachePlanner.planRecord` (`mergeRecord`, which never lowers `cached.revision`) and publishes `{ _tag: "Cache", scope, collections: [collection] }` before resolving to the caller.
- `Lookups.syncWorkspace` remains forked for secondary aggregates (list summaries, linked documents/expenses, saved views, and workspace lookups).
- `apps/web/test/verify/local-policy.test.ts` snapshots the write-through declarations alongside the existing policy coverage so every new online write returning a cached record is reviewed explicitly.
- Screens backed by `LocalStore` rely on the store's write-through commit instead of maintaining divergent copies through ad-hoc `remote.set(...)` workarounds.

### 2. Revision-aware staleness in `CachePlan` and all storage adapters

Carry `revision?: number` on `CachePlan["staleRecords"]` entries populated from `ChangesPage["changes"]` in `CachePlanner.planChanges`.

- Every cache storage implementation — in-memory (`packages/ui-port/src/local/cache.ts` `applyCachePlan`), IndexedDB (`packages/local-adapters/src/browser/idb/cache-body.ts`), and native SQLite (`apps/mobile/src/local/sqlite-cache.ts`) — marks a cached record `stale: true` only when `ref.revision === undefined || cached.revision < ref.revision`.
- `staleLists` invalidation and `CollectionProgress.delta` tracking remain unchanged so list summaries, sort order, and membership still refresh or delta-repair.
- `Sync.applyPage` keeps the publish ordering established in `9c6ae5c5d`: deletions publish before refetches; upserts publish once in `Effect.ensuring` around the refetch loop so normal syncs never flash stale revisions and interrupted refetches never drop a wake.
- `LocalCache.tla` and `localCache.replay.test.ts` (`verify-local-outbox`) extend coverage to revision-aware stale marking, including a mutant proving that a strictly newer feed revision (`change.revision > cached.revision`) still marks stale and preserves `CacheCovered`.

### 3. Shared user-visible pending contract in `@kvitbit/ui-port/local`

Separate crash-recovery durability from user-facing sync visibility without relaxing any safety count:

- `SyncStatus.unsynced` and `LocalSession.unsynced` continue to count **all** durable outbox intents for sign-out confirmation, shared-device warnings, and retention (`NoSilentLoss` in `LocalCache.tla` and `LocalSession.tla`).
- Introduce a pure, shared pending-visibility module in `@kvitbit/ui-port/local` (e.g. `packages/ui-port/src/local/visibility.ts`, keeping `outbox.ts` state transitions untouched) defining `TRANSIENT_REVEAL_DELAY_MS = 600` and pure predicates for:
  - whether an intent is a transient initial send (`(Queued && attempts === 0) || (InFlight && attempts <= 1)`),
  - remaining reveal delay against a `now` timestamp,
  - filtering user-visible pending rows (immediately revealing `Backoff`, `attempts >= 2`, `Stale`, `Blocked`, `Unconfirmed`, `NeedsSignIn`, and any initial send aged at least `TRANSIENT_REVEAL_DELAY_MS`).
- Expose `visibleUnsynced` (or schedule a single status refresh when the earliest transient intent crosses `TRANSIENT_REVEAL_DELAY_MS`) on `SyncStatus` / the engine status publisher, and adopt the shared module across all three consumers:
  - `apps/mobile/src/features/shared/pending-writes.tsx` (`PendingWrites`), replacing its local heuristic;
  - `apps/mobile/src/features/shared/pending-records.tsx` (`PendingRecordRow`, used on Expenses and Price List);
  - `apps/web/src/app/sync.ts` and `apps/web/src/app/sync-view.tsx`, so the web header does not flash `Unsynced changes: 1` during normal online writes while still showing `attention > 0`, offline/stalled writes, and retries immediately (and keeping sign-out consent gated on raw durable `unsynced > 0`).

### 4. Atomic optimistic handoff and UI layout-stability invariants

- **Atomic pending-to-confirmed transitions.** For cached collections, write-through plus `drain.ts`'s commit-before-outbox-publish ordering keeps cache and outbox transitions monotonic. For uncached online slices paired with queued writes (such as `notifications`), one state owner manages optimistic updates, rollback, and navigation (as in `apps/web/src/app/notifications.ts` and `apps/mobile/src/features/notifications/use-inbox.ts`) instead of letting raw outbox drain events trigger list reloads for local actions.
- **Stable action controls.** `PendingRow` (`pending-writes.tsx`) and `PendingRecordRow` (`pending-records.tsx`) keep `Discard` mounted with `disabled={state === "InFlight"}` instead of unmounting it during send ticks, preserving ADR 0014's rule that in-flight sends cannot be cancelled without shifting row height.
- **No empty layout wrappers.** Conditional sections inside gapped flex containers render `null` or `<React.Fragment>` rather than empty `<View>` wrappers that add phantom gaps.
- **Interaction stability tests.** Maintain reusable regression tests asserting monotonic visible state transitions (no `B → A → B` flash) and zero unexpected in-flow pending-banner insertions during normal online writes across mobile (`BankMovementDetailScreen`, `InboxScreen`, `PendingRecordRow`, document detail actions) and web (`sync-view`, `bank-movements`, `documents`).

## Alternatives rejected

- **Bypassing the outbox for online writes.** Sending queueable writes directly without persisting an intent first would lose crash recovery and retry safety when connectivity drops mid-request, weakening ADR 0014's durability guarantees.
- **Building an account-wide change feed for notifications now.** Caching `notifications.list` via a new server feed adds backend protocol and schema scope not needed to stop inbox jumps; unified client state ownership resolves the handoff cleanly today.
- **Hiding transient intents from `SyncStatus.unsynced` / sign-out checks.** A user who signs out within 600 ms of queueing an offline edit would silently lose that edit, violating `NoSilentLoss`. Safety counts and UI banner visibility must remain separate concepts.

## Verification

- **Formal (`verify-local-outbox`):** Update `LocalCache.tla` and `localCache.replay.test.ts` for revision-aware `staleRecords`, run the affected TLC models and replays cleanly, and commit `formal/manifest.json` digest updates separately from product code.
- **Storage parity:** Verify memory (`cache.ts`), IndexedDB (`idb.test.ts`), and SQLite (`sqlite-cache.test.ts`) agree when `staleRecords` carries a lower, equal, higher, or omitted revision.
- **Policy coverage:** Review the updated `apps/web/test/verify/__snapshots__/local-policy.test.ts.snap` diff for every write-through operation.
- **UI & Tier 2:** Run `verify-web-tea`, mobile/web/ui-port interaction stability tests, and `bun run check:changed`.

## Consequences

- Confirmed online mutations on cached entities update `LocalStore` immediately without waiting for a change-feed round-trip or fighting background syncs.
- Change-feed echoes of a client's own writes skip redundant `GET` refetches when the cache already holds that revision or newer.
- Mobile (`PendingWrites`, `PendingRecordRow`) and web (`sync-view`) share one visibility contract for transient online writes while keeping sign-out and retention safety counts exact.
- Every new online write that returns a cached entity declares its write-through policy in one place (`LOCAL_POLICY`), preventing this class of stale-flash regression on future features.
