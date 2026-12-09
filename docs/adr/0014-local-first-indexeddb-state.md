# ADR 0014. Local-first client state on IndexedDB

Status: Accepted

Date: 2026-12-08

Supersedes decision Q9, "Offline is a mobile capture queue only" ([UI port contracts](../design/ui-port-contracts.md), section 0 item 7 and section 6).

## Context

Q9 limited offline work to Expense photo and PDF captures on mobile. Every other web and mobile screen fetches on navigation, and every other write needs a connection. The web client has no local state layer. Pages reach the server through `KvitbitApi` in TEA Commands, a few sites make raw requests, and browser storage holds only preferences and small keys.

The server already has the write-side primitives an outbox needs: per-row revisions behind `If-Match` (core-ports rule C2) and `Idempotency-Key` replay for creates (rules C3 and C6). Its read side lacks collection tags, a change feed, and tombstones, so a cache cannot see staleness or removals without refetching everything.

## Decision

The web client and the mobile PWA keep two stores in IndexedDB: a read-through cache of server-confirmed records and a durable outbox of user intents. The server stays the only authority for money, numbers, payments, VAT, and document lifecycle.

### What may be written offline

| Write | Offline | Reason |
|---|---|---|
| Create, edit, or discard a draft document (no number yet) | Queued intent | The server revalidates and recomputes totals and VAT on replay |
| Create or edit a Contact | Queued intent | Revisioned record with no cross-record invariant |
| Workspace settings (`updateSettings`), branding without images, account preferences | Queued intent | Revisioned records that feed no number, tax, or payment rule |
| Expense photo or PDF capture on mobile | Queued intent | Keeps the section 6 job semantics; web keeps direct uploads |
| Issue, send, cancel, correct, Payment Tax Document, Final Invoice, Credit Note | Online only | Gapless numbering (D1, S3) and lifecycle locks (S4) need the server transaction |
| Record or remove a payment | Online only | Payment rules lock the Proforma first (P2a) |
| Issuing entity and Tax Regime, numbering series, bank accounts, branding images, notification preferences, contacts backend, closing a workspace | Online only | They feed numbering, VAT, or payment output, upload files, or switch a backend. `updateIssuingEntity` writes the entity and its tax regimes together |
| Membership, roles, invitations, credentials | Online only | Policy runs on the server |

The client refuses an online-only action while the document or `Workspace` it touches has undrained intents, so the server never issues from a state that lacks the user's queued edits. Decision 5 of the UI port contracts still applies to the online-only rows. Local `VatMath`, `Numbering`, and `PaymentQr` results remain previews (decision 4) and are never written to the confirmed store.

### Confirmed state and the pending overlay

- The cache stores server responses only, keyed by workspace, entity, and id, with the server revision. Client code never writes a computed total, VAT amount, number, or status into it, and never replaces a cached record with a lower revision.
- A rendered record is the confirmed record plus its pending intents, shown as pending.
- The client never re-runs business logic to rebase an intent. When the server rejects one, the client keeps the user's input and shows the server's answer.

### Outbox intents

An intent records its kind, the workspace (or, for account preferences, the user) pinned at creation, the target id, a UUIDv7 `requestKey` minted once and reused on every retry, the `expectedRevision` for updates, the payload, attempts, `firstSentAt`, state, and creation time. `firstSentAt` is persisted before the first send.

