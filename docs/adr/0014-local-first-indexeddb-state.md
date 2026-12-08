# ADR 0014. Local-first client state on IndexedDB

Status: Accepted

Date: 2026-12-08

Supersedes decision Q9, "Offline is a mobile capture queue only" ([UI port contracts](../design/ui-port-contracts.md), section 0 item 7 and section 6).

## Context

Q9 limited offline work to Expense photo and PDF captures on mobile. Every other web and mobile screen fetches on navigation, and every other write needs a connection. The web client has no local state layer. Pages reach the server through `KvitbitApi` in TEA Commands, a few sites make raw requests, and browser storage holds only preferences and small keys.

The server already has the write-side primitives an outbox needs: per-row revisions behind `If-Match` (core-ports rule C2) and `Idempotency-Key` replay (rule C3). Its read side lacks collection tags, a change feed, and tombstones, so a cache cannot see staleness or removals without refetching everything.

## Decision

The web client and the mobile PWA keep two stores in IndexedDB: a read-through cache of server-confirmed records and a durable outbox of user intents. The server stays the only authority for money, numbers, payments, VAT, and document lifecycle.

### What may be written offline

| Write | Offline | Reason |
|---|---|---|
| Edit a draft document (no number yet) | Queued intent | The server revalidates and recomputes totals and VAT on replay |
| Create or edit a Contact | Queued intent | Revisioned record, no cross-record invariant |
| Account and workspace settings | Queued intent | Revisioned records; issue reads them on the server only after they are confirmed |
| Expense photo or PDF capture | Queued intent | Keeps the section 6 queue semantics |
| Issue, send, cancel, correct, Payment Tax Document, Final Invoice, Credit Note | Online only | Gapless numbering (D1, S3) and lifecycle locks (S4) need the server transaction |
| Record or remove a payment | Online only | Payment rules lock the Proforma first (P2a) |
| Membership, roles, invitations, credentials | Online only | Policy runs on the server |

Decision 5 of the UI port contracts still applies to the online-only rows: they wait for the server. Local `VatMath`, `Numbering`, and `PaymentQr` results remain previews (decision 4) and are never written to the confirmed store.

### Confirmed state and the pending overlay

- The cache stores server responses only, keyed by workspace, entity, and id, with the server revision. Client code never writes a computed total, VAT amount, number, or status into it.
- A rendered record is the confirmed record plus its pending intents, shown as pending.
- The client never re-runs business logic to rebase an intent. When the server rejects one, the client keeps the user's input and shows the server's answer.

### Outbox intents

An intent records its kind, the workspace pinned at creation, the entity id, a UUIDv7 `requestKey` minted once and reused on every retry, the `expectedRevision` for updates, the payload, attempts, state, and creation time.

- One drainer per workspace. Intents for one entity drain in creation order, and an intent waits while an earlier intent for the same entity is blocked or stale.
- A chained update takes its `expectedRevision` from the confirmed response of the intent before it. The drainer never sends a revision the server has not returned.
- Replies map to states. A 2xx writes the response into the cache and removes the intent. 401 is `NeedsSignIn`. 403, 404, and 422 are `Blocked`. 412 or `Conflict{revision_changed}` is a new `Stale` state that keeps the input beside the current server record and shows the `StaleRevision` message; the intent is never resent with the new revision without the user. `Conflict{idempotency_mismatch}` is `Blocked`. Network errors, 429, and 5xx are `Backoff`.
- The server keeps request keys for 24 hours (rule C3, nightly housekeeping). A create intent that was sent without a recorded reply and whose first send is older than 24 hours is not replayed automatically, because the server may have applied it and forgotten the key. It moves to `Stale` for the user to check. Unsent intents and updates guarded by `If-Match` have no such limit.

### Server read-sync contract

The collection-sync work stream implements this contract on the server. The client depends on these properties:

