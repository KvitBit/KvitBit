# Local-first state on IndexedDB

Read: 2026-12-08. Scope: architecture options for a local-first state layer in Kvitbit, the IndexedDB and browser behaviour that layer depends on, and how to make the layer the only path to browser storage. Source-based, no implementation spike. Repo state: `8cc335bf` on `feat/local-first-indexeddb-state`.

Method: `modern-web-guidance` searches for the five brief queries, run with `--skill-version 2026_11_26-0b45137d`. None of the retrieved guides (`privacy`, `security`, `performance`, `js`) has an IndexedDB section; the first three are cited. The `client-side-encryption` guide is gated as a volatile feature, so it was not retrieved and this report does not opt in. Other external claims come from the specifications, vendor documentation and project sources listed under Sources. Practitioner write-ups are labelled as such. Repo claims cite path and line. Inferences and unknowns are labelled.

## Recommendation

1. **Keep the scope the product already chose.** Offline work is limited to Expense captures (decision Q9: `docs/design/user-flows.md:1133`, `docs/design/ui-port-contracts.md:878`). A wider layer changes decisions 5 and 7 in `docs/design/ui-port-contracts.md` section 0. That is a user decision (section 6).
2. **Use a read-through cache and an intent outbox, with the server as the authority.** Cache confirmed records keyed by workspace and server revision. Queue user commands as intents carrying `Idempotency-Key` and `expectedRevision`. Render confirmed state plus a pending overlay. Do not use CRDTs for invoices. Do not add SQLite-on-WASM until a local query need is shown.
3. **Keep money, numbers and lifecycle changes server-confirmed.** Issue, number allocation, Payment Tax Document and Final Invoice transitions, corrections, payments and permission changes must not run from a local copy, not even on rebase. Replicache's docs say that mutations can "calculate a different effect when they run during rebase", which a numbering or VAT step cannot tolerate.
4. **One storage port, one adapter per app, enforced by lint.** Define the port as Effect services in `packages/ui-port`. Put the IndexedDB adapters in one directory per app. Add a GritQL rule in the style of `lint/no-direct-process-env.grit` that rejects storage globals and IDB types everywhere else. The existing static scan does not catch this (section 4.2).
5. **Fix the existing IndexedDB wrapper before building on it.** It keeps one connection for the page lifetime and never replaces it. It sets no `onversionchange` or `onclose` handler, pins schema version 1, and splits transaction creation from its completion handlers across Effect steps.
6. **Design for eviction.** Safari deletes script-writable storage, IndexedDB included, after 7 days without user interaction, unless the app is a Home Screen web app. Upload captures promptly and show the unsynced count.
7. **Namespace and wipe.** Key databases by user and workspace. Close connections, then delete, on logout and workspace switch.

Highest-risk pitfalls, in order: (a) transactions that cross an Effect yield (section 2.1); (b) an upgrade blocked by a stale tab that never closes its connection (2.2); (c) silent loss of queued captures on Safari (2.3); (d) cross-tab locking that fails open when `navigator.locks` is missing (2.2); (e) a static guard that only checks four globals in page files (4.2); (f) no per-user isolation of cached data (2.6).

## Repo baseline

| Location | What it does | Assessment |
|---|---|---|
| `apps/mobile/src/platform/capture/indexed-db.web.ts:5-30` | Opens `kvitbit-expense-capture` at version 1. Caches the connection promise in `opening` for the page lifetime and resets it only when connect fails (`:17-21`). Sets `onupgradeneeded`, `onsuccess` and `onerror` only. | No `onversionchange`, `onclose` or `onblocked` handler. Nothing replaces a connection the browser closes. |
| `indexed-db.web.ts:32-62` | `inIndexedStore` creates the transaction and request inside `tryPlatform` (`:45-47`), then attaches `oncomplete` and `onabort` in a later `Effect.callback` after a `flatMap` (`:49-61`). | Correctness depends on the scheduler not yielding between the two steps (section 2.1). |
| `apps/mobile/src/platform/capture/capture-storage.web.ts:38-47` | `save` reads the scope's value inside a `readwrite` transaction, writes only if it equals `previous`, and otherwise aborts. | The compare-and-set shape is right. A stale write reaches callers as a generic `PlatformOperationFailed` (`indexed-db.web.ts:52-58`), indistinguishable from a storage error. |
| `capture-storage.web.ts:49-56` | `lock` runs the work unlocked when `navigator.locks` is undefined. | Cross-tab exclusion disappears silently on those browsers. |
| `apps/mobile/src/platform/capture/capture-storage-port.ts:2-4` | Port is Promise-typed: `load`, `save(scope, value, previous)` and `lock` over one serialized string per scope. | `docs/design/ui-port-contracts.md:868` specifies an Effect port with `load` returning jobs, `put(job)` and `remove(id)`. Code and design have drifted. |
| `apps/web/src/app/browser.ts:54-72` | Effect-wrapped `readSessionStorage` and `writeSessionStorage`, used by `notifications.ts:110,177`. | The intended helper pattern, already used once. |
| `apps/web/src/app/prefs.ts:90,99`, `last-workspace.ts:42,59`, `report-export.ts:24,33,40` | Call `globalThis.localStorage` directly. | Bypass the helper pattern. The static scan does not flag them (4.2). |

