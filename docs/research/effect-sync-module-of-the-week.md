# Effect Module of the Week: EventLog for local-first sync

**Read 2026-12-08.** Base `8cc335bf` on `feat/local-first-indexeddb-state`. Read-only research. Nothing in the repo, its git state or its dependencies was changed. This worktree has no `node_modules`, so nothing was installed, typechecked or run against Kvitbit code.

Citation convention: `src/eventlog/EventJournal.ts:814` means that file in the npm package `effect@4.2.0` (tarball `https://registry.npmjs.org/effect/-/effect-4.2.0.tgz`, whose sha512 matches `bun.lock:1379`). The same tree is at `https://github.com/Effect-TS/effect/tree/effect@4.2.0/packages/effect/src/eventlog`. Kvitbit paths are relative to the repo root.

## Answer

The module is `effect/eventlog`, featured as EventLog in Effect's Module of the Week series (module 9 of 9, last updated Nov 23, 2026). It is the only entry about syncing state between devices. Its IndexedDB backend is `EventJournal.layerIndexedDb` (or `EventJournal.makeIndexedDb`). There is no `EventJournalIndexedDb` export.

Kvitbit pins `effect` 4.2.0 in every workspace manifest that declares it, and that release ships `effect/eventlog`. The module is marked `@stability unstable`. Confidence: high on identification, API and storage facts. Medium on the fit verdict, which is inference.

Verdict: do not use EventLog for invoice numbers, revisions, payments, VAT or any workspace-shared record. Its model conflicts with the server-authoritative invariants. Keep the planned LocalStore outbox with per-row CAS and `Idempotency-Key`. Consider EventLog only for a per-user offline feature, after a spike behind the LocalStore port.

## Facts

### Module of the Week entry
- Series index, fetched 2026-12-08: `https://effect.website/module-of-the-week`. Entries are PersistedQueue, RcMap, five Cluster parts, HttpApi and EventLog. The index says each module starts as a blog post, is walked through at Effect Office Hours, and becomes a video.
- EventLog post: `https://effect.website/blog/module-of-the-week/event-log`. It is titled "Module #9 of 9" and imports `EventGroup`, `EventLog`, `EventJournal`, `EventLogRemote` and `EventRow` from `effect/eventlog`. Its demo uses `EventJournal.layerMemory`. Its only IndexedDB mention is a comment that a real app "could talk to SQLite or IndexedDB" behind the projection.
- Companion code, linked from the post and not fetched: `https://github.com/Effect-TS/office-hours/tree/main/packages/module-of-the-week/src/0009-event-log`.

### Kvitbit's installed version
- Every manifest that declares `effect` pins `4.2.0` (`package.json:89`, `packages/core/package.json:30`, `apps/server/package.json:36`, and the rest). `bun.lock:1379` locks `effect@4.2.0` with `sha512-F5lnrh...`. The npm tarball I downloaded has the same sha512.
- Not dependencies: `@effect/platform-browser`, `@effect/experimental`. Present: `@effect/platform-bun`, `@effect/platform-node`, `@effect/sql-pg`, `@effect/sql-pglite`, `@effect/ui`.
- npm `latest` is 4.2.1 (`https://registry.npmjs.org/-/package/effect/dist-tags`). `src/eventlog` is byte-identical in 4.2.0 and 4.2.1 (`diff -rq`). Reactivity differs in `Atom.ts` and `AtomRegistry.ts`, and persistence in `PersistedQueue.ts`. Nothing in the EventLog path requires an upgrade.

### Module path and stability
- `package.json` exports `./eventlog`, `./reactivity` and `./persistence`. The import path is `effect/eventlog`.
- The docs site uses `effect/unstable/eventlog/...`. The package and the repo tag have no `unstable/` segment. I did not resolve the difference.
- The repo tag lives in `Effect-TS/effect`. `Effect-TS/effect-smol` was last pushed 2026-07-14 and is not the source for 4.2.0.
- Module headers carry `@stability unstable` (`src/eventlog/EventJournal.ts:12`, `EventLogRemote.ts:11`, `EventLogEncryption.ts:9`, `EventLogServerEncrypted.ts:11`). `EventRow` and `HandlerTransaction` are `@since 4.0.6`.

