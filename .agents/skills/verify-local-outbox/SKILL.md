---
name: verify-local-outbox
description: Model-check the local-first outbox (ADR-0014) with TLC and replay its traces on the real LocalEngine. Covers per-aggregate FIFO and create-before-edit, request-key reuse and the 22 h Unconfirmed cutoff, If-Match and 412 → Stale, lost replies that never apply twice, the PendingSync guard, and multi-tab Web Lock exclusion, crashes and read-through without locks. Use before merging any change to packages/ui-port/src/local/outbox.ts, packages/ui-port/src/local/engine/{drain,writes,intents}.ts, the in-memory adapter packages/ui-port/src/local/memory.ts, or formal/local-outbox/**.
---

# Verify the local-first outbox

**Property.** Every write a tab queues reaches the server at most once per user decision, in order per aggregate, with the request key and If-Match revision it was queued with. Only one tab drains a scope at a time. A crash or a lost reply never loses or duplicates an effect. Past the server's key retention, the outbox stops and asks the user. An online-only call never runs past an undrained edit of its aggregate.

**Harm.** Without these, one offline session could:

- create a Contact twice;
- apply an edit twice or over another device's edit;
- send an edit before the create it depends on, or with a revision nobody confirmed;
- issue a document the user is still editing offline.

There are two checks:

- **`local-outbox.model`** is a bounded TLC model of the reducer and drainer: one step per outbox transaction or network event.
- **`local-outbox.replay`** asks TLC for the shortest trace to each of 11 witness predicates. It plays each trace on the real `LocalEngine` with two in-memory tabs and compares the real state with the model's after every step.

A pass covers the model within its bounds and the 11 replayed traces. It does not cover every interleaving of a real browser.

## Does my change touch it?

Covered files (`formal/manifest.json` holds their sha256):

- `packages/ui-port/src/local/outbox.ts`: `OutboxReducer`. It holds the pure rules (`admit`, `enqueue`, `heads`, `sendable`, `begin`, `expire`, `recover`, `settle`, `confirm`, `staleFollowers`, `discard`, `resolve`, `orphaned`) and `REPLAY_WINDOW_MS`.
- `packages/ui-port/src/local/engine/drain.ts`: `Drainer.drainScope`, which takes the Web Lock, runs recover and expire, then loops pick+begin → send → settle → `runEffect`. It also owns `fetchCurrent` on a 412.
- `packages/ui-port/src/local/engine/writes.ts`: `Writes.write`. Admission goes through `enqueueIntent`. Without Web Locks a write goes through `sendDirect`, with no row.
- `packages/ui-port/src/local/engine/intents.ts`: `guard` (PendingSync), `resolve`, `discard`.
- `packages/ui-port/src/local/memory.ts`: the in-memory ports the replay runs on. This file is covered by the replay check only.

If `bun run verify:formal --check-digests` names these checks, run them.

## Run

```sh
bun run verify:formal --only local-outbox.model --only local-outbox.replay
```

Exit 0 means three things:

- The base model passed.
- Each of the 10 mutants failed with its declared invariant.
- The 11 witness replays matched the model at every step.

The whole command took 144 s on a loaded machine. The base model takes about 45 s on one TLC worker. Most mutants fail within 7 s; `heads-ignore-aggregate` needs about 55 s. The replay takes about 25 s: it runs TLC once per witness, then plays the trace.

The nightly `bun run verify:formal --wide` runs `LocalOutbox_wide.cfg`. Tools are pinned in `formal/toolchain/toolchain.json`: tla2tools 1.7.4 and JDK 17. Bun is 1.4.2 (also run on 1.4.4). TLC logs land in `formal/.cache/logs/local-outbox.model.*.log`.

Read a violation with `/statechart`. Give it `formal/local-outbox/LocalOutbox.tla` and the config the runner used.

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
| `Foreign` / `Tick` / `ClockBack` | Another device edits `e`. 11 h pass (only with nothing on the wire). The device clock is set back. |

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
| `auto-rebase-on-412` | a 412 requeues at the server revision | `UpdateAtMostOnce` |
| `guard-queued-only` | `guard` counts only Queued/InFlight | `PendingSyncGuard` |
| `drain-without-lock` | draining skips the Web Lock | `MutualExclusion` |
| `queue-without-locks` | writes persist without Web Locks | `NoQueueWithoutLocks` |
| `resolve-requeues-orphans` | `resolve` requeues an edit of a discarded create | `OrphanEditsNeedUser` |

## Bounds

**Base (`LocalOutbox.cfg`).** Settings:

- Tabs `{a, b}` under symmetry.
- Web Locks present or absent.
- Ticks 0..2 of 11 h.
- At most 1 fault (a lost reply, a 422, a foreign edit or the clock set back).
- At most 1 crash.
- At most 1 user step (discard, resolve or an online-only call).

Result: 356,608 distinct states, depth 33, complete search.

**Wide (`LocalOutbox_wide.cfg`, nightly).** The same, plus ticks 0..3 (past the 24 h key retention) and 2 user steps. Result: 3,943,673 distinct states, depth 38, complete search. It takes 7 min 20 s on one worker (timeout 1800 s).

**Mutants.** Each mutant config states its own bounds. `heads-ignore-aggregate`, `invent-chained-revision` and `resolve-requeues-orphans` need 2 user steps.

**Replay.** The 11 shortest witness traces of the base model (`W_*` in the spec):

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
- lock holders;
- the wire.

## Assumptions and what is not covered

- One user, one Workspace scope and one origin. The online-only call stands for every `online: true` endpoint, and Contacts stand for every collection.
- Each outbox transaction is one atomic step, as an IndexedDB readwrite transaction is. The memory adapter's `updateOutbox` reads and writes without a lock of its own. Only the drain lock and `drainGate` serialise its callers, and the model does not interleave inside it.
- The guard's outbox read and the online call's server effect form one step. So do the 412 settle and its `fetchCurrent`.
- Time moves in 11 h ticks, and only with nothing on the wire. Sub-tick backoff timing is not modelled. Backoff rows are due at the next pick.
- 401 (`NeedsSignIn`), session loss, sign-out, the change feed and cache resync are out of this model.
- How the replay interleaves (`localOutbox.replay.test.ts`):
  - The harness gates the scope's drain-lock grant, every `updateOutbox` inside a drain, and every send. Other locks pass through.
  - A crash closes the tab's Effect scope, which interrupts its drain mid-send.
  - The fake server implements C2 and C3 for Contacts only.

## Drift or bug?

1. Read the violation with `/statechart` and retell it in code nouns. For example: "tab a picks intent 3 and sends it; the reply is lost; tab b acquires, recovers 3 and resends it with If-Match 1; the server answers 412".
2. Get a replay of that path:
   - If it matches a `W_*` witness, rerun that test.
   - If not, add a `W_<Name>` predicate to the spec and its row to `WITNESSES` in the replay. The harness asks TLC for the shortest path itself.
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
7. Run `bun run verify:formal --update-digests --only local-outbox.model --only local-outbox.replay` and move the sync commit below and in the manifest.

Commit verification and digest updates separately from product fixes.

## Coverage record

- Sync commit: `ffa92321f`.
- The bug found and fixed: `OutboxReducer.resolve` requeued an edit of a discarded create. That edit could never get a server id. Found by `OrphanEditsNeedUser`. Fixed in `ffa92321f` with a pure test in `packages/ui-port/test/local/pure.test.ts`.
- Able-to-fail, recorded 2026-12-08. Each break was undone with `git checkout HEAD -- <file>` and the replay rerun green:
  - `outbox.ts` `begin` derives a new `requestKey` per attempt → 7 of 11 replays fail, `CrashResend` among them.
  - `outbox.ts` `replayExpired` always false → `Unconfirmed` and `UnconfirmedResent` fail.
  - `intents.ts` `collides` counts only Queued and InFlight intents → `GuardStale` fails. This break passed the first 10 witnesses, which is why `GuardStale` was added.
- The orphaned-edit path needs 2 user steps, so no base-model witness reaches it. The `resolve-requeues-orphans` mutant and the pure test cover it.