- **Ordering.** One drainer per workspace. Intents drain in creation order per revisioned aggregate: the document, the Contact, or the `Workspace` for settings and branding, which share `Workspace.revision`. An intent waits while an earlier one on the same aggregate is pending, blocked, or stale.
- **Chaining.** An intent after a queued create takes the server id from the create's reply. A chained update takes its `expectedRevision` from the confirmed reply of the intent before it; the drainer never sends a revision the server has not returned. Once sent, an intent's payload is frozen. When the user discards or resolves a blocked or stale head, the intents behind it move to `Stale`.
- **Replies.**
  - 2xx writes the response into the cache and removes the intent.
  - 401 is `NeedsSignIn`.
  - 404 `NotFound{Workspace}` means the member lost access, because the server hides another workspace's records behind 404 (rule R2). The client wipes that workspace's cache and moves its intents to `Blocked` for export or discard. Any other 404 is `Blocked`.
  - 403 (role, scope, closed workspace, or `OriginRejected`), 422, 409 `document_locked`, `illegal_transition`, `duplicate`, or `idempotency_mismatch`, 413, and 428 are `Blocked`. For captures, a per-file 413 or attachment error marks that file `Rejected` as in section 6.
  - 412 is `Stale`. The reply carries only the current revision, so the client fetches the current record and shows it beside the user's input with the `StaleRevision` message. The intent is never resent with the new revision without the user.
  - Network errors, 429, and 5xx are `Backoff`.
- **Lost replies.** Updates carry `If-Match`, not a request key (rule C6). An update that was applied but whose reply was lost returns 412 on retry and lands in `Stale`, where the shown server record already contains the change. It is never applied twice.
- **Replay window.** The server keeps a request key for 24 hours from its claim (rule C3). The drainer stops replaying a create 22 hours after `firstSentAt`, or at once if the clock reads earlier than `firstSentAt`, and moves it to `Unconfirmed` for the user to check, because the server may have applied it and forgotten the key. Unsent intents and updates have no age limit.

### Server read-sync contract

The collection-sync work stream implements this contract on the server. The client depends on these properties:

1. **Collection ETags.** Every list the cache reads returns a strong `ETag` for that workspace collection. A request with a current tag in `If-None-Match` gets `304` with no body. Any create, update, archive, or delete in the collection changes the tag. A collection tag is not a row revision, and the client never sends one in `If-Match`.
2. **Workspace change feed.** The feed lists changes after a cursor. Feed positions become visible in commit order: after a client reads through position p, no change at or below p appears later. Core transactions run at READ COMMITTED, so a position assigned inside the writing transaction does not give this guarantee by itself. The client takes its starting cursor before its full list reads, and writes each page of changes with its new checkpoint in one IndexedDB transaction, so a crash cannot advance the checkpoint past unapplied changes. The feed runs the same `can` check as the record reads.
3. **Tombstones.** Hard and soft deletes appear in the feed as tombstones (`op: "delete"`) with id and revision. Archiving is an `upsert`, not a tombstone (core-ports S8 and 4.11), so the client refetches the archived record. When a checkpoint is older than the oldest retained change, the server says so, and the client drops that workspace's cache and rehydrates from full list reads.

### IndexedDB engineering invariants