### Journal and IndexedDB storage
- `EventJournal` (`EventJournal.ts:52-186`) stores committed entries and remote sync metadata. Its methods include `write`, `writeMany`, `writeFromRemote`, `writeRemoteAcks`, `nextRemoteSequence`, `changes`, `externalChanges` and `withLock`.
- `makeIndexedDb({ database? })` (`:814-818`) defaults to database `effect_event_journal`, opened at version 2 (`:819`). Its object stores are `entries` (keyPath `id`; indexes `id`, `event`, and `conflict` on `[event, primaryKey, id]`), `remoteEntryId` (keyPath `[remoteId]`), `entrySequence` (autoincrement, the upload checkpoint) and `entrySource` (`:820-838`). It requires a `Scope` (`:816`). `layerIndexedDb` wraps it (`:1240-1246`).
- The journal stores entries and replication state only. Projections are the app's job. The post's `Vault` is a `Map`.
- `makeMemory` keeps entries, remote state and locks in process memory (`:606`).

### Multi-tab behavior
- Locks: when `navigator.locks` exists, each store write takes `navigator.locks.request("<database>/<storeId>")`. Otherwise it falls back to an in-process `Semaphore(1)` per store (`:1163-1185`). Without Web Locks, nothing excludes other tabs.
- Notices: committed entries are posted on a `BroadcastChannel` named `effect/eventlog/EventJournal/<database>` (`:1139-1141`). Other tabs receive them as `externalChanges` (`:175`, `:805-808`). The receiving tab does not run handlers ("Handlers already ran in the committing tab", `EventLog.ts:1607-1613`). It only invalidates reactivity keys, so projections have to sit in storage the tabs share.

### Writes, handlers and transactions
- `EventLog.write` runs the handler and commits the entry only if the handler succeeds (`EventLog.ts:102-104`). `writeMany` uses one journal lock and one `HandlerTransaction` (`:120-122`).
- `HandlerTransaction` (`EventLog.ts:584-644`) wraps handlers. Unless the transaction and the journal share a database connection, the projection commits first and the journal commit is separate. A crash in between leaves a local write in the projection but missing from the journal (`:621-624`).
- The public `makeIndexedDb` options accept only a database name, and the connection is private (`EventJournal.ts:814-818`). An app therefore cannot make the two commits atomic through the public API. This is inference from that signature.
- Replay handlers must tolerate duplicates (`:620`). A remote entry that fails to decode, or whose handler fails, fails the whole batch. The library retries with backoff of up to 10 s, so that remote stays stalled until the app is fixed (`:600-611`).
- An IndexedDB transaction must not yield to the scheduler (`:625-630`). `@effect/platform-browser@4.2.0` sets `References.PreventSchedulerYield` inside its `withTransaction` method (`src/IndexedDbQueryBuilder.ts:2004-2022`, declared at `:134`). The EventLog doc's "withTransaction from @effect/platform-browser" refers to that method, not a standalone export.

### Conflicts, ordering and clocks
- Entry ids are UUID-v7-style bytes from the local clock. They are strictly ascending within a process and advanced past the store's latest id (`EventJournal.ts:372-384`). Ordering compares raw bytes (`src/eventlog/internal/conflicts.ts:5-13`).
- An incoming entry's `conflicts` are the stored entries with the same `event` and `primaryKey` and a greater id (`conflicts.ts:104-106`). The handler decides. The library does not merge by default (post).
- Clock skew: an imported id more than 24 hours ahead of the local clock is logged, not rejected (`EventJournal.ts:407-424`). `warnIfAhead` returns `Effect<void>`.
- `EventRow` (`EventRow.ts:1-12`) resolves conflicts per top-level field, last write wins. Nested objects are replaced whole. Decoders must accept all historical encodings (`:16-32`). Deleting a parent needs a marker (`:34-45`).

### Identity, encryption and key sharing
- `Identity` is `{ publicKey, privateKey }` (`EventLog.ts:661-664`). `encodeIdentityString` base64url-encodes JSON that includes the private key bytes (`:702-706`). The post pastes such a string into source for its demo. Do not copy that.
- The identity's `privateKey` is the root secret (`src/eventlog/internal/identityRootSecretDerivation.ts:105`). The AES-256-GCM entry key is SHA-256 over the label `effect/eventlog/identity/v1/encryption`, a zero byte and the root secret (`:17`, `:40-41`, `:50-59`). A second label (`:22`) seeds the Ed25519 signing key (`:70-72`).
- `EncryptedBatch` sends `entryIds` in plaintext for deduplication, authenticated with the store id (`src/eventlog/EventLogEncryption.ts:29-47`). Entry ids embed creation time, so the server learns when entries are written and how large the batches are.
- Revocation: a case-insensitive search of `src/eventlog` for `rekey`, `rotat` and `revok` finds nothing.
- Authentication is challenge-response with the derived signing key. The first verified key is bound to the identity, and a different later key is rejected (`src/eventlog/EventLogServer.ts:80-84`).

