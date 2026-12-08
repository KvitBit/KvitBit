---
name: verify-local-outbox
description: Model-check the local-first store (ADR-0014) with two TLC models and replay their traces on the real LocalEngine. LocalOutbox covers per-aggregate FIFO and create-before-edit, request-key reuse and the 22 h Unconfirmed cutoff, If-Match and 412 → Stale, lost replies that never apply twice, the PendingSync guard, and multi-tab Web Lock exclusion, crashes and read-through without locks. LocalCache covers the change-feed checkpoint CAS, cursor_mismatch resync, and the session-loss and sign-out wipes. Use before merging any change to packages/ui-port/src/local/{outbox,cache,memory}.ts, packages/ui-port/src/local/engine/{drain,writes,intents,context,sync,revoke,session,layer}.ts, or formal/local-outbox/**.
---

# Verify the local-first outbox and cache

**Property (outbox).** Every write a tab queues reaches the server at most once per user decision, in order per aggregate, with the request key and If-Match revision it was queued with. Only one tab drains a scope at a time. A crash or a lost reply never loses or duplicates an effect. Past the server's key retention, the outbox stops and asks the user. An online-only call never runs past an undrained edit of its aggregate.

**Property (cache).** A cached record or list is never shown fresh when a change at or below the cache's checkpoint contradicts it. The checkpoint never moves back. Once every tab knows the session is gone, the caches are empty and stay empty. No queued intent leaves the outbox unless it drained or the user discarded it at sign-out.

**Harm.** Without the outbox properties, one offline session could:

- create a Contact twice;
- apply an edit twice or over another device's edit;
- send an edit before the create it depends on, or with a revision nobody confirmed;
- issue a document the user is still editing offline.

Without the cache properties, a page could show a deleted or outdated record as current, the next user on a shared device could read the last user's data, and sign-out could silently lose unsynced work.

There are four checks:

- **`local-outbox.model`** is a bounded TLC model of the outbox reducer and drainer: one step per outbox transaction or network event.
- **`local-outbox.replay`** asks TLC for the shortest trace to each of 11 witness predicates. It plays each trace on the real `LocalEngine` with two in-memory tabs and compares the real state with the model's after every step.
- **`local-cache.model`** is a bounded TLC model of the cache, its feed checkpoint and the session end: one step per engine fiber between two remote calls.
- **`local-cache.replay`** does the same as the outbox replay for 12 cache witnesses.

The replays share `formal/local-outbox/tlcTrace.testkit.ts`, which runs TLC with a witness invariant and parses its trace. A pass covers each model within its bounds and the replayed traces. It does not cover every interleaving of a real browser.

## Does my change touch it?

Covered files (`formal/manifest.json` holds their sha256):

- `packages/ui-port/src/local/outbox.ts`: `OutboxReducer`. It holds the pure rules (`admit`, `enqueue`, `heads`, `sendable`, `begin`, `expire`, `recover`, `settle`, `confirm`, `staleFollowers`, `discard`, `resolve`, `orphaned`) and `REPLAY_WINDOW_MS`.
- `packages/ui-port/src/local/engine/drain.ts`: `Drainer.drainScope`, which takes the Web Lock, runs recover and expire, then loops pick+begin → send → settle → `runEffect`. It also owns `fetchCurrent` on a 412.
- `packages/ui-port/src/local/engine/writes.ts`: `Writes.write`. Admission goes through `enqueueIntent`. Without Web Locks a write goes through `sendDirect`, with no row.
- `packages/ui-port/src/local/engine/intents.ts`: `guard` (PendingSync), `resolve`, `discard`.
- `packages/ui-port/src/local/memory.ts`: the in-memory ports the replays run on. The replay checks cover it.
- `packages/ui-port/src/local/cache.ts`: `CachePlanner` (`planChanges`, `planCheckpoint`, `planList`, `planRecord`, `guardPlan` with the `checkpointAfter` CAS, `readAt`).
- `packages/ui-port/src/local/engine/context.ts`: `guardCache`, `cacheStorage` (a commit drops while paused), `cursorBefore`, `tagRead`, `admissionLock`, `withAdmission`.
- `packages/ui-port/src/local/engine/sync.ts`: `followFeed`, `applyPage`, `refetch`, `rehydrate`.
- `packages/ui-port/src/local/engine/{revoke,session,layer}.ts`: `sessionLost`, `wipeCaches`, `signOut` (count, then drop under the admission lock), `retire`, `onNotice`.

`drain.ts` and `writes.ts` are covered by both models: the outbox model checks the drain loop and admission, the cache model checks the CacheWrite after a 2xx and the admission lock.

If `bun run verify:formal --check-digests` names these checks, run them.

## Run

```sh
bun run verify:formal --only local-outbox.model --only local-outbox.replay --only local-cache.model --only local-cache.replay
```

Exit 0 means:

- Both base models passed.
- Each of the 11 outbox and 12 cache mutants failed with its declared violation.
- The 11 outbox and 12 cache witness replays matched their model at every step.

All four checks took 321 s on a loaded machine. The outbox base model takes about 50 s on one TLC worker. Most mutants fail within 10 s; `heads-ignore-aggregate` needs about 60 s. The outbox replay takes about 80 s: it runs TLC once per witness without VIEW, then plays the trace.

The LocalCache base takes about 55 s and its replay about 20 s. The nightly `bun run verify:formal --wide` runs `LocalOutbox_wide.cfg` (about 8 min) and `LocalCache_wide.cfg` (about 11 min). The nightly `formal-wide` job has a 60-minute cap for every wide check together. Tools are pinned in `formal/toolchain/toolchain.json`: tla2tools 1.7.4 and JDK 17. Bun is 1.4.2 (also run on 1.4.4). TLC logs land in `formal/.cache/logs/local-{outbox,cache}.model.*.log`.

Read a violation with `/statechart`. Give it the model's `.tla` and the config the runner used.

## The model (`formal/local-outbox/LocalOutbox.tla`)

Two tabs share one outbox and one Web Lock name, `databaseName(scope)`. The user writes a fixed script of four intents:

1. create Contact `n`;
2. edit `n` behind it (a pending target);
3. edit Contact `e` from revision 1;
4. edit `e` again, chained behind 3.

The server applies request keys (rule C3, 24 h retention) and If-Match (rule C2).

| Step | Code |
|---|---|
| `Write(t)` | `Writes.write`. With Web Locks: `admit` + `enqueue` in one transaction, chained to the newest undrained intent on the aggregate. Without: `sendDirect`, no row. |
| `Acquire(t)` | `drainScope` takes the Web Lock, then runs `recover` (resend what a dead holder left `InFlight`) and `expire` in one transaction. |
| `Pick(t)` | One `updateOutbox`: `expire`, the oldest `sendable` head, `begin` (attempt + 1, `firstSentAt` set once). Then the send. No candidate ends the drain and releases the lock. |
| `Serve(m)` / `Reject(m)` | The server. A create replays a live key claim or creates a record. An update applies at the matching revision or answers 412. A 422 blocks fresh work only. |
| `Deliver(t)` | `settle`. 2xx confirms, caches the record and chains the follower's revision. 412 goes Stale with `revisionChanged` and runs `fetchCurrent`. 422 goes Blocked. Each 4xx restarts the replay window. |
| `LoseReply(t)` | The 30 s timeout. The intent goes to Backoff and the drain halts. The request may still reach the server. |
| `DropOrphan(m)` | An orphaned request never arrives. |
| `Crash(t)` | The tab dies. Its lock is released, and its requests stay on the wire. |
| `Discard(i)` / `Resolve(i, rev)` | `LocalStore.discard` / `resolve`. Followers turn Stale with `headResolved`. Resolving an edit of a discarded create is refused (`orphaned`). |
| `OnlineOp(a)` | `guard`. PendingSync while the aggregate has any undrained intent. Otherwise the server applies the call and the page re-reads the record. |
| `Foreign` / `Tick` / `ClockBack` | Another device edits `e`. 11 h pass, or the device clock is set back by 11 h, only with nothing on the wire and no tab holding the lock: a drain only waits on a send. |

Invariants:

| Invariant | Meaning |
|---|---|
| `MutualExclusion` | At most one tab holds the scope's drain lock. |
| `FifoPerAggregate` | Nothing is sent while an older intent on its aggregate is undrained. |
| `CreateBeforeEdit` | No edit leaves with a pending target. |
| `OrphanEditsNeedUser` | An edit whose create was discarded stays out of the queue. |
| `NoInventedRevision` | Every If-Match the client sends is a revision the server returned. |
| `CreateAtMostOnce` | One record per create, per user decision. |
| `UpdateAtMostOnce` | Each edit applies at most once per user decision. |
| `NoResendPastWindow` | No create is resent 22 h after its first send. |
| `PendingSyncGuard` | No online-only call runs past an undrained intent on its aggregate. |
| `NoQueueWithoutLocks` | Without Web Locks, nothing is persisted. |
| `CacheMonotone` | Temporal property: cached revisions never go back. |
| `TypeOK` | Variables keep their types. |

Mutants (`Bug` constant; each must fail):

| Mutant | Breaks | Must violate |
|---|---|---|
| `heads-ignore-aggregate` | `heads` lets any due intent drain | `FifoPerAggregate` |
| `no-create-gate` | an edit of a pending create gets its own aggregate, and `sendable` skips the target and revision checks | `CreateBeforeEdit` |
| `invent-chained-revision` | a chained edit predicts cached revision + 1 | `NoInventedRevision` |
| `fresh-key-on-retry` | `begin` mints a new key per retry | `CreateAtMostOnce` |
| `no-replay-cutoff` | `expire`/`sendable` ignore the 22 h window | `NoResendPastWindow` |
| `no-replay-cutoff-duplicates` | the same, at ticks 0..3 without the `NoResendPastWindow` flag, so the harm shows | `CreateAtMostOnce` |
| `auto-rebase-on-412` | a 412 requeues at the server revision | `UpdateAtMostOnce` |
| `guard-queued-only` | `guard` counts only Queued/InFlight | `PendingSyncGuard` |
| `drain-without-lock` | draining skips the Web Lock | `MutualExclusion` |
| `queue-without-locks` | writes persist without Web Locks | `NoQueueWithoutLocks` |
| `resolve-requeues-orphans` | `resolve` requeues an edit of a discarded create | `OrphanEditsNeedUser` |

## The model (`formal/local-outbox/LocalCache.tla`)

Two tabs share one Workspace database. One record `x` exists at revision 1 before the feed starts. Other devices write `x`, the server may compact its feed once, and the session ends once: by a lost cookie or a sign-out. The model's header states its granularity in full.

| Step | Code |
|---|---|
| `SyncStart(t)` / `FeedLand(t, e)` | `followFeed`: a feed page from the checkpoint. Its commit stores the new cursor only if it is past the stored one (`checkpointAfter` CAS). A `cursor_mismatch` wipes the cache and rehydrates. |
| `HeadLand` / `ListLand` / `GetLand` | `rehydrate` and `refetch`. Each read is tagged with the cursor read before it (`readAt`). It lands stale when the checkpoint moved meanwhile, or when it began with no checkpoint. |
| `Enqueue(t)` | `enqueueIntent` under the admission lock `${databaseName(scope)}:admit`. |
| `DrainSend(t)` / `DrainLand` | The drain's pick, cursor read and send, then the reply's CacheWrite through `guardCache`, tagged with that cursor. |
| `SessionLost(t)` / `Hear(t)` | A 401: pause, wipe every cache, notify. The other tab's notice handler pauses and wipes. |
| `SignOutCount(t, mode)` / `SignOutDrop` | `signOut`: pause, count unsynced intents under the admission lock, then drop the databases (keeping a non-empty outbox in `keepUnsynced` mode). |
| `OtherWrite` / `Compact` / `LoseCookie` | Server events. |

| Invariant | Meaning |
|---|---|
| `CacheCovered` | A non-stale cached `x` is at least the revision of the last change at or below the checkpoint; no record or list survives a tombstone there unless stale. |
| `CachesStayEmpty` | Once every tab is paused or signed out and no sign-out is mid-drop, the cache is empty. |
| `NoSilentLoss` | An intent leaves the outbox only when it drained or the user discarded it at sign-out. |
| `CheckpointMonotone` | Action property: the checkpoint moves forward only, apart from a reset to none. |
| `TypeOK` | Variables keep their types. |

Mutants: `no-cas` (`CheckpointMonotone`); `mismatch-no-wipe`, `list-unguarded`, `unanchored-fresh`, `drain-no-readat`, `refetch-no-readat` (`CacheCovered`); `lost-keeps-cache`, `drain-unguarded`, `notice-only-pauses`, `signout-no-pause` (`CachesStayEmpty`); `signout-ignores-unsynced`, `signout-no-lock` (`NoSilentLoss`). The manifest describes each.

## Bounds

### LocalOutbox

**Base (`LocalOutbox.cfg`).** Settings:

- Tabs `{a, b}` under symmetry.
- Web Locks present or absent.
- Ticks 0..2 of 11 h.
- At most 1 fault (a lost reply, a 422, a foreign edit or the clock set back).
- At most 1 crash.
- At most 1 user step (discard, resolve or an online-only call).

Result: 346,508 distinct states, complete search.

**Wide (`LocalOutbox_wide.cfg`, nightly).** The same, plus ticks 0..3 (past the 24 h key retention) and 2 user steps. Result: 3,794,641 distinct states, depth 42, complete search. It takes about 8 min on one worker (timeout 900 s).

**Mutants.** Each mutant config states its own bounds. `heads-ignore-aggregate`, `invent-chained-revision` and `resolve-requeues-orphans` need 2 user steps. `no-replay-cutoff-duplicates` needs ticks 0..3, past the key retention.

**Replay.** `LocalOutbox_witness.cfg` has the base bounds without VIEW or SYMMETRY, so states that differ only in `act` stay apart and traces name real tabs. The 11 shortest witness traces (`W_*` in the spec):

- `ChainedCreate`
- `LostUpdateStale`
- `CrashResend`
- `Unconfirmed`
- `UnconfirmedResent`
- `GuardRefused`
- `GuardStale`
- `FollowerStale`
- `BlockedCreateWindow`
- `ForeignStale`
- `NoLocks`

After every step the harness compares:

- each intent's state, Stale reason, key generation, If-Match, target, first-send tick and attempts;
- server and cache revisions;
- per-intent create and apply counts;
- the number of outbox rows, so a row the model lacks shows up;
- lock holders, set only once the real lock is granted;
- the wire: each request's intent, key generation, If-Match, target id, attempt, tab and whether it was answered.

### LocalCache

**Base (`LocalCache.cfg`).** Tabs `{a, b}` under symmetry; 1 write by another device; 1 queued update; 1 feed compaction; one session end. Result: 918,478 distinct states, depth 26, complete search.

**Wide (`LocalCache_wide.cfg`, nightly).** 2 writes by other devices and 1 queued update. Result: 5,477,537 distinct states, depth 28, complete search, about 11 min (timeout 1200 s). With 2 queued updates as well it reaches 39,650,383 states in about 51 min, past the nightly job's 60-minute cap; with 1 write and 2 updates, 7,800,101 states in about 14 min.

**Replay.** `LocalCache_witness.cfg` has the base bounds with named tabs and no VIEW or SYMMETRY, so traces name real tabs. 12 witnesses: `RefetchFresh`, `CasRaced`, `MismatchResync`, `ListRaced`, `HearWipes`, `DrainDropped`, `DrainStale`, `DrainUnanchored`, `ListAfterSignOut`, `Drain401`, `SignOutDiscard`, `EnqueueAfterSignOut`. After every step the harness compares the cached record's revision and stale flag, the list row, the checkpoint, the outbox and blocked intents, each tab's user, paused flag and pending call, the send in flight, the sign-out at its drop, and the server's feed, clock, compaction and cookie loss.

## Assumptions and what is not covered

- One user, one Workspace scope and one origin. The online-only call stands for every `online: true` endpoint, and Contacts stand for every collection.
- Each outbox transaction is one atomic step, as an IndexedDB readwrite transaction is. The memory adapter's `updateOutbox` reads and writes without a lock of its own. Only the drain lock and `drainGate` serialise its callers, and the model does not interleave inside it.
- The guard's outbox read and the online call's server effect form one step. In the code, `intents.guard` reads the outbox and then the HTTP call goes out (`intents.ts` `guard`, `layer.ts`), so an intent another tab queues inside that window is not refused. The 412 settle and its `fetchCurrent` also form one step.
- Time moves in 11 h ticks, only with nothing on the wire and no lock holder. Sub-tick backoff timing is not modelled; Backoff rows are due at the next pick. The drain reads the clock just before each outbox transaction (`drain.ts` `pick`), so a tab suspended between that read and the send can send a create past the 22 h window. The 2 h margin between the window and the server's 24 h key retention covers such a suspension; a longer one can create a record twice. No client-side check can close this, because the send itself can be delayed.
- 401 (`NeedsSignIn`), session loss, sign-out, the change feed and cache resync are out of the outbox model. The LocalCache model covers them.
- How the replay interleaves (`localOutbox.replay.test.ts`):
  - The harness gates the scope's drain-lock grant, every `updateOutbox` inside a drain, and every send. Other locks pass through.
  - A crash closes the tab's Effect scope, which interrupts its drain mid-send.
  - The fake server implements C2 and C3 for Contacts only.
- LocalCache:
  - Each cache commit is atomic with its paused check. On IndexedDB a pause landing after the check is answered by a second wipe after the commit, so a commit can be visible for a moment.
  - `sessionLost` and the notice handler are atomic. Sign-out's count and drop are two steps.
  - Not modelled: page reads through `reads.ts`, the 412 `fetchCurrent` path (unit-tested in `packages/ui-port/test/local/cache-session.test.ts`), re-activation, `activate` and `retire` of other users' databases, the Account database and other collections.
  - No tab crashes. A tab that dies between a cache commit and the session wipe can leave cached data at rest until the next activation. ADR-0014 leaves data at rest after tab death open.
  - Cross-lock races neither model sees: a sign-out discard against a drain send already in flight, the `keepUnsynced` window between settle and the CacheWrite, and `discard`/`resolve` outside the admission lock.
  - LocalMemory recreates a dropped database on a later commit, and IndexedDB does not. The model follows LocalMemory.
  - The replay holds every feed, head, get and Contacts list request until the model lands it. A send applies on the server when it goes out, and its reply waits for `DrainLand`.

## Drift or bug?

1. Read the violation with `/statechart` and retell it in code nouns. For example: "tab a picks intent 3 and sends it; the reply is lost; tab b acquires, recovers 3 and resends it with If-Match 1; the server answers 412".
2. Get a replay of that path:
   - If it matches a `W_*` witness, rerun that test.
   - If not, add a `W_<Name>` predicate to the spec and its row to `WITNESSES` in that model's replay. The harness asks TLC for the shortest path itself.
3. If the real engine reaches the bad state, it is a real bug. Report the path and file:line, and keep the invariant strict. Fix the product in its own commit, then sync the model. ffa92321f is an example: `OrphanEditsNeedUser` found that `resolve` requeued an edit of a discarded create.
4. If the replay diverges at a step but the invariant holds, the model's step is coarser or finer than the code's. Check the step table against the changed file and fix the model, not the invariant.

## Update

When a change to the covered files is intended, work in this order:

1. Re-read the changed code against the step table.
2. Update the model, the witnesses or the replay's step mapping to match.
3. Keep every invariant as written, and run the command above.
4. Commit your intended change first, so you can undo the scratch break in the next step without losing it.
5. Break the real code once, for example by making `begin` mint a fresh `requestKey`, and see a replay fail.
6. Undo only the break with `git checkout HEAD -- <file>`, check that `git diff HEAD` is empty, and rerun green.
7. Run `bun run verify:formal --update-digests` with the same `--only` flags as the Run command, and move the sync commit below and in the manifest.

Commit verification and digest updates separately from product fixes.

## Coverage record

### LocalOutbox

- Sync commit: `3c813a152` (before: `ffa92321f`). The LocalCache fixes to `drain.ts` and `writes.ts` (CacheWrite tagging, the admission lock) leave the outbox steps unchanged; model, mutants and replay rerun green.
- The VIEW-free witness search found a replay divergence: tab b held the lock across two ticks between `Acquire` and `Pick`, and the real `pick` used the clock read before its gated transaction. A drain cannot idle holding the lock, so `Tick` and `ClockBack` now require no holder; the suspension case is a stated assumption above.
- The bug found and fixed: `OutboxReducer.resolve` requeued an edit of a discarded create. That edit could never get a server id. Found by `OrphanEditsNeedUser`. Fixed in `ffa92321f` with a pure test in `packages/ui-port/test/local/pure.test.ts`.
- Able-to-fail, recorded 2026-12-08. Each break was undone with `git checkout HEAD -- <file>` and the replay rerun green:
  - `outbox.ts` `begin` derives a new `requestKey` per attempt → 7 of 11 replays fail, `CrashResend` among them.
  - `outbox.ts` `replayExpired` always false → `Unconfirmed` and `UnconfirmedResent` fail.
  - `intents.ts` `collides` counts only Queued and InFlight intents → `GuardStale` fails. This break passed the first 10 witnesses, which is why `GuardStale` was added.
- Rerun 2026-12-08 on the stricter harness at `2d5302de9`: the fresh-key break fails 8 of 11 replays and the Queued/InFlight-only guard fails `GuardStale`. `bun formal/run-formal.ts --wide --only local-outbox.model --only local-cache.model` passed in 976 s (LocalOutbox_wide 3,794,641 distinct states in 470 s, LocalCache_wide 5,477,537 in 416 s).
- The orphaned-edit path needs 2 user steps, so no base-model witness reaches it. The `resolve-requeues-orphans` mutant and the pure test cover it.

### LocalCache

- Sync commit: `d36040150`.
- Bugs found and fixed. Each was a TLC counterexample against the original code, and each mutant restores one of them:
  - `unanchored_fresh`: a read begun with no checkpoint stayed fresh under a later head commit.
  - `list_unguarded`: rehydrate's list reads were untagged.
  - `drain_no_readat`: a write reply's cache commit was not tagged with the cursor read before the send.
  - `drain_unguarded`: the same commit bypassed the paused guard.
  - `notice_only_pauses`: the session notice paused without wiping.
  - `signout_no_pause`: sign-out dropped without pausing, so a reply in flight recreated the cache.
  - `signout_no_lock`: another tab could enqueue between sign-out's count and drop, losing the intent.
  These were fixed in `fc52d710c`. Council found three more gaps the atomic steps hide (the `guardCache` check-to-commit window, a failed drop leaving the tab paused, `retire` without the admission lock); they were fixed in `3c813a152` with unit tests.
- Able-to-fail: reverting any one product fix fails at least one witness. `DrainUnanchored` catches `unanchored_fresh`; `DrainStale` and `DrainUnanchored` catch `drain_no_readat`; `ListRaced` catches `list_unguarded`; `HearWipes` catches `notice_only_pauses`; `ListAfterSignOut`, `SignOutDiscard` and `EnqueueAfterSignOut` catch `signout_no_pause`; `DrainDropped` catches `drain_unguarded`. `signout_no_lock` has no witness, because with the fix the base model never enqueues mid-drop; unit tests cover it.
- Known residuals:
  - Lists are not cached before the first checkpoint.
  - The admission lock is held across `deleteDatabase`, which can take unbounded time.
  - A drop that fails right after a concurrent `sessionLost` restores the earlier `paused` value; the session notice pauses the tab again.