1. **Collection ETags.** Every list the cache reads returns a strong `ETag` for that workspace collection. A request with a current tag in `If-None-Match` gets `304` with no body. Any create, update, archive, or delete in the collection changes the tag. A collection tag is not a row revision, and the client never sends one in `If-Match`.
2. **Workspace change feed.** The feed lists changes since a cursor. Each change entry commits in the same transaction as the row change, so a reader never sees a later change without the earlier ones. The client writes a page of changes and its new checkpoint in one IndexedDB transaction, so a crash cannot advance the checkpoint past unapplied changes. The feed runs the same `can` check as the record reads.
3. **Tombstones.** Deletes, archives, and other removals from a collection appear in the feed as tombstones with id and revision. When a checkpoint is older than the oldest retained change, the server says so, and the client drops that workspace's cache and rehydrates from full list reads.

A 403 on a workspace read or feed request means the member lost access. The client deletes that workspace's databases, including its outbox.

### IndexedDB engineering invariants

1. **No yield inside a transaction.** A transaction deactivates when the task that created it ends, and Effect can yield to a macrotask when a fiber spends its operation budget. Create the transaction, issue every request, and attach `oncomplete`, `onerror`, and `onabort` in one synchronous function, run under `References.PreventSchedulerYield`. Put no Effect step, timer, or network call between creating a transaction and its last request. Network calls happen outside transactions: read, call the server, then write in a new transaction that compares before writing. Tests force yields with a low `MaxOpsBeforeYield`. The mobile capture adapter (`apps/mobile/src/platform/capture/indexed-db.web.ts`) attaches handlers in a later Effect step and must not be copied.
2. **Connection lifecycle.** One open function installs the handlers. `onversionchange` closes the connection synchronously, awaits nothing, and prompts a reload. Awaiting another tab inside it can deadlock against that tab's upgrade. `onblocked` shows "update pending". `onclose` fires only on abnormal closure: drop the handle, reopen with backoff, and treat the cache as suspect. Upgrades branch on `oldVersion`. `VersionError` from an older bundle puts the tab in read-only mode with a reload prompt. Safari reports a lost connection after backgrounding as `UnknownError`, which is handled like `onclose`.
3. **Fail-closed cross-tab coordination.** The drainer holds an exclusive `navigator.locks` lock named after its database. Without Web Locks the outbox does not drain and the shell says why; reads still work. After each commit the writing tab posts the store name and a generation number on a `BroadcastChannel`, and other tabs re-read from IndexedDB. The channel carries notices, never data. Within a tab, `effect/reactivity/Reactivity` keys are invalidated after the transaction commits, never before.
4. **Durability and eviction.** Outbox transactions use `strict` durability. Cache transactions may use `relaxed` only after a measurement shows the need. The client calls `navigator.storage.persist()` after its first sync and treats the answer as advisory. Safari deletes script-writable storage after 7 days without user interaction, except for Home Screen web apps. The cache recovers by rehydrating when its database or checkpoint is missing. The outbox cannot be rebuilt, so the drainer sends intents as soon as it is online and the shell shows the count of unsynced intents.
5. **Shared origin with the mobile PWA.** The web app at `/` and the PWA at `/app/` share one origin and one IndexedDB namespace. Database names include the app, the user id, and the workspace id. The new stores do not reuse `kvitbit-expense-capture`. Sign-out waits until the user's outboxes are empty or the user discards them, then closes connections and deletes that user's databases, handling `blocked`. Logout does not send `Clear-Site-Data: "storage"`, because it would delete every outbox on the origin without that check. Switching workspace keeps the other workspace's databases.

Cached records hold personal and financial data (customer names, addresses, VAT IDs, bank details). This ADR does not encrypt them at rest; encryption is an open follow-up.

### Placement