1. **No yield inside a transaction.** A transaction deactivates when the task that created it ends, and Effect can yield to a macrotask when a fiber spends its operation budget. Create the transaction, issue every request, and attach `oncomplete`, `onerror`, and `onabort` in one synchronous function, run under `References.PreventSchedulerYield`. Put no Effect step, timer, or network call between creating a transaction and its last request. Network calls happen outside transactions: read, call the server, then write in a new transaction that compares before writing. Tests force yields with a low `MaxOpsBeforeYield`. The mobile capture adapter (`apps/mobile/src/platform/capture/indexed-db.web.ts`) attaches handlers in a later Effect step and must not be copied.
2. **Connection lifecycle.** One open function installs the handlers. `onversionchange` closes the connection synchronously, awaits nothing, and prompts a reload. Awaiting another tab inside it can deadlock against that tab's upgrade. `onblocked` shows "update pending". `onclose` fires only on abnormal closure: drop the handle, reopen with backoff, and treat the cache as suspect. Upgrades branch on `oldVersion`. `VersionError` from an older bundle puts the tab in read-only mode with a reload prompt. Safari reports a lost connection after backgrounding as `UnknownError`, which is handled like `onclose`.
3. **Fail-closed cross-tab coordination.** The drainer holds an exclusive `navigator.locks` lock named after its database. Without Web Locks the client persists no intents: queueable writes go straight to the server when online and are refused offline, and cached reads still work. An accepted intent that could never drain would be lost input. After each commit the writing tab posts the store name and a generation number on a `BroadcastChannel`, and other tabs re-read from IndexedDB. The channel carries notices, never data. Within a tab, `effect/reactivity/Reactivity` keys are invalidated after the transaction commits, never before.
4. **Durability and eviction.** Outbox transactions use `strict` durability. Cache transactions may use `relaxed` only after a measurement shows the need. The client calls `navigator.storage.persist()` after its first sync and treats the answer as advisory. Safari deletes script-writable storage after 7 days without user interaction, except for Home Screen web apps. The cache recovers by rehydrating when its database or checkpoint is missing. The outbox cannot be rebuilt, so the drainer sends intents as soon as it is online and the shell shows the count of unsynced intents.
5. **Shared origin with the mobile PWA.** The web app at `/` and the PWA at `/app/` share one origin and one IndexedDB namespace. Database names include the app, the user id, and the workspace id. The new stores do not reuse `kvitbit-expense-capture`. Sign-out waits until the user's outboxes are empty or the user discards them, then closes connections and deletes that user's databases, handling `blocked`. When a different user signs in, the client deletes the previous user's databases, outboxes included (see "Retention and shared devices"). Logout does not send `Clear-Site-Data: "storage"`, because it would delete every outbox on the origin without that check. Switching workspace keeps the other workspace's databases.

### Retention and shared devices

Cached records hold personal and financial data (customer names, addresses, VAT IDs, bank details), and so do queued intent payloads. The client does not encrypt them at rest: a key the same origin can read protects nothing from someone who can read the origin's storage, and WebCrypto at rest would only add a failure mode.

