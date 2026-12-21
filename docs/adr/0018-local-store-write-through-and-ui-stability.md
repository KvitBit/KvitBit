# ADR 0018. Local store write-through, revision-aware sync, and interaction UI stability

Status: Accepted

Date: 2026-12-21

Extends [ADR 0014](0014-local-first-indexeddb-state.md) and amends its IndexedDB invariant 4 UI display sentence ("the shell shows the count of unsynced intents") to separate user-visible sync badges from durable sign-out counts.

## Context

Interactive mutations on mobile exposed repeated layout jumps and state regressions during ordinary online taps (reproduced and mitigated for bank movements and the notification inbox in `ff8051aa6`..`9f6cc911b`). Root-cause analysis identified four structural gaps in how `LocalStore` and the UI adapters interact:

1. **Diverging sources of truth after online mutations.** Queued writes (`LocalStore.write`) commit their confirmed reply directly to the local cache (`CacheWrite`) before publishing outbox removal. Online-only mutations (`LocalStore.online`) that return canonical cached entity views — `bankMovements.{allocate,ignore,ignoreRemainder,reopen}`, `documents.{issueFromInput,issueDraft,lock,unlock,cancel,correct,issueFinalInvoice}`, the issued `documents.edit` path, `templates.use`, `contacts.fromIco`, `addressBooks.{adopt,refresh}`, and `payments.record` (via `issued` Payment Tax Documents) — do not write those returned views into the cache. Instead, `LocalEngine.online` forks `Lookups.syncWorkspace` asynchronously while screens patch local React state via `remote.set(updated)` (or web page reducers like `refreshedContactDetail`). That leaves a window where the screen holds revision `N + 1`, the cache holds revision `N`, and any cache wake reloads the older revision.
2. **Revision-blind feed staleness.** `CachePlanner.planChanges` (`packages/ui-port/src/local/cache.ts`) marks every upserted record in a change-feed page `stale: true` without comparing `change.revision` against `cached.revision`. A stale or late feed entry at revision `N` can still mark a cached record at revision `N + 1` stale and trigger an unnecessary `GET` refetch.
3. **Transport durability conflated with user-visible pending state.** ADR 0014 routes online writes for offline-capable operations through the persisted outbox (`Queued` → `InFlight` → removed) for crash recovery. Because UI views subscribe directly to raw `store.outbox(scope)` rows and `SyncStatus.unsynced`, every normal ~150 ms online tap broadcasts transient outbox transitions that mount/unmount banners (`PendingWrites`, `PendingRecordRow`, web's `sync-view` header button) and controls (`Discard`), shifting layout on every interaction. A 600 ms timer in `apps/mobile/src/features/shared/pending-writes.tsx` masks this in one component rather than establishing a shared store contract.
4. **Split optimistic ownership and unstable control chrome.** Screens that pair an uncached online list with a queued outbox write (such as mobile `InboxScreen`) split optimistic state between local React state and an outbox overlay, requiring manual `locallyHandled` tracking to stop rows from popping back when the intent drains. Separately, unmounting action buttons (`Discard`) while `InFlight` or rendering empty `<View>` wrappers inside gapped stacks causes vertical layout shifts.

## Decision

### 1. Write-through cache for online mutations returning cached records

Extend `LOCAL_POLICY` (`packages/ui-port/src/local/policy.ts`) with declarative write-through metadata for online-only operations whose 2xx response contains one or more canonical `GettableCollection` record views:

- **Single-record direct responses:**
  - `bankMovements`: `bankMovements.allocate`, `bankMovements.ignore`, `bankMovements.ignoreRemainder`, `bankMovements.reopen` (each returns `BankMovementView`).
  - `documents`: `documents.issueFromInput`, `documents.issueDraft`, `documents.lock`, `documents.unlock`, `documents.edit` (issued path), `documents.correct`, `documents.issueFinalInvoice`, and `templates.use` (each returns `DocumentView`; for `correct`, `issueFinalInvoice`, and `templates.use`, the returned view is the newly created document while `Lookups.syncWorkspace` reconciles the source document and lists).
  - `contacts`: `contacts.fromIco` and `addressBooks.adopt` (each returns `ContactView`).
- **Nested single-record and multi-record responses:**
  - `addressBooks.refresh` returns `RefreshResult` (`{ outcome, contact: ContactView }`), extracting `.contact` into `contacts`.
  - `documents.cancel` returns `CancelResult` (`{ document: DocumentView, creditNote: DocumentView | null }`), extracting one or two `documents` records.
  - `payments.record` returns `Created(RecordPaymentResult)`, extracting zero or more newly auto-issued `DocumentView` records from `.issued` into `documents` (while `Lookups.syncWorkspace` reconciles the target document or expense's updated balance).
- **Non-view mutations stay sync-driven:** Operations returning `NoContent` (`contacts.archive`, `priceList.archive`, `expenses.detach`) or job receipts (`documents.send` returning `DeliveryQueued`) declare no write-through and continue to reconcile via `Lookups.syncWorkspace`.

Wire write-through cleanly at the facade boundary while preserving `CacheCovered`:

- Extend `onlineClient` (`packages/ui-port/src/local/facade.ts`) and `LocalRemote.online` (`packages/ui-port/src/local/ports.ts`) with an endpoint-level response hook alongside the existing pre-send `guard`, because `LocalEngine.online` (`layer.ts`) only observes the caller callback's return value, not individual endpoint responses. The hook must wrap both the generic `kind: "write"` branch and the custom online wrappers (`issuedEdit` for issued `documents.edit`, and `allocateBankMovement` for `bankMovements.allocate`).
- Before sending a write-through request, capture the workspace's current checkpoint cursor (`sentAt`), matching `Drainer` (`drain.ts`) and foreground reads (`reads.ts`).
- After a 2xx response arrives, when the session is `Active` (`mode: "stored"`), unpaused, and `sentAt !== null`, re-encode each extracted record view to wire JSON with `COLLECTION_SCHEMAS[collection].record`, build a cache plan with `CachePlanner.planRecord` (which applies `mergeRecord` so a lower revision never overwrites a higher one), include `staleLists: [collection]` (matching `Drainer`'s `CacheWrite`), tag the plan with `CachePlanner.readAt(plan, sentAt)`, commit through `guardCache`, and publish `{ _tag: "Cache", scope, collections }` before resolving the endpoint call to the caller.
- If a feed page advanced the checkpoint while the online mutation was in flight, `readAt` stores the written record as `stale: true` rather than falsely fresh, preserving `CacheCovered`.
- Keep `Lookups.syncWorkspace` forked after `LocalEngine.online` completes to reconcile secondary aggregates (list summaries, linked documents/expenses, saved views, and lookups).
- Snapshot every write-through policy declaration in `apps/web/test/verify/local-policy.test.ts` **and** verify against the API contract's endpoint success schemas that no online write returning a `GettableCollection` record view (`ContactView`, `DocumentView`, `ExpenseView`, `BankMovementView`) silently omits a write-through declaration.
- Remove screen-local `remote.set(updated)` workarounds on store-backed detail screens where write-through supersedes them.

### 2. Revision-aware staleness in `CachePlan` respecting core-ports S8

Carry `revision?: number` on `CachePlan["staleRecords"]` entries populated from `ChangesPage["changes"]` in `CachePlanner.planChanges`.

- Core-ports rule S8 (`docs/design/core-ports.md`) permits bookkeeping writes that change record content without bumping `revision` (for example, CardDAV `AddressBooks.refreshAnchor` → `applyRemoteRefresh` in `apps/server/src/persistence/repos/contacts.ts`, which updates contact fields while emitting a feed upsert at the unchanged revision).
- Therefore, `CachePlanner.applyCachePlan` (`packages/ui-port/src/local/cache.ts`, which IndexedDB delegates to via `packages/local-adapters/src/browser/idb/cache-body.ts`) and native SQLite (`apps/mobile/src/local/sqlite-cache.ts`) must mark a cached record `stale: true` whenever `ref.revision === undefined || cached.revision <= ref.revision`, skipping the stale mark **only** when `cached.revision > ref.revision` (a feed entry strictly older than the revision already cached).
- Equal-revision upserts continue to mark stale and refetch so S8 content updates and delta repair never serve stale fields; because `Sync.applyPage` (established in `9c6ae5c5d`) publishes upserted collections only after the refetch loop completes (inside `Effect.ensuring` so interrupted refetches still wake subscribers), an equal-revision refetch produces no stale flash on screen.
- `staleLists` invalidation and `CollectionProgress.delta` tracking remain unchanged.

### 3. Shared user-visible pending contract in `@kvitbit/ui-port/local`

Separate crash-recovery durability from user-facing sync visibility while keeping safety invariants intact (amending ADR 0014 IndexedDB invariant 4's shell-count display rule):

- `SyncStatus.unsynced` and `LocalSession.unsynced` continue to count **all** durable outbox intents for sign-out confirmation, shared-device warnings, and lost-session retention (`NoSilentLoss` in `LocalCache.tla` and `LocalSession.tla`).
- Add a pure shared visibility module in `@kvitbit/ui-port/local` (`packages/ui-port/src/local/visibility.ts`, leaving `outbox.ts` state transitions untouched) defining `TRANSIENT_REVEAL_DELAY_MS = 600` and pure helpers for:
  - `isTransientInitialSend(intent)`: `(Queued && attempts === 0) || (InFlight && attempts <= 1)`;
  - `remainingRevealDelayMs(intent, now)`: `0` for non-transient intents, otherwise `max(0, 600 - max(0, now - intent.createdAt))`;
  - `visiblePendingIntents(intents, now)` and `nextRevealDelayMs(intents, now)`: immediately surface `Backoff`, retried sends (`attempts >= 2`), attention states (`Stale`, `Blocked`, `Unconfirmed`, `NeedsSignIn`), and any initial send aged at least `600 ms`.
- Add `visibleUnsynced: number` to `SyncStatus` (populated by the engine's status refresh using `visiblePendingIntents`). When hidden transient intents exist, the engine schedules one bounded fiber wake for `nextRevealDelayMs` (cancelled/replaced on the next status refresh or session end) so `SyncStatus` automatically republishes `visibleUnsynced` if an intent is still unsent after `600 ms`.
- Adopt this contract uniformly across all three UI surfaces:
  - `apps/mobile/src/features/shared/pending-writes.tsx` (`PendingWrites`), replacing its local heuristic with the shared helpers;
  - `apps/mobile/src/features/shared/pending-records.tsx` (`PendingRecordRow`, used on Expenses and Price List);
  - `apps/web/src/app/sync.ts` and `apps/web/src/app/sync-view.tsx`, rendering the header `Unsynced changes` button from `status.visibleUnsynced > 0` (while keeping `attention > 0` immediate and sign-out confirmation gated on raw durable `status.unsynced > 0`).

### 4. Atomic optimistic handoff and UI layout-stability invariants

- **Atomic pending-to-confirmed transitions.** For cached collections, write-through plus `Drainer`'s commit-before-outbox-publish ordering keeps cache and outbox transitions monotonic. For uncached online slices paired with queued writes (such as `notifications`), one state owner manages optimistic updates, rollback, and navigation (matching `apps/web/src/app/notifications.ts` and `apps/mobile/src/features/notifications/use-inbox.ts`) instead of letting raw outbox drain events trigger list reloads for local actions.
- **Stable action controls.** `PendingRow` (`pending-writes.tsx`) and `PendingRecordRow` (`pending-records.tsx`) keep `Discard` mounted with `disabled={state === "InFlight"}` instead of unmounting it during send ticks, preserving ADR 0014's rule that in-flight sends cannot be cancelled without shifting row height.
- **No empty layout wrappers.** Conditional sections inside gapped flex containers render `null` or `<React.Fragment>` rather than empty `<View>` wrappers that add phantom gaps.
- **Interaction stability tests.** Maintain reusable regression tests asserting monotonic visible state transitions (no `B → A → B` flash) and zero unexpected in-flow pending-banner insertions during normal online writes across mobile (`BankMovementDetailScreen`, `InboxScreen`, `PendingRecordRow`, document detail actions) and web (`sync-view`, `bank-movements`, `documents`).

## Alternatives rejected

- **Skipping stale marks when `cached.revision === ref.revision`.** Violates core-ports S8: bookkeeping writes such as CardDAV `applyRemoteRefresh` mutate fields without bumping `revision`, which would leave the cache and delta-repaired lists permanently stale.
- **Bypassing the outbox for online writes.** Sending queueable writes directly without persisting an intent first would lose crash recovery and retry safety when connectivity drops mid-request, weakening ADR 0014's durability guarantees.
- **Building an account-wide change feed for notifications now.** Caching `notifications.list` via a new server feed adds backend protocol and schema scope not needed to stop inbox jumps; unified client state ownership resolves the handoff cleanly today.
- **Hiding transient intents from `SyncStatus.unsynced` / sign-out checks.** A user who signs out within 600 ms of queueing an offline edit would silently lose that edit, violating `NoSilentLoss`. Safety counts and UI banner visibility must remain separate concepts.

## Verification

- **Formal (`verify-local-outbox`):** Extend `LocalCache.tla` and `localCache.replay.test.ts` with:
  1. a write-through landing step and a `writethrough-no-readat` mutant (seeded bug omitting `readAt`, expected to violate `CacheCovered`);
  2. an S8 equal-revision content-changing write, tracking content identity alongside revision (e.g., a per-change content stamp checked by `CacheCovered` or a companion content-freshness invariant) so the `equal-rev-skip-stale` mutant (seeded bug skipping stale marking when `cached.revision === ref.revision`) violates it;
  3. a `newer-rev-skip-stale` mutant (seeded bug skipping stale marking when `cached.revision < ref.revision`, expected to violate `CacheCovered`).
  Run the affected TLC models and replays cleanly, and commit `formal/manifest.json` digest updates separately from product code.
- **Storage parity:** Verify memory (`cache.ts`), IndexedDB (`idb.test.ts`), and SQLite (`sqlite-cache.test.ts`) agree when `staleRecords` carries a lower (`< cached.revision`, stays fresh), equal (`=== cached.revision`, marks stale), higher (`> cached.revision`, marks stale), or omitted revision.
- **Policy coverage:** Review the updated `apps/web/test/verify/__snapshots__/local-policy.test.ts.snap` diff for every write-through operation.
- **UI & Tier 2:** Run `verify-web-tea`, mobile/web/ui-port interaction stability tests, and `bun run check:changed`.

## Consequences

- Confirmed online mutations that return cached entity views update `LocalStore` immediately under `readAt` cursor protection without waiting for a change-feed round-trip or fighting background syncs.
- Strictly older feed upserts (`ref.revision < cached.revision`) skip stale marking and refetch, while equal-revision S8 upserts still mark stale and refetch cleanly after commit without flashing.
- Mobile (`PendingWrites`, `PendingRecordRow`) and web (`sync-view`) share one `visibleUnsynced` / 600 ms reveal contract while keeping sign-out and retention safety counts exact.
- Every new online write returning cached entities declares its write-through policy in `LOCAL_POLICY` and is audited by `local-policy.test.ts`.