- `packages/ui-port/src/local/`, exported as `@kvitbit/ui-port/local`, holds the `LocalStore` `Context.Service`, the record and intent schemas, and the pure reply-to-state decision. It imports no DOM types and no transport.
- `apps/web/src/local/` holds the IndexedDB adapter, the drainer, and the layer that binds the transport. It is the only web code that imports both IndexedDB and the transport. Its exports use domain types and typed errors (`StorageUnavailable`, `StorageQuota`, `StorageVersionChanged`, `StorageAborted`), so no IndexedDB type leaves the directory.
- Mobile keeps its native capture adapter. The PWA's capture queue moves onto `LocalStore` as one intent kind.

### Guarding

Each layer has a hole on its own, so all four apply.

1. **Effect requirements.** Shell code requires `ShellServices` (`KvitbitApi`, `HttpClient`). Page Commands require `PageServices = LocalStore`, and `RunApi.fromClient` provides only `LocalStore` to page operations. `Effect.serviceOption` does not add its service to `R`, which layer 3 covers.
2. **Transport subpath.** The client moves from `@kvitbit/ui-port/api` to `@kvitbit/ui-port/api/transport`. `./api` keeps the contracts. Only composition roots and `apps/web/src/local/` import the transport.
3. **Biome.** `noRestrictedImports` rejects the transport subpath and `effect/http/*` in page and UI code. `noRestrictedGlobals`, set to error, rejects `fetch`, `XMLHttpRequest`, `indexedDB`, `caches`, `localStorage`, and `sessionStorage` outside the adapter and shell allowlist. A GritQL rule catches member access through `globalThis`, `window`, `self`, and `navigator` (including `navigator.locks`, `BroadcastChannel`, `WebSocket`, and `EventSource`), and a second rule flags `Effect.service` and `Effect.serviceOption` lookups of `KvitbitApi` or `HttpClient`.
4. **Tests and models.** `apps/web/test/verify/tea-invariants.test.ts` scans all of `src/` for storage and transport globals, and calls inside Effect constructors get no exemption for them. An import reachability check fails when any path from `apps/web/src/{page,ui,webmcp}` reaches the transport subpath, which catches barrel re-exports. A TLC model in `formal/local-outbox/` covers per-entity ordering, revision compare-and-set with 412, key reuse across retries, the 24-hour replay limit, Web Locks exclusion, and the sign-out wipe. It is registered in `formal/manifest.json` with an `AGENTS.md` row.

Existing direct storage callers move to the `KeyValue` port before these rules become errors.

## Alternatives rejected

- **`effect/eventlog`.** It has no `expectedRevision`: overlapping writes resolve by entry id order, and `EventRow` merges fields last-write-wins, so a stale write to a financial field can be accepted. It cannot allocate gapless numbers (D1). It deduplicates by entry id, not by request key (C3). Identity is a shared key with no revocation, which does not fit workspace roles. Its projection and journal commit separately, so a crash can leave a projection write missing from the journal. Its remote speaks RPC over a WebSocket beside `KvitbitApi`, bypassing `If-Match` and `Idempotency-Key`. The modules are marked `@stability unstable`. It may back a future offline feature whose data belongs to one user only, behind `LocalStore` and after a spike.
- **CRDTs.** Two offline replicas can take the same next number, and no merge fixes that without coordination. Merged financial fields would bypass revision checks and server validation, while an issued document needs one authoritative version.
- **SQLite on WASM over OPFS.** No local query needs more than IndexedDB key ranges and indexes. It adds a WASM bundle and needs a dedicated worker for synchronous OPFS access. It shares the origin's quota and Safari's 7-day eviction, so it adds no durability.

## Consequences

- Draft, Contact, and settings edits show a pending state until the server confirms them, and stale ones need the user.
- The read-sync contract is a server dependency: the cache ships behind the collection ETags, change feed, and tombstones.
- The Q9 line in the decision list of `docs/design/user-flows.md` still says other actions require connectivity; this ADR supersedes it. The Expense capture flow described there and in `docs/design/http-mcp-contracts.md` is unchanged.