- **Lost session.** A lost session (the shell's report, an anonymous boot, a drain's 401, or another tab's `session` notice) wipes every cache on the origin and keeps the outboxes. The tab that sees the loss stamps every database with the time, once: a later loss never moves the stamp. The stamp lives outside the cache stores, so a cache wipe keeps it, and dropping the database deletes it.
- **Outbox expiry.** A stamped outbox expires at `max(newest intent's createdAt + 168 h, stamp + 72 h)`: a week after the user's last queued edit, and never sooner than three days after the loss. A sweep first re-dates a stamp or an intent dated ahead of the clock to the clock, so a clock set back stretches neither leg. A sweep drops expired databases on an anonymous boot, on every sign-in, and on each periodic tick while the tab is paused, holding the admission lock so no tab queues into a database between the check and the drop. A sign-in by the same user clears the stamp and resumes the outbox.
- **Another user.** A sign-in by a different user deletes the previous users' databases, outboxes included. Before sign-in, the sign-in screen shows a generic notice when any unexpired outbox exists on the origin: "This browser has unsynced changes. Sign in with the same account to send them; another account deletes them." The notice names no user, email, workspace, or count.
- **Shared device.** The sign-in screen offers an opt-in "shared device" checkbox, off by default; the browser remembers the choice in `KeyValue`, without user data. A shared-device sign-in marks the server session and gives it a session-only cookie (no `Max-Age` or `Expires`), so closing the browser ends it; the session itself lasts at most one day. Every tab learns the flag from the session and activates with `ephemeral`, and the activating tab's `activatedEphemeral` notice switches the user's other open tabs: the tab stays online only and writes nothing to IndexedDB. Reads skip the cache, writes go straight to the server, and nothing drains or syncs. Activation still drops other users' databases and wipes the user's own caches; an outbox the same user left from an earlier, normal session stays as it was, and its retention clock starts at the shared-device sign-out.
- **Session boundaries.** Sign-out posts its own `signedOut` notice: other tabs pause, wipe their caches and forget the user. A signing-in tab stays paused through its cleanup and posts `activated` before it drops other users' databases, so a tab holding the old user pauses and forgets it first. A tab that forgets its user, or hears that the session was lost, stamps that user's databases, and a paused tab stamps a database it queues into, so a database created after the loss still expires. Session notices carry a session epoch, an origin-wide counter in `localStorage` that tabs bump under one Web Lock, because a device clock can be set back. A tab handles session notices only between its own activations and ignores one older than the last boundary it applied (its own sign-in or sign-out, or a newer notice), so a stale notice never pauses, forgets or stamps the session that replaced it. A lost session marks no boundary, so a sign-out posted before it still makes the tab forget the user. A tab that hears its own user signed in again clears that user's stamps, as the signing-in tab does. A tab without a user refuses `LocalStore.write` and online writes with `Unauthorized`, a paused tab refuses direct and online writes the same way, and a drainer or queued write opens a database only for the tab's user and under the admission lock. A stale tab therefore neither recreates a dropped database for the wrong account nor sends one user's form under another user's cookie.

The mobile capture queue (`kvitbit-expense-capture`) keeps its own store and is outside these rules until it moves onto `LocalStore`.


### Placement

- `packages/ui-port/src/local/`, exported as `@kvitbit/ui-port/local`, holds the `LocalStore` `Context.Service`, the record and intent schemas, the ports its adapters implement, and the generic engine: the outbox reducer and cache planner (`outbox.ts`, `cache.ts`) and the drain, sync, read, and write logic over the ports (`engine/`). The engine stays pure Effect, runs in tests on the in-memory layers, and can serve mobile. It imports no DOM types and no transport.
- `apps/web/src/local/` holds only the browser adapters (IndexedDB, Web Locks, `BroadcastChannel`, storage, and the transport-bound remote) and the layers that compose them with the engine. It is the only web code that imports both IndexedDB and the transport. Its exports use domain types and typed errors (`StorageUnavailable`, `StorageQuota`, `StorageVersionChanged`, `StorageAborted`), so no IndexedDB type leaves the directory.
- Mobile keeps its native capture adapter. The PWA's capture queue moves onto `LocalStore` as one intent kind.

### Guarding

Each layer has a hole on its own, so all four apply.

1. **Effect requirements.** Shell code requires `ShellServices = LocalStore | LocalSession`; only composition roots and `apps/web/src/local/` require `KvitbitApi` or `HttpClient`. Page Commands require `PageServices = LocalStore`, and `RunApi.fromClient` provides only `LocalStore` to page operations. `LocalStore` passes online-only commands straight through to the server. Authentication flows reach Better Auth through `LocalStore.site`, and server rendering gets its own `LocalStore` layer. `Effect.serviceOption` does not add its service to `R`, which layer 3 covers.
2. **Transport subpath.** The client moves from `@kvitbit/ui-port/api` to `@kvitbit/ui-port/api/transport`, and neither the package root nor `./api` re-exports it. `./api` keeps the contracts. Only composition roots, `apps/web/src/local/`, and `apps/mobile/src/runtime/` import the transport.
3. **Biome.** `noRestrictedImports` rejects the transport subpath, `effect/http/*`, and `effect/http-api/*` in `apps/web/src` outside the adapter and shell allowlist, which includes all page, UI, and WebMCP code. It also rejects every relative import of the whole `apps/web/src/local` directory (IndexedDB, Web Locks, `KeyValue`, coordination, remote); the bare `@kvitbit/ui-port/local` port package stays importable. `noRestrictedGlobals`, set to error, rejects `fetch`, `XMLHttpRequest`, `indexedDB`, `caches`, `localStorage`, `sessionStorage`, `BroadcastChannel`, `WebSocket`, and `EventSource` outside the same allowlist. A GritQL rule catches member access through `globalThis`, `window`, `self`, and `navigator` (including `navigator.locks`, `navigator.storage`, `navigator.sendBeacon`, `BroadcastChannel`, `WebSocket`, and `EventSource`). A second rule flags `Effect.service`, `Effect.serviceOption`, `Effect.context`, `provideService`, `Context.get`, and `yield*` lookups of `KvitbitApi`, `HttpClient`, `LocalRemote`, `LocalPersistence`, `LocalCoordination`, `KeyValue`, or `LocalClock` outside `apps/web/src/local/` and the composition roots. `LocalSession` is left out on purpose: the shell looks it up, and the type split keeps pages from it. The engine in `packages/ui-port/src/local/` may name the port tags.
4. **Tests and models.** `apps/web/test/verify/tea-invariants.test.ts` scans all of `src/` for bare storage and transport globals, and calls inside Effect constructors get no exemption for them. An import reachability check fails when any path from `apps/web/src/{page,ui,webmcp}`, `packages/ui-port/src/local`, or `apps/mobile/src/features` reaches the transport subpath (or, from web pages, UI and WebMCP, any module in `apps/web/src/local`), which catches barrel re-exports. Mobile features stay under a named exemption until mobile moves to `LocalStore`, and a test fails once the exemption is no longer needed. The TLC model `formal/local-outbox/LocalOutbox.tla` covers the outbox across two tabs. Its invariants are per-aggregate ordering, create before edit, revisions the server returned, at most one create or apply per user decision under key reuse and lost replies, the 22 h replay cutoff, 412 → Stale, the PendingSync guard, Web Locks exclusion and no queueing without Web Locks. Eleven seeded mutants must each break one invariant. `localOutbox.replay.test.ts` plays TLC's shortest trace to each of eleven witness states on the real `LocalEngine` and compares the state after every step. The TLC model `formal/local-outbox/LocalCache.tla` covers the cache: the change-feed checkpoint only moves forward (compare-and-set), cursor_mismatch wipes and resyncs, a read that raced a checkpoint move lands stale, session loss wipes every cache and keeps the outboxes, and sign-out wipes both without dropping an intent it did not count. `localCache.replay.test.ts` replays twelve witnesses on the real engine. All four checks are registered in `formal/manifest.json`; the `verify-local-outbox` skill and its `AGENTS.md` row say when to run them and what they leave out. The reducer and engine tests in `packages/ui-port/test/local/` stay sampled tests, not verification.

Existing direct storage callers move to the `KeyValue` port before these rules become errors.

## Alternatives rejected

- **`effect/eventlog`.** It has no `expectedRevision`: overlapping writes resolve by entry id order, and `EventRow` merges fields last-write-wins, so a stale write to a financial field can be accepted. It cannot allocate gapless numbers (D1). It deduplicates by entry id, not by request key (C3). Identity is a shared key with no revocation, which does not fit workspace roles. Its projection and journal commit separately, so a crash can leave a projection write missing from the journal. Its remote speaks RPC over a WebSocket beside `KvitbitApi`, bypassing `If-Match` and `Idempotency-Key`. The modules are marked `@stability unstable`. It may back a future offline feature whose data belongs to one user only, behind `LocalStore` and after a spike.
- **CRDTs.** Two offline replicas can take the same next number, and no merge fixes that without coordination. Merged financial fields would bypass revision checks and server validation, while an issued document needs one authoritative version.
- **SQLite on WASM over OPFS.** No local query needs more than IndexedDB key ranges and indexes. It adds a WASM bundle and needs a dedicated worker for synchronous OPFS access. It shares the origin's quota and Safari's 7-day eviction, so it adds no durability.

## Consequences

- Draft, Contact, and settings edits show a pending state until the server confirms them, and stale or unconfirmed ones need the user.
- The read-sync contract is a server dependency: the cache ships behind the collection ETags, change feed, and tombstones.
- The Q9 line in the decision list of `docs/design/user-flows.md` still says other actions require connectivity, and its capture flow still points to "open question Q9"; this ADR supersedes both. The Expense capture flow described there and in `docs/design/http-mcp-contracts.md` is unchanged.