### Server options
- Encrypted, the documented default for browsers (`EventLogRemote.ts:6-9`): `EventLogServerEncrypted` stores ciphertext keyed by client public key and store id (`EventLogServerEncrypted.ts:4-8`). It wires only `getOrCreateSessionAuthBinding` (`:94-95`, `:1250`), not `authorizeIdentity`.
- Unencrypted: `EventLogServerUnencrypted` checks each write with `EventLogServerAuthorization.authorizeIdentity`, maps it to a server store through `StoreMapping`, and returns `Forbidden` or `Unauthorized` (`EventLogServerUnencrypted.ts:107-123`, `:168-174`, `:336`, `:365`).
- The unencrypted SQL adapter creates its tables at runtime with `CREATE TABLE IF NOT EXISTS` (`SqlEventLogServerUnencrypted.ts:78-190`). The SQL journal and encrypted SQL adapter also contain `CREATE TABLE` statements, which I did not read. The unencrypted adapter uses SQL Server lock hints such as `MERGE ... WITH (HOLDLOCK)` (`:313`) and `WITH (UPDLOCK, HOLDLOCK)` (`:347`).

### Reactivity
- `Reactivity` has `make`, `query`, `mutation`, `stream`, `invalidate` and `layer` (`src/reactivity/Reactivity.ts:147-469`). `EventLog.groupReactivity` registers keys per event (`EventLog.ts:1071-1090`). Queries re-run after the handler transaction and journal commit (`:1602-1604`).
- Kvitbit already imports `effect/reactivity/Reactivity` in a server test (`apps/server/test/runtime/no-queries-sql.ts:3,16`).

### Kvitbit's current state (at 8cc335bf)
- `apps/web` and `packages/ui-port` contain no references to `indexedDB`, `BroadcastChannel`, `navigator.locks` or `WebSocket` (rg). Mobile has IndexedDB and Web Locks: `apps/mobile/src/platform/capture/indexed-db.web.ts:9` and `capture-storage.web.ts:52-54`.
- Invariants: D1 numbering in the issuing transaction under a row lock (`docs/design/core-ports.md:805`; S3 at `:1482`). C2 `expectedRevision` conflicts (`:388`). C3 `requestKey` replay (`:389`). R1a `can` before any replay (`:290`).
- Database: `drizzle-orm 1.0.0-rc.5` (`packages/db/package.json:25`), with `@effect/sql-pg` alongside.
- Local-first plan, untracked: `docs/research/local-first-codebase-and-guards.md`. It proposes a LocalStore port (`:310-320`), an outbox with `Idempotency-Key` and per-row CAS (`:333-334`), Web Locks (`:335`), and placement in `packages/ui-port/src/local/` and `apps/web/src/local/` (`:341`). It also says local-first supersedes decision Q9 and needs an ADR (`:11`). I read only the cited lines of that doc.

## Inference

### Fit by requirement
- **Gapless numbering (D1, S3): no fit.** Numbers come from a row-locked counter in the issuing transaction. A device that appends events offline cannot assign a gapless number. Issuing stays an online server command.
- **CAS revisions (C2): no fit.** EventLog has no `expectedRevision`. Overlapping writes resolve by id order, and `EventRow` merges fields last-write-wins. A stale write to a field that no newer event touched is accepted. For financial fields the server must decide, so the local layer has to send CAS-checked commands.
- **Idempotency (C3): not provided.** EventLog dedupes by entry id (`writeFromRemote` returns `duplicateEntries`, `EventJournal.ts:128-130`), and ids are generated at write time (`:402`). It carries no request key. Keep the outbox's `Idempotency-Key`.
- **Authorization (R1a): no fit for workspace RBAC.** Anyone holding the identity string can decrypt the store and write to it. Nothing revokes that short of a new identity and re-encrypted history. The encrypted server has no authorization hook.
- **Multi-member workspaces: poor fit.** The model is one store per identity. A workspace either shares one root secret among members, which means no revocation and every member can sign as the store, or uses the unencrypted server's `StoreMapping` and `authorizeIdentity` with per-member identities. The second option is plausible but unverified.
- **Ordering: unsafe for money.** Concurrent winners depend on device clocks, and skew under 24 hours is not flagged.
- **Key management: a new problem.** The identity carries raw private key bytes (`EventLog.ts:661-664`, `:686-691`). A non-extractable WebCrypto key cannot serve as the root secret (inference). Kvitbit has no key management for cached data today (local-first doc `:352`).
- **Encryption is optional.** `EventLogRemote.ts:6-9` documents an unencrypted constructor. The Kvitbit server must read invoice data to enforce its invariants, so E2EE adds key management with little benefit for server-side records (inference).
- **Schema management: a second path.** The SQL adapters run their own DDL next to Drizzle (`packages/db/package.json:25`), which would need its own review.