Design intent already on record:
- `docs/design/ui-port-contracts.md` section 0, item 6: platform reach, storage included, goes through `Context.Service` ports; `ui-port` never imports the DOM.
- Item 5: issue, send, cancel, correct, Final Invoice, Payments and Expense saves wait for the server. Only reversible flags are optimistic.
- Item 7 and section 6: offline means the mobile capture queue only.
- `docs/design/ui-port-contracts.md:867`: `KeyValue` port for caches only (last workspace, cached preferences, cached theme), `localStorage` on web.
- `docs/design/http-mcp-contracts.md:19-20`: `ETag` revisions, `If-Match` on revisioned writes, `Idempotency-Key`. `:341` pins keys to `^[A-Za-z0-9_-]{8,128}$`. `:466`: attachments are idempotent by content hash.
- `docs/design/core-ports.md:388` (C2 revision check), `:1481-1483` (S2 row locks and revisions, S3 numbering, S4 lock order), `:1486` (S7 tenancy).

Versions: `effect` 4.2.0 at `apps/web/package.json:30`, `apps/mobile/package.json:33` and `packages/core/package.json:30`. Biome 2.6.9 at `package.json:78`. `bun.lock:1559` pins `idb@8.0.3`, but no workspace package declares or imports it.

## 1. Architecture models and trade-offs

### 1.1 Options compared

| Model | Offline writes | Who enforces business invariants | Main cost | Fit for Kvitbit |
|---|---|---|---|---|
| Raw IndexedDB object stores | Local transactions | Client code only | Every item in section 2 falls on the team | Fits the Q9 queue and small caches. Not a sync design. |
| Read-through cache plus outbox, server authoritative (Replicache, PowerSync, Linear model) | Queued intents, replayed to the server | Server | Rejections, conflict UI, schema drift | Best fit. Matches decisions 5 and 7. |
| CRDT documents (Automerge, Yjs) | Merged on sync | None guaranteed | Convergence is not business correctness | Not for invoices. Possibly for free text. |
| SQLite on WASM (OPFS, wa-sqlite; LiveStore) | Local SQL transactions | Local only | OPFS needs a Worker; Safari below 17 is incompatible with the OPFS VFS | Defer. Revisit when local queries over large data are a requirement. |
| Managed engines (Replicache and Zero, PowerSync, Electric, LiveStore) | Depends on the engine | Server, through your endpoint | Dependency, hosting, upload endpoint | Build-or-buy decision for the user (section 6). |