### Partial use worth considering
- `Reactivity` for query invalidation after commit. It is already in the dependency graph, and the pattern matches EventLog's post-commit invalidation (`EventLog.ts:1602-1604`).
- `@effect/platform-browser@4.2.0` `IndexedDb` (typed tables, query builder, `withTransaction`) as the projection store behind LocalStore. Its peer range is `effect ^4.2.0`, which matches Kvitbit's pin. It is not a current dependency and needs its own evaluation.
- `KeyValueStore` for browser preferences, which the local-first doc inventories (`:359`). `KeyValueStore.layerMemory` is in core (`src/persistence/KeyValueStore.ts:406`), and `Persistence.layerKvs` (`src/persistence/Persistence.ts:1177`) builds a persistence layer on it. Low risk.
- EventLog's concurrency design is a useful reference for the Web Locks and TLC plan (local-first doc `:335-336`). It names what a cross-tab test must cover: per-store lock names, BroadcastChannel invalidation without handlers, and the non-atomic journal and projection commit.
- The transferable pattern is smaller: typed events grouped by primary key, and field-level merge for non-financial rows such as preferences (`EventRow`).

### Guarding
- Write authority: `EventLog` is a `Context.Service` exposing `write`, `writeMany`, `replay`, `entries` and `destroy` (`EventLog.ts:110-157`). `makeClient` requires `EventLog` in `R` (`:1762-1784`). Effect's `R` controls who can ask for the service, not what it can do with it. The enforceable boundary is provision: supply `EventLog` only inside an adapter layer, and have pages require only `LocalStore` (local-first doc `:310-320`).
- Origin-wide storage: any same-origin script can open the journal database and write rows, bypassing handlers and the journal. Per-user and per-workspace database names (local-first doc `:347`) help but do not block access.
- A second transport: `EventLogRemote` speaks RPC over WebSocket (`effect/rpc`, `effect/socket`). That is a network path beside `KvitbitApi` that would bypass the `If-Match` and `Idempotency-Key` checks.
- Lint and test rules would need to cover `effect/eventlog`, `effect/rpc`, `effect/socket`, `indexedDB`, `BroadcastChannel`, `navigator.locks` and `WebSocket` outside the adapter. The local-first doc proposes this (`:327-328`). Syntactic rules miss computed access such as `globalThis["indexedDB"]` (inference).
- Typing: the published `.d.ts` files name no DOM types in signatures. They mention `BroadcastChannel` only in a doc comment (`dist/eventlog/EventJournal.d.ts:464`), so importing the module from a no-DOM package should typecheck. I did not test that. The runtime code needs browser APIs, so it belongs in `apps/web`.

## Recommendation
1. Do not use EventLog for invoices, numbers, payments, VAT or any workspace-shared record. Keep the outbox, per-row CAS, `Idempotency-Key` and server commands from the local-first plan.
2. If a per-user offline feature comes later (drafts, notes, preferences), spike EventLog behind LocalStore. Cover two tabs under Web Locks, reload during replay, and how the identity string is stored without putting the root secret in source or plain storage.
3. Use `Reactivity` for invalidation when the local store is built.
4. Record the decision in an ADR, as the local-first doc asks (`:11`).

## Not verified
- No browser run. IndexedDB behavior, BroadcastChannel delivery and Web Locks semantics come from source, not tests.
- No Kvitbit typecheck, test or build. There is no `node_modules` in this worktree.
- EventLogRemote reconnection and retry, beyond the 10 s backoff claim in `EventLog.ts:600-603`.
- Encrypted server storage semantics beyond its header and session binding.
- SQL adapters against PostgreSQL. The unencrypted file contains SQL Server syntax, so dialect coverage needs checking.
- The office-hours companion repo was not fetched.
- The docs path `effect/unstable/eventlog` versus the package path `effect/eventlog` is unresolved.
- The GitHub compare `effect@4.2.0...effect@4.2.1` stopped at 300 files, so I diffed the npm tarballs instead.
- `PersistedCache`, `Atom` and `BrowserKeyValueStore` were not evaluated beyond their file locations.
- No separate "Module of the Week" index was found on YouTube or Discord. The effect.website series index is the source used.

## Sources
- `https://effect.website/module-of-the-week` (fetched 2026-12-08)
- `https://effect.website/blog/module-of-the-week/event-log` (fetched 2026-12-08)
- `https://registry.npmjs.org/effect/-/effect-4.2.0.tgz` and `effect-4.2.1.tgz`
- `https://registry.npmjs.org/-/package/effect/dist-tags` (latest 4.2.1)
- `https://registry.npmjs.org/@effect/platform-browser/4.2.0`
- `https://github.com/Effect-TS/effect/tree/effect@4.2.0/packages/effect/src/eventlog`
- Kvitbit paths as cited inline.