Sourced facts behind the table:
- Replicache: mutators run optimistically on the client and again on the server at push. A pull "discards any pending mutations it has for each client with id ≤ lastMutationID", then rebases the rest on the new state ([Replicache, how it works](https://doc.replicache.dev/concepts/how-it-works)).
- PowerSync: local writes go to an upload queue. Your `uploadData()` handler must call `.complete()`; if it throws, the SDK retries after a configurable delay, default 5 seconds ([writing data](https://docs.powersync.com/client-sdks/writing-data); [client-side integration](https://docs.powersync.com/configuration/app-backend/client-side-integration)).
- Electric: "Electric does read-path sync... Electric does not do write-path sync." Writes need your own endpoint ([writes guide](https://electric-sql.com/docs/guides/writes)).
- Zero: its replication doc ties the SQLite replica to `zero-cache`. The retrieved text does not describe the client's store ([Zero, replication](https://zero.rocicorp.dev/docs/debug/replication)).
- LiveStore: "a reactive embedded SQLite database powered by real-time sync (via event-sourcing)" ([README 0.4.0](https://cdn.jsdelivr.net/npm/@livestore/livestore@0.4.0/README.md)).
- Yjs: the `y-indexeddb` provider stores shared data persistently in the browser ([y-indexeddb](https://github.com/yjs/y-indexeddb)).
- SQLite WASM: "OPFS is only available in Worker-thread contexts, not the main UI thread." Safari versions below 17 are "incompatible with the current OPFS VFS implementation... for which there is no workaround" ([SQLite WASM persistence](https://sqlite.org/wasm/doc/trunk/persistence.md)).
- Ink & Switch: CRDTs "have the potential to be a foundational technology for realizing local-first software." The seven ideals include "The network is optional" ([Local-first software](https://www.inkandswitch.com/essay/local-first/)). The retrieved text does not discuss invariants.
- Linear: "Each client maintains a local database so that creating an issue... doesn't require a network round trip." A client offline for a few hours can return hundreds of thousands of sync actions behind, so sync is checkpoint-based ([delta sync read path](https://linear.app/now/rebuilding-delta-sync-read-path)).

### 1.2 Financial invariants and offline writes

Constraints in this repo:
- C2: mutations of existing aggregates take `expectedRevision`; a mismatch fails with `Conflict{revision_changed}` (`docs/design/core-ports.md:388`). HTTP maps it to 412 with the current `ETag`, and to 428 when `If-Match` is missing (`docs/design/http-mcp-contracts.md:414-416`).
- S3: numbering takes a counter lock, allocates from `numbering_counters`, and inserts into insert-only `number_reservations`, so a number is never reused (`core-ports.md:1482`).
- S4: lock order is root document, dependent documents, then counters (`core-ports.md:1483`). P2a: recording a payment locks the Proforma first (`core-ports.md:859`).
- Section 0, item 4 of `ui-port-contracts.md`: editors run `VatMath`, `Numbering`, `PaymentQr` and `StatutoryText` locally as previews, and the server's `preview` replaces them.

Why this constrains the design:
- Concurrent offline replicas cannot allocate unique gapless numbers through a merge. Bailis et al. write that "uninhibited coordination-free execution can compromise application correctness, or consistency", and frame the test as invariant confluence, which "determines whether an application requires coordination for correct execution" ([arXiv:1402.2237](https://arxiv.org/abs/1402.2237)). Inference: two offline replicas can each allocate the same next number, and no merge fixes that without coordination. I did not check the paper's examples against this exact case.
- A re-run mutator can return a different result. Replicache describes this as "possible and common" ([how it works](https://doc.replicache.dev/concepts/how-it-works)). A rebased issue or VAT step could therefore produce a different number or total without anyone noticing.

Proposed split (inference from the repo rules above):

| Operation | Offline? | Basis |
|---|---|---|
| Capture an Expense photo or PDF | Yes, queued with `requestKey` and a pinned workspace | Q9; `ui-port-contracts.md` section 6.1 |
| Edit a draft that has no number | Possible as an intent with `expectedRevision`; the server validates on replay | C2. Extends decision 5's optimistic path to money-adjacent data, so it needs a user decision |
| Issue, allocate a number, create a PTD or Final Invoice, cancel, correct | No, server only | S3, S4; lifecycle rules (`verify-numbering` and `verify-document-lifecycle` skills) |
| Record a payment | No, server confirmed. A queued payment would show as unconfirmed | P2a; `core-ports.md:859` |
| Permissions, membership, invitations | No | Policy is server side (`verify-auth-policy` skill) |
| Read cached invoices, contacts, price lists | Yes, read-only, revision-tagged | C2 revisions; tolerant of eviction |
| VAT preview | Yes, as a preview only, never stored as a fiscal value | Section 0, item 4 |

## 2. IndexedDB hard problems

### 2.1 Transaction lifetime and async boundaries

Sourced facts:
- Deactivation is tied to the task. The spec's note: "They ensure that transactions created by a script call to transaction() are deactivated once the task that invoked the script has completed" ([IndexedDB 3.0](https://www.w3.org/TR/IndexedDB/), transaction lifecycle).
- Auto-commit: "If no new requests are placed when the transaction is active, and there are no other outstanding requests, the transaction will automatically commit" ([MDN, IDBTransaction](https://developer.mozilla.org/en-US/docs/Web/API/IDBTransaction)).
- The idb README says an IDB transaction auto-closes once it has nothing left to do after microtasks have been processed. Its example awaits `fetch()` between two operations, and then "the transaction closes while the browser is fetching, so `store.put` fails" ([idb](https://github.com/jakearchibald/idb)).
- Dexie: code outside its transaction zone, such as a `setTimeout` callback, is marked "NOT WITHIN ZONE! (because Dexie's zone system does not support setTimeout())" ([Dexie.transaction()](https://dexie.org/docs/Dexie/Dexie.transaction())).
- Scheduling: "A read/write transaction tx can start when there are no transactions which: Were created before tx; and have overlapping scopes with tx; and are not finished." A read-only transaction waits only for earlier read/write transactions ([IndexedDB 3.0](https://www.w3.org/TR/IndexedDB/), scheduling). One stuck transaction delays later overlapping work.
- Cancellation: `IDBRequest` exposes `result`, `error`, `source`, `transaction`, `readyState` and two event handlers, with no cancel method. `transaction.abort()` is the only stop, and it throws `InvalidStateError` once the transaction is committing or finished ([IndexedDB 3.0](https://www.w3.org/TR/IndexedDB/), IDL and abort steps).
- Effect: the default scheduler is `MixedScheduler` in `"async"` mode (`packages/effect/src/Scheduler.ts:80,227`, from `main`, package 4.2.1). It schedules with `setImmediate` when present, then `MessageChannel`, then `setTimeout` (`Scheduler.ts:157-173`). Its comment says browsers clamp nested `setTimeout(f, 0)` calls to 4ms (`Scheduler.ts:118`). `MaxOpsBeforeYield` is the operation budget before a fiber yields to the scheduler (`Scheduler.ts:345`) ([Effect, Scheduler.ts](https://github.com/Effect-TS/effect/blob/main/packages/effect/src/Scheduler.ts)). The pinned 4.2.0 source was not checked.

Analysis:
- Microtask-only continuations are generally safe, per the idb README. Macrotask boundaries are not. Effect can yield through macrotasks when a fiber reaches its budget. A transaction whose creation and requests sit in different Effect steps can therefore be deactivated mid-flight. The failure depends on load, so small tests pass and production fails.
- `indexed-db.web.ts:45-52` has this shape: `tryPlatform` creates the transaction and request (`:45-47`), a `flatMap` passes them on (`:49`), and an `Effect.callback` attaches `oncomplete` and `onabort` (`:50-52`). If the fiber yields between creation and attachment, the browser can run the request and commit during the yield. The `complete` event then fires with no listener, and the Effect never resumes. The open path has the same gap: `indexedDB.open` is called at `:9`, and the handlers are attached in a later `Effect.callback` (`:10-16`), so an early success event is lost. Inference: both paths can hang under scheduling pressure. Not reproduced.
- `tryPlatform` (`apps/mobile/src/platform/platform-effect.ts:9-10`) maps every synchronous throw to `PlatformOperationFailed` with an unknown cause. Callers cannot tell `TransactionInactiveError`, `ConstraintError` and `QuotaExceededError` apart.
- Interruption: an interrupted Effect does not stop an issued IDB request. Inference from the IDL: the only stop is aborting the transaction, which abandons every request in it.

Rules:
- Create the transaction and attach its handlers in one synchronous function. Put no Effect step, `yieldNow`, timer or network call between creation and the last request.
- When the decision is pure, read, decide in memory, then write in the same transaction. Do the compare inside the write transaction, as `capture-storage.web.ts:38-47` does.
- Test with forced yields: provide `MaxOpsBeforeYield` at a low value in the test layer, after checking the pinned version's API.
- Explicit `commit()` ends a transaction early (MDN: available across browsers since September 2021, [MDN, IDBTransaction.commit()](https://developer.mozilla.org/en-US/docs/Web/API/IDBTransaction/commit)). It does not fix async gaps.

### 2.2 Multi-tab coordination

Versions and handlers:
- "The blocked event fires if other clients still hold a connection to the database after their versionchange events have fired" ([IndexedDB 3.0](https://www.w3.org/TR/IndexedDB/), example). The spec's example reacts to `versionchange` by closing the connection, for instance by reloading the page ([MDN, versionchange](https://developer.mozilla.org/en-US/docs/Web/API/IDBDatabase/versionchange_event); [MDN, blocked](https://developer.mozilla.org/en-US/docs/Web/API/IDBOpenDBRequest/blocked_event)).
- The idb library offers `blocked`, `blocking` and `terminated` callbacks. `terminated` is called "if the browser abnormally terminates the connection, but not on regular closures like calling `db.close()`" ([idb](https://github.com/jakearchibald/idb)).
- The `IDBDatabase` interface has event handlers for `abort`, `close`, `error` and `versionchange` only ([IndexedDB 3.0](https://www.w3.org/TR/IndexedDB/), IDL). No event reports another connection's commit.

Analysis:
- The repo wrapper has no `onversionchange`. An upgrade in another tab is blocked by this tab's connection, which never closes. Inference: the blocked tab keeps running with no signal.
- Deadlock pattern (inference): tab A's `versionchange` handler awaits a reply from tab B over `BroadcastChannel`, while B's upgrade waits for A's connection. Rule: the handler closes the connection synchronously and awaits nothing.
- Deleting a database has the same blocking rule. The idb `deleteDB` `blocked` callback runs when "there are open connections that don't close in response" ([idb](https://github.com/jakearchibald/idb)).
- Stale reads: with no commit event, each tab's in-memory state can go stale silently. Invalidate with `BroadcastChannel`, or re-read on focus and on the server revision.

Coordination primitives:
- `BroadcastChannel`: "Sends the given message to other BroadcastChannel objects set up for this channel" ([HTML, web messaging](https://html.spec.whatwg.org/multipage/web-messaging.html)). The MDN compatibility table embedded on that page lists Firefox 38+, Safari 15.4+ and Chrome 54+. Use it to notify, never as storage.
- Web Locks: exclusive by default. `ifAvailable` grants the lock "only if it can be without additional waiting". `steal` releases current holders, whose `released` promises reject with `AbortError`. "The lock is automatically released when the task completes" ([W3C, Web Locks](https://w3c.github.io/web-locks/)). MDN lists it as Baseline, widely available since March 2022 ([MDN, Web Locks API](https://developer.mozilla.org/en-US/docs/Web/API/Web_Locks_API)).
- Repo: `capture-storage.web.ts:52-53` runs unlocked when `navigator.locks` is absent. For writes that touch money or numbers, fail closed instead.
- Back-forward cache: browsers "will generally not attempt to cache pages in the middle of an IndexedDB transaction" ([web.dev, bfcache](https://web.dev/articles/bfcache)).
- Safari: WebKit bug 202705 is titled "IndexedDB: on-going IDBTransaction is not active any more after process is suspended" ([WebKit 202705](https://bugs.webkit.org/show_bug.cgi?id=202705)). Bug 273827 is "REGRESSION (iOS 17.4): IndexedDB failing with 'UnknownError: Connection to Indexed Database server lost.'" ([WebKit 273827](https://bugs.webkit.org/show_bug.cgi?id=273827)). Treat backgrounding as a connection-loss event.

### 2.3 Durability, eviction and browser quirks

- Scope: "In most cases, browsers manage stored data per origin" ([MDN, storage quotas](https://developer.mozilla.org/en-US/docs/Web/API/Storage_API/Storage_quotas_and_eviction_criteria)).
- Modes: a bucket is "best-effort" or "persistent", and starts best-effort ([WHATWG, Storage Standard](https://storage.spec.whatwg.org/)). Best-effort data persists while the origin is under quota, the device has space, and the user has not deleted it ([MDN](https://developer.mozilla.org/en-US/docs/Web/API/Storage_API/Storage_quotas_and_eviction_criteria)).
- `navigator.storage.persist()` "returns a Promise that resolves to true if permission is granted and bucket mode is persistent" ([MDN, persist()](https://developer.mozilla.org/en-US/docs/Web/API/StorageManager/persist)).
- Who decides: Firefox shows a prompt. "Safari and most Chromium-based browsers... automatically approve or deny the request based on the user's history of interaction with the site and do not show any prompts" ([MDN](https://developer.mozilla.org/en-US/docs/Web/API/Storage_API/Storage_quotas_and_eviction_criteria)). Conflict: the Storage Standard's prose describes a permission request, which these browsers do not show. Reported, not resolved.
- `navigator.storage.estimate()` returns usage and quota ([MDN, estimate()](https://developer.mozilla.org/en-US/docs/Web/API/StorageManager/estimate)).
- Chrome's Storage Buckets API, "available as of Chromium 122", makes eviction under heavy memory pressure more predictable ([Chrome, Storage Buckets](https://developer.chrome.com/docs/web-platform/storage-buckets)).
- Safari's 7-day cap: "ITP deletes all cookies created in JavaScript and all other script-writeable storage after 7 days of no user interaction with the website". IndexedDB is on the list ([WebKit, Tracking Prevention](https://webkit.org/tracking-prevention/)). The same page says the first-party domain of a Home Screen web app "is exempt from ITP's 7-day cap".
- QuotaExceededError: used "if the operation failed because there was not enough remaining storage space, or the storage quota was reached and the user declined to give more space" ([IndexedDB 3.0](https://www.w3.org/TR/IndexedDB/)).
- Abnormal close: the `close` event "only fires if the connection closes abnormally, e.g. if the storage key's storage is cleared, or there is corruption or an I/O error" ([IndexedDB 3.0](https://www.w3.org/TR/IndexedDB/), note).
- Durability hints: `"strict"`, `"relaxed"` and `"default"`. Relaxed means committed once changes reach the operating system "without subsequent verification" ([IndexedDB 3.0](https://www.w3.org/TR/IndexedDB/), `IDBTransactionDurability`).
- Private browsing: "browsers may apply different quotas, and stored data is usually deleted when the private browsing mode ends" ([MDN](https://developer.mozilla.org/en-US/docs/Web/API/Storage_API/Storage_quotas_and_eviction_criteria)). WebKit's Tracking Prevention page says Private Browsing uses "a new ephemeral session for each tab the user opens" and documents "Partitioned Third-Party Storage" ([WebKit, Tracking Prevention](https://webkit.org/tracking-prevention/)). Firefox bug 1639542, "Support IndexedDB in Private Browsing Mode (with encrypted disk storage)", is "RESOLVED FIXED"; its shipped behaviour was not checked ([Bugzilla 1639542](https://bugzilla.mozilla.org/show_bug.cgi?id=1639542)). SQLite warns that in incognito and guest modes "storage capabilities might be adversely affected, e.g. with lower quotas or a complete lack of persistence" ([SQLite WASM persistence](https://sqlite.org/wasm/doc/trunk/persistence.md)).
- Clear-Site-Data: the `storage` directive removes DOM storage, which MDN lists as including IndexedDB ([MDN, Clear-Site-Data](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Clear-Site-Data)). MDN's compatibility data lists the header as supported in Safari from version 17 ([browser-compat-data](https://raw.githubusercontent.com/mdn/browser-compat-data/main/http/headers/Clear-Site-Data.json)).

Analysis:
- Eviction is the main data-loss path for queued captures on Safari. The queue is data of record that exists only on the device. It needs upload on capture and a visible unsynced count, not a reliance on the browser keeping it.
- A cache can be rebuilt from the server; an outbox cannot. Separate them. Rebuild the cache after `close`, `terminated`, or repeated `UnknownError`. Block logout until the outbox is empty or the user discards it explicitly.
- Call `persist()` after the first successful sync. Treat the result as advisory, since the browsers above decide on their own.

### 2.4 Schema migrations and version skew

- An upgrade transaction "can't be manually created, but instead is created automatically when an upgradeneeded event is fired" ([IndexedDB 3.0](https://www.w3.org/TR/IndexedDB/)).
- "VersionError: An attempt was made to open a database using a lower version than the existing version" ([IndexedDB 3.0](https://www.w3.org/TR/IndexedDB/)).
- The repo opens version 1 and creates its store in `onupgradeneeded` without checking `oldVersion` (`indexed-db.web.ts:9-12`). A version-2 bundle needs `oldVersion` branches. An older tab that still opens version 1 after a newer bundle has upgraded the database gets `VersionError`. That is the rolling-deploy failure.

Recommendation: keep `schemaVersion` and an app data version in a meta store. Key upgrade functions on `oldVersion`. On `VersionError`, enter read-only mode and prompt a reload. On `blocked`, show "update pending" instead of spinning.

### 2.5 Performance and indexing

- Values are stored by value. "Record values are Records output by the StructuredSerializeForStorage operation" ([IndexedDB 3.0](https://www.w3.org/TR/IndexedDB/)). A value that cannot be cloned fails with `DataCloneError`. Every read and write copies.
- Key ranges: "A key range is a continuous interval over some data type used for keys" ([IndexedDB 3.0](https://www.w3.org/TR/IndexedDB/)). Query by key range or index instead of scanning a whole store.
- Cursors cost more than bulk reads. Nolan Lawson's benchmarks compare a pagination technique with plain cursors. He reports relaxed durability as "the most significant way to improve write performance", with explicit transaction commits giving a smaller gain, and notes that it was then available in Chrome and in Safari Technology Preview 130. A 2025 update in the post says a `getAllRecords` API now resolves some of these issues ([Lawson, 2021](https://nolanlawson.com/2021/08/22/speeding-up-indexeddb-reads-and-writes/)).
- Main thread: the performance guide says "Any JavaScript execution exceeding 50ms should be split" (modern-web-guidance `performance`, "Interaction to Next Paint (INP) & Main Thread Unblocking" section, DOs).
- Reactive layer: Effect's `SubscriptionRef.changes` is `Stream.fromPubSub(self.pubsub)` ([Effect, SubscriptionRef.ts:166](https://github.com/Effect-TS/effect/blob/main/packages/effect/src/SubscriptionRef.ts)). The UI can subscribe to a `SubscriptionRef`, with IDB behind it as persistence.

Analysis:
- Keep records small. Put attachments in a separate blob store, as the repo already does with `idb:` references (`apps/mobile/src/platform/capture/blob-store.web.ts:3`).
- One transaction per user action. Inference: this bounds lock hold time and scheduling wait (2.1).
- Use `relaxed` only for caches that can be refetched. Keep `strict` for the outbox, as the repo does (`capture-storage.web.ts:18`).

### 2.6 Security and tenant isolation

- The origin is the isolation boundary (MDN, above). Every user of a shared browser profile shares one IndexedDB namespace on that origin.
- OWASP: "it's recommended to avoid storing any sensitive information in local storage where authentication would be assumed" ([OWASP, HTML5 Security Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/HTML5_Security_Cheat_Sheet.html)).
- modern-web-guidance `privacy`: "DON'T store sensitive tokens or PII in `localStorage`, as it is accessible by any embedded script."
- modern-web-guidance `security`: send `Clear-Site-Data: "cookies", "storage", "cache"` on logout endpoints. Omitting a directive "leaves active session cookies, Web Storage state, or cached authenticated pages behind."

Analysis:
- Name databases with user and workspace identifiers. Delete them on logout and on workspace switch. Close connections before deleting, and handle `blocked`.
- Invoice data is personal and financial data: customer names, addresses, VAT IDs, bank details. A cache makes the browser a copy of it. That is a user decision (section 6). Inference: if cached data is encrypted, the key must not survive logout in the same store. The encryption options were not checked (section 8).

## 3. Reactive state and consistency

### 3.1 Single writer and optimistic overlay

- Replicache rebases pending mutations on each pull and "reveals the new branch to the app" ([how it works](https://doc.replicache.dev/concepts/how-it-works)).
- PowerSync serializes local writes into an upload queue drained by your `uploadData()` ([writing data](https://docs.powersync.com/client-sdks/writing-data)).
- Linear keeps a local database and syncs by checkpoint ([delta sync read path](https://linear.app/now/rebuilding-delta-sync-read-path)).

Recommendation:
- One writer per outbox, selected with Web Locks. Fail closed when Web Locks is missing.
- Confirmed state comes only from server responses. The rendered view is confirmed state plus pending intents.
- Do not re-run financial logic on the client during rebase. The client resubmits the intent and renders the server's answer. This is the main departure from Replicache's model (inference from the rebase description above).

### 3.2 Drift, rejections, conflicts and cold start

Repo contract:
- A stale write maps to the `StaleRevision` message (`docs/design/http-mcp-contracts.md:449`). 412 carries the current `ETag` (`:414`).
- `Idempotency-Key` maps to `RequestOptions.requestKey` (`:20`).

External fact:
- Stripe: "For API v1, you can remove keys from the system automatically after they're at least 24 hours old. We generate a new request if a key is reused after the original is pruned" ([Stripe, idempotent requests](https://docs.stripe.com/api/idempotent_requests)).

Analysis:
- An outbox intent must not outlive the server's request-log retention, or a late replay can run twice. The retention of this repo's request log was not checked (section 8). Cap the outbox age below that number.
- A 412 or validation rejection moves the intent to a blocked state and keeps the user's input. `ui-port-contracts.md` section 6.1 has `Blocked` for 403, 404 and 422, but no state for 412, because the capture POST is a create and carries no `If-Match`. A draft-edit outbox would need a new state. Never retry it silently.
- Cached records carry the app data version. On mismatch, drop a cache record and refetch it; migrate or ask the user about an outbox record. Do not decode with a permissive schema. The repo's `Schema.is(Schema.String)` check (`capture-storage.web.ts:10`) validates only the outer type.
- Cold start: load the last confirmed snapshot for the workspace, mark it "syncing", and fetch by checkpoint. Do not block first paint on a full-store read.

## 4. Guarding the boundary

### 4.1 What exists

- `lint/no-direct-process-env.grit` matches `process.env` reads and reports them with `register_diagnostic`. `biome.jsonc:153-163` scopes it to `{apps,packages,infra}/*/src/**`, excluding tests and deploy entry points. Its fixtures live in `lint/lint-rules.test.ts` (rule references at lines 77, 374 and 646).
- The static architecture test in `apps/web/test/verify/tea-invariants.test.ts` parses each file with the TypeScript AST (`sourceViolations`, from `:1017`). It flags forbidden package imports and `innerHTML` everywhere. It flags browser-state and DOM access only in `src/page/` files and only outside Effect calls. The set `browserGlobals` (`:1012`) is `document`, `window`, `localStorage` and `sessionStorage`. The test at `:1118` runs it over `src/` and `test/`.
- `apps/web/src/app/browser.ts:54-72` is the helper pattern the repo intends.
- Biome 2.6.9 has `noRestrictedGlobals` (available since v1.0.0). It is not recommended, so it must be enabled. Its `options.deniedGlobals` maps names to messages ([Biome, noRestrictedGlobals](https://biomejs.dev/linter/rules/no-restricted-globals/)).

### 4.2 Gaps the guard has to close

1. `indexedDB`, `navigator.locks`, `navigator.storage`, `BroadcastChannel` and `caches` are not in `browserGlobals`.
2. Only `src/page/` is checked for browser access, so `prefs.ts`, `last-workspace.ts` and `report-export.ts` pass.
3. Calls inside `Effect.sync`, `Effect.promise`, `Effect.tryPromise`, `Effect.gen` or `Effect.suspend` callbacks count as deferred (`effectFactories`, `:1013`, used by the `lazy` check in `visit`). Storage access must not get that exemption.
4. IDB types can appear in any signature. Nothing stops `IDBDatabase` leaking out of an adapter.
5. The capture port is Promise-typed (`capture-storage-port.ts:2-4`), unlike the Effect ports the design specifies (`ui-port-contracts.md` section 0, item 6), and it differs from `ui-port-contracts.md:868`.

### 4.3 Proposed guard

1. **One boundary.** Storage ports (`KeyValue`, `CaptureStore`, and a new cache and outbox port) are Effect services in `packages/ui-port`, as the design already requires for platform ports. Adapters live in one directory per app. `apps/mobile/src/platform/` already uses the `*.web.ts` split, so `apps/mobile/src/platform/storage/` fits. `apps/web` keeps its browser helpers in `src/app/browser.ts`; the adapter can sit beside them or in a new `platform/` folder.
2. **GritQL rule, `lint/no-direct-browser-storage.grit`,** in the style of the env rule. Flag bare identifiers and member accesses for `indexedDB`, `localStorage`, `sessionStorage`, `caches`, `BroadcastChannel`, and `navigator.locks` or `navigator.storage` reached through `window.`, `self.` or `globalThis.`. Flag IDB type references too. Scope it to `{apps,packages}/*/src/**`, excluding the adapter files and tests. Add fixtures to `lint/lint-rules.test.ts`. This is a design, not a tested rule.
3. **`noRestrictedGlobals` as a second layer,** with `deniedGlobals` for `indexedDB`, `localStorage`, `sessionStorage`, `BroadcastChannel` and `caches`. Enable it explicitly. It targets global identifiers. Whether it catches `globalThis.indexedDB` was not tested.
4. **Storage scan in `tea-invariants.test.ts`.** Apply it to every file under `src/` and `test/`, ignore the Effect deferral, and allowlist only the adapter files. Keep the page DOM check as it is.
5. **Type seal.** The adapter exports Effect services with domain types and typed errors (`StorageUnavailable`, `StorageQuota`, `StorageVersionChanged`, `StorageAborted`), and no IDB types appear in its exports.
6. **Migrate existing callers.** `prefs.ts`, `last-workspace.ts` and `report-export.ts` go through `KeyValue`. The capture port becomes Effect-typed, with the per-job operations specified at `ui-port-contracts.md:868`.
7. **Run it.** `bun run check:changed` covers changed files before a push, and CI runs the full suite (`AGENTS.md`, Verifying).

## 5. Recommendations for Kvitbit

1. **v1 stays the Q9 capture queue.** Generalize its mechanics (`requestKey`, pinned workspace, revision) into an outbox port only when a second use is approved.
2. **Cache confirmed read models only.** Contacts, price lists, invoice lists and details, keyed by workspace and server revision, read-only offline. Settle the PII scope first (section 6).
3. **One outbox, one drainer.** The drainer holds a Web Locks lock per workspace. Records are intents: type, `requestKey`, workspace, `expectedRevision`, payload, attempts, state.
4. **Map replies to states.** Success replaces the overlay entry by `requestKey`. A 401 maps to `NeedsSignIn`, and 403, 404 or 422 map to `Blocked`, as `ui-port-contracts.md` section 6.1 already defines. Transport errors map to `Backoff`. A 412 has no existing state; a draft-edit outbox would add one.
5. **Transaction discipline** as in 2.1, with forced-yield tests.
6. **One `open` function** installs `onversionchange` (close now), `onclose` (drop the handle and reopen with backoff) and `blocked` (prompt a reload). It checks the version and enters read-only mode on `VersionError`.
7. **BroadcastChannel for invalidation.** Messages carry a store generation number, and receivers re-read.
8. **Durability.** Outbox `strict`. Caches `relaxed` only after measurement. Call `persist()` after the first successful sync.
9. **Eviction UX.** Show the unsynced count, warn after inactivity, and upload on capture.
10. **Security.** Per-user-and-workspace database names. Delete on logout and workspace switch. Send `Clear-Site-Data` from the logout endpoint, after checking its Safari behaviour (section 8).
11. **No tokens or PII in `localStorage`.** Keep caches small.
12. **Not now:** CRDTs for invoices, SQLite-on-WASM, and a managed engine until the build-or-buy decision is made.

## 6. Open decisions for the user

1. **Scope.** Keep Q9 only, or allow cached reads and queued edits to drafts? Money and numbers stay server-only under every option. Wider scope changes decisions 5 and 7 in `ui-port-contracts.md` section 0.
2. **Safari eviction.** Accept possible loss of captures queued for more than 7 idle days on Safari, or upload on capture with no multi-day queue?
3. **Cached PII.** Which entities may live on the device, for how long, and encrypted or not?
4. **Build or buy.** Build the outbox on IndexedDB, or adopt PowerSync (its upload-handler model fits decision 7), Zero or LiveStore? This sets hosting and the upload endpoint.
5. **Guard scope.** Enforce across `apps/web` and the mobile PWA, or only the mobile PWA as today?
6. **Capture port drift.** Update `ui-port-contracts.md:868` to match the code, or the code to match the doc?

## Sources

All read during this research session, 2026-12-07 and 2026-12-08.

Specifications
- [W3C, Indexed Database API 3.0](https://www.w3.org/TR/IndexedDB/) (Working Draft snapshot dated 30 October 2026)
- [W3C, Web Locks API (editor's draft)](https://w3c.github.io/web-locks/)
- [WHATWG, Storage Standard](https://storage.spec.whatwg.org/)
- [WHATWG, HTML: web messaging and BroadcastChannel](https://html.spec.whatwg.org/multipage/web-messaging.html)

Browser and vendor documentation
- [MDN, IDBTransaction](https://developer.mozilla.org/en-US/docs/Web/API/IDBTransaction)
- [MDN, IDBTransaction.commit()](https://developer.mozilla.org/en-US/docs/Web/API/IDBTransaction/commit)
- [MDN, IDBDatabase: versionchange event](https://developer.mozilla.org/en-US/docs/Web/API/IDBDatabase/versionchange_event)
- [MDN, IDBOpenDBRequest: blocked event](https://developer.mozilla.org/en-US/docs/Web/API/IDBOpenDBRequest/blocked_event)
- [MDN, StorageManager.persist()](https://developer.mozilla.org/en-US/docs/Web/API/StorageManager/persist)
- [MDN, StorageManager.estimate()](https://developer.mozilla.org/en-US/docs/Web/API/StorageManager/estimate)
- [MDN, Storage quotas and eviction criteria](https://developer.mozilla.org/en-US/docs/Web/API/Storage_API/Storage_quotas_and_eviction_criteria)
- [MDN, Web Locks API](https://developer.mozilla.org/en-US/docs/Web/API/Web_Locks_API)
- [MDN, Clear-Site-Data](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Clear-Site-Data)
- [MDN browser-compat-data, Clear-Site-Data](https://raw.githubusercontent.com/mdn/browser-compat-data/main/http/headers/Clear-Site-Data.json)
- [Chrome, Storage Buckets](https://developer.chrome.com/docs/web-platform/storage-buckets)
- [WebKit, Tracking Prevention](https://webkit.org/tracking-prevention/)
- [web.dev, Back/forward cache](https://web.dev/articles/bfcache)
- [SQLite, WASM persistence](https://sqlite.org/wasm/doc/trunk/persistence.md)
- [WebKit bug 202705](https://bugs.webkit.org/show_bug.cgi?id=202705)
- [WebKit bug 273827](https://bugs.webkit.org/show_bug.cgi?id=273827)
- [Mozilla bug 1639542](https://bugzilla.mozilla.org/show_bug.cgi?id=1639542)
- [OWASP, HTML5 Security Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/HTML5_Security_Cheat_Sheet.html)
- [Biome, noRestrictedGlobals](https://biomejs.dev/linter/rules/no-restricted-globals/)
- [Stripe, Idempotent requests](https://docs.stripe.com/api/idempotent_requests)

Libraries and engineering write-ups
- [idb, README](https://github.com/jakearchibald/idb)
- [Dexie, Dexie.transaction()](https://dexie.org/docs/Dexie/Dexie.transaction())
- [Lawson, Speeding up IndexedDB reads and writes (2021)](https://nolanlawson.com/2021/08/22/speeding-up-indexeddb-reads-and-writes/)
- [Effect, Scheduler.ts (main)](https://github.com/Effect-TS/effect/blob/main/packages/effect/src/Scheduler.ts)
- [Effect, SubscriptionRef.ts (main)](https://github.com/Effect-TS/effect/blob/main/packages/effect/src/SubscriptionRef.ts)
- [Replicache, How it works](https://doc.replicache.dev/concepts/how-it-works)
- [PowerSync, Writing data](https://docs.powersync.com/client-sdks/writing-data)
- [PowerSync, Client-side integration](https://docs.powersync.com/configuration/app-backend/client-side-integration)
- [ElectricSQL, Writes guide](https://electric-sql.com/docs/guides/writes)
- [Linear, Rebuilding Linear's delta sync read path (2026-08-18)](https://linear.app/now/rebuilding-delta-sync-read-path)
- [Rocicorp, Zero replication](https://zero.rocicorp.dev/docs/debug/replication)
- [LiveStore README 0.4.0](https://cdn.jsdelivr.net/npm/@livestore/livestore@0.4.0/README.md)
- [y-indexeddb (Yjs)](https://github.com/yjs/y-indexeddb)
- [Ink & Switch, Local-first software](https://www.inkandswitch.com/essay/local-first/)
- [Bailis et al., Coordination Avoidance in Database Systems (arXiv:1402.2237)](https://arxiv.org/abs/1402.2237)

Guidance tool (modern-web-guidance, skill version 2026_11_26-0b45137d, retrieved 2026-12-08)
- `privacy`, section 3, "Security and Data Handling for Privacy", DON'Ts
- `security`, Clear-Site-Data (Logout)
- `performance`, "Interaction to Next Paint (INP) & Main Thread Unblocking", DOs

Repo files are cited inline by path and line.

## Not verified

- **Zero's client-side store.** Secondary sources conflict (IndexedDB or SQLite in the browser). The official replication doc covers only the server-side replica.
- **Replicache's current maintenance status.** Only secondary sources. The Replicache docs home returned no text when fetched.
- **Private-window quotas.** Chrome Incognito figures were not found. One Q&A site claims Safari private IndexedDB quota is zero. Not used.
- **Firefox private-window behaviour after bug 1639542.** Bug status verified; shipped behaviour not.
- **Safari IndexedDB blob and cursor bugs.** Not searched.
- **WebKit bugs 197050 and 277615.** Seen in search results only. Not fetched, not cited.
- **Effect 4.2.0 scheduler and the default operation budget.** Checked on `main` (package 4.2.1) only. The budget's default value was not read.
- **The handler race in `indexed-db.web.ts`, on both the open and transaction paths.** Inference from the code. Not reproduced.
- **`noRestrictedGlobals` on `globalThis.indexedDB`.** Not tested.
- **The GritQL storage rule.** Designed, not prototyped.
- **Automerge.** No primary source fetched. The CRDT points rest on the Ink & Switch essay and the Bailis abstract.
- **Invariant confluence for gapless numbering.** The paper's examples were not checked against this case.
- **Linear's sync-engine talk and internals.** Only the 2026 blog post was read.
- **At-rest encryption options.** The `client-side-encryption` guide is gated as a volatile feature and was not retrieved.
- **Clear-Site-Data `storage` in Safari.** MDN's compatibility data was read at header level only, not for the directive.
- **Request-log retention in `packages/core`.** Not checked. The replay-window rule in 3.2 depends on it.
- **Eviction thresholds.** A secondary source claims eviction starts at 80 to 90 percent disk use. Not used.
- **Storage Standard prompt wording versus browser behaviour.** Reported as a conflict, not resolved.
