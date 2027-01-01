---
name: verify-local-outbox
description: Model-check the local-first store (ADR-0014) with three TLC models and replay their traces on the real LocalEngine. LocalOutbox covers per-aggregate FIFO and create-before-edit, request-key reuse and the 22 h Unconfirmed cutoff, If-Match and 412 → Stale, lost replies that never apply twice, the PendingSync guard, and multi-tab Web Lock exclusion, crashes and read-through without locks. LocalCache covers push leadership, reconnect catch-up, contentless nudges, the change-feed checkpoint CAS, cursor_mismatch resync, and the session-loss and sign-out wipes. LocalSession covers the session boundary, including delayed push replies, lost-session retention (stamp once, clamp a clock set back, sweep sites), retiring another user's outbox at sign-in, the signedOut and activated notices and their session epochs, Unauthorized writes without a user, and shared-device sessions that store nothing. Use before merging any change to packages/ui-port/src/local/{outbox,cache,memory,ports,progress,schema}.ts, packages/ui-port/src/local/engine/{drain,writes,intents,context,sync,backfill,delta,revoke,session,layer,reads,lookups,push,tracking}.ts, or formal/local-outbox/**.
---

# Verify the local-first outbox and cache

**Property (outbox).** Every write a tab queues reaches the server at most once per user decision, in order per aggregate, with the request key and If-Match revision it was queued with. Only one tab drains a scope at a time. A crash or a lost reply never loses or duplicates an effect. Past the server's key retention, the outbox stops and asks the user. An online-only call never runs past an undrained edit of its aggregate.

**Property (cache).** A cached record or list is never shown fresh when a change at or below the cache's checkpoint contradicts it. The checkpoint never moves back. Once every tab knows the session is gone, the caches are empty and stay empty. No queued intent leaves the outbox unless it drained or the user discarded it at sign-out.

**Harm.** Without the outbox properties, one offline session could:

- create a Contact twice;
- apply an edit twice or over another device's edit;
- send an edit before the create it depends on, or with a revision nobody confirmed;
- issue a document the user is still editing offline.

**Property (session).** An outbox outlives a lost session for at least 72 h of elapsed time and 168 h past its newest intent, provided the device clock never runs ahead of elapsed time, and no later loss or clock set back extends that. A sign-in leaves no other user's database on the origin. A tab that handled every notice holds no user other than the cookie's, sends nothing under another user's cookie, and writes nothing for a user who signed out. A shared-device session writes no cache or outbox row; its activation wipes its user's cache and its sign-out stamps that user's earlier databases. A sign-in by the same user clears the stamp and requeues what a 401 paused. Once every tab handled every notice:

- a shared-device session leaves no cache of its user;
- every database left behind belongs to a user an unpaused tab holds or carries a loss stamp, so a sweep drops it;
- a notice older than a sign-in neither pauses nor forgets the session that sign-in started;
- a live stored session's database carries no loss stamp.

The last one fails at 3 sign-ins on an open product counterexample (see the coverage record).

Without the cache properties, a page could show a deleted or outdated record as current, the next user on a shared device could read the last user's data, and sign-out could silently lose unsynced work. Without the session properties, one user's queued form could go out under the next user's cookie, an abandoned outbox could stay on a shared device forever, or a clock set back could keep it past its retention.

There are ten checks:

- **`local-outbox.model`** is a bounded TLC model of the outbox reducer and drainer: one step per outbox transaction or network event.
- **`local-outbox.replay`** asks TLC for the shortest trace to each of 12 witness predicates. It plays each trace on the real `LocalEngine` with two in-memory tabs and compares the real state with the model's after every step.
- **`local-cache.model`** is a bounded TLC model of the cache, its feed checkpoint and the session end: one step per engine fiber between two remote calls.
- **`local-cache-reader.model`** is a single-tab, two-intent TLC check of `LocalCache.tla` (`LocalCache_reader.cfg`) where the outbox-first two-step reader (`ReadBegin` / `ReadEnd`) is reachable and exhaustively checked under `OverlayMonotone` (with mutant `reader-cache-first`, and witness `W_OutboxFirstRead` in `local-cache.replay` proving reachability and replaying on `LocalEngine`).
- **`local-cache.replay`** checks 18 cache traces (including three `LocalStore.online` write-through traces) at each step and four push traces at the boundaries of complete pulls. It also enumerates an edit, deletion or expiry before, during and after a resumed expense detail batch. It places a second edit of the same record immediately before and after the delta repair commit with an unchanged feed cursor.
- **`local-session.model`** is a bounded TLC model of the session boundary (`LocalSession.tla`) with two users and several sign-ins: one step per engine entry point.
- **`local-retention.model`** checks the same spec with one user over 8 days and a clock set back: the retention clock, clamps and sweeps.
- **`local-resume.model`** checks it with one user and two sign-ins over 8 days, so `activate`'s sweep and `resume` run after a retention ended.
- **`local-signins.model`** checks it with two users and three sign-ins, for `notice-without-permit`, which needs a third sign-in. It declares every invariant but `LiveSessionUnstamped`, which fails there on the open counterexample.
- **`local-session.replay`** plays 32 session traces and a push Unauthorized trace from `LocalSession.tla` on the real `LocalEngine`: two tabs on one in-memory origin, and a fake server that answers by the cookie.

The replays share `formal/local-outbox/tlcTrace.testkit.ts`, which runs TLC with a witness invariant and parses its trace. A pass covers each model within its bounds and the replayed traces. It does not cover every interleaving of a real browser.

## Does my change touch it?

Covered files (`formal/manifest.json` holds their sha256):

- `packages/ui-port/src/local/outbox.ts`: `OutboxReducer`. It holds the pure rules (`admit`, `enqueue`, `heads`, `sendable`, `begin`, `expire`, `recover`, `settle`, `confirm`, `staleFollowers`, `discard`, `resolve`, `orphaned`) and `REPLAY_WINDOW_MS`.
- `packages/ui-port/src/local/engine/drain.ts`: `Drainer.drainScope`, which takes the Web Lock, runs recover and expire, then loops pick+begin → send → settle → `runEffect`. It also owns `fetchCurrent` on a 412.
- `packages/ui-port/src/local/engine/writes.ts`: `Writes.write`. Admission goes through `enqueueIntent`; a paused tab stamps the database it queues into (`stampOpen`). Without Web Locks a write goes through `sendDirect`, with no row.
- `packages/ui-port/src/local/engine/intents.ts`: `guard` (PendingSync), `resolve`, `discard`.
- `packages/ui-port/src/local/memory.ts`: the in-memory ports the replays run on. Its `local` KeyValue area is shared by an origin's tabs, as `localStorage` is, so the session epoch is too. The replay checks cover it.
- `packages/ui-port/src/local/{progress,schema,engine/delta}.ts` cover pending IDs, derived pages and local summary replacement. Only the replay tests the marker comparison during delta repair. TLC omits pagination and summary projection.
- `packages/ui-port/src/local/cache.ts`: `CachePlanner` (`planChanges`, `planCheckpoint`, `planList`, `planRecord`, `guardPlan` with the `checkpointAfter` CAS, `readAt`).
- `packages/ui-port/src/local/engine/context.ts`: `guardCache`, `cacheStorage` (a commit drops while paused), `cursorBefore`, `tagRead`, `admissionLock`, `withAdmission`.
- `packages/ui-port/src/local/ports.ts` and `engine/{push,tracking,layer}.ts` cover `subscribeChanges`, foreground changes, lock acquisition, the catch-up pull, the sliding nudge queue, session restarts and workspace revocation.
- `packages/ui-port/src/local/engine/lookups.ts` checks session and Workspace access before returning or storing lookup replies. The cache replay also exercises revocation while a lookup is in flight.
- `packages/ui-port/src/local/engine/reads.ts` covers the warm record return in `getThrough` and the foreground list and record replay cases.
- `packages/ui-port/src/local/engine/backfill.ts`: `Backfill.batch` commits the next list cursor and remaining ids with the page or detail records. A raced detail batch is dropped entirely. The replay covers the checkpoint and session boundary for a single resumed batch. TLC does not model pagination, query indexes, quota, or eventual completion.
- `packages/ui-port/src/local/{policy,facade,engine/landConfirmed}.ts` cover unified `LocalStore.online` write-through interception (`confirms`, `confirmedPlan`, `landConfirmed`), cursor capture (`readAt`), and `guardCache` / in-tab `announce` landing.
- `packages/ui-port/src/local/engine/sync.ts`: `pull`, `invalidateWorkspace`, `followFeed`, `applyPage`, `refetch`, `rehydrate`.
- `packages/ui-port/src/local/engine/{revoke,session,layer}.ts`: `sessionLost`, `wipeCaches`, `stampScopes`, `sweepExpired`, `withListed`, `nextEpoch` and `markBoundary` (the origin's session epoch), `activate` (adopt, sweep, retire, resume or wipe the own cache), `onActivated` (`resumeUser`, or `wipeUserCaches` for a shared-device session), `onSignedOut`, `pause`, `signOut` (count, then drop under the admission lock; a shared-device session stamps instead), `freshNotice` and `onSessionNotice` (under the activation permit), `onNotice`, `tick`.
- `packages/ui-port/src/local/outbox.ts` also holds the retention rules the session model checks: `retentionExpired`, `clampCreated`, `resumeAfterSignIn`, `RETAIN_AFTER_LOSS_MS` (72 h) and `RETAIN_AFTER_NEWEST_MS` (168 h).

`drain.ts` and `writes.ts` are covered by all three models: the outbox model checks the drain loop and admission, the cache model checks the CacheWrite after a 2xx and the admission lock, and the session model checks `mayDrain`, `Unauthorized` without a user and shared-device `sendDirect`.

If `bun run verify:formal --check-digests` names these checks, run them.

## Run

```sh
bun run verify:formal --only local-outbox.model --only local-outbox.replay --only local-cache.model --only local-cache-reader.model --only local-cache.replay \
  --only local-session.model --only local-retention.model --only local-resume.model --only local-signins.model \
  --only local-session.replay
```

Exit 0 means:

- The seven base models passed (LocalOutbox, LocalCache under its base and single-tab two-intent reader configs, and LocalSession under its session, retention, resume and sign-ins configs).
- Each of the 11 outbox, 20 cache, 1 cache-reader, 18 session, 5 retention, 2 resume and 1 sign-ins mutants failed with its declared violation.
- The outbox, cache and session replays matched the model at the observation points described below.

`LocalSession_wide.cfg` fails `LiveSessionUnstamped` on an open product counterexample (see the coverage record), so `bun run verify:formal --wide` and the nightly fail on `local-session.model` until the product is fixed. The invariant stays strict. The nightly's next step, `bun run test` with `KVITBIT_FORMAL_WIDE=1` (`.github/workflows/nightly.yml`), has no `if:`, so GitHub skips it after that failure, and the wide property tests (such as the full `can()` enumeration) do not run in the meantime.

Measured on one TLC worker on a loaded 12-core machine: the outbox base takes about 60 s, and most mutants fail within 10 s, `heads-ignore-aggregate` in about 55 s. The outbox replay takes about 60 s: it runs TLC once per witness without VIEW, then plays the trace. The LocalCache base takes about 60 s and its replay about 20 s. The LocalSession checks take about 55 s (session, the base about 15 s), 40 s (retention), 25 s (resume) and 13 s (sign-ins). The replay takes about 2 min. PR CI runs every check in `//#formal:all` at once on a 2-vCPU runner, and each TLC run has its own timeout, so keep the PR bounds small (see the coverage record, review round 1).

The nightly job runs `bun run verify:formal --wide` (turbo `//#formal:wide`): `LocalOutbox_wide.cfg` (about 8 min), `LocalCache_wide.cfg` (about 7 min) and the three LocalSession wide configs (see Bounds). `local-signins.model` has no wide config, so the nightly runs its base config. Locally, `bun run verify:formal --wide` runs the same configs. The nightly `formal-wide` job has a 60-minute cap for every wide check together. Tools are pinned in `formal/toolchain/toolchain.json`: tla2tools 1.7.4 and JDK 17. Bun is 1.4.2 (also run on 1.4.4). TLC logs land in `formal/.cache/logs/local-{outbox,cache,session,retention,resume,signins}.model.*.log`.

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
| `Discard(i)` / `Resolve(i, rev)` | `LocalStore.discard` / `resolve`. A reviewed stale server edit must be a head and use a nonzero revision. Its key generation advances and attempts reset. Accepting the current version is a discard. Followers turn Stale with `headResolved`. Resolving an edit of a discarded create is refused (`orphaned`). |
| `OnlineOp(a)` | `guard`. PendingSync while the aggregate has any undrained intent. Otherwise the server applies the call and the page re-reads the record. |
| `Foreign` / `Tick` / `ClockBack` | Another device edits `e`. 11 h pass, or the device clock is set back by 11 h, only with nothing on the wire and no tab holding the lock: a drain only waits on a send. |

Invariants:

| Invariant | Meaning |
|---|---|
| `MutualExclusion` | At most one tab holds the scope's drain lock. |
| `FifoPerAggregate` | Nothing is sent while an older intent on its aggregate is undrained. |
| `CreateBeforeEdit` | No edit leaves with a pending target. |
| `OrphanEditsNeedUser` | An edit whose create was discarded stays out of the queue. |
| `NoInventedRevision` | Every If-Match the client sends is a revision the server returned. A queued follower also holds no predicted revision. |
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

### Push and session boundaries (#534, after reactive reads in `6074a63ba`)

`CombinedSpec` explores both the original initial state and a push scenario. Both include the stream state in `View`. The original bounds stay unchanged. Keeping the scenarios separate avoids multiplying lock handoffs by every outbox and retention interleaving. The push scenario in LocalCache starts with the shared record and list at revision 1, checkpoint 0. It reuses the ordinary feed, refetch and rehydration actions. A set of leaders lets the lock mutant admit both tabs.

| Mutant | Check | Failure |
|---|---|---|
| `two-sse-leaders` | `SseLeaderUnique` | A second tab subscribes while the first holds the lock. |
| `no-connect-catchup` | `EventualCatchUpAfterMissedNudge` | The leader becomes idle behind the feed. |
| `nudge-advances-cp` | `NudgeNeverAdvancesCheckpoint` | A hint writes the cursor without a page commit. |
| `old-snapshot` | `NoStaleReadOnLiveCache` | A fresh warm read returns an earlier revision than storage. |
| `sse-survives-signout` (LocalSession) | `NoSseCommitAfterSessionEnd` | A late reply recreates a dropped database. |

A connected write queues a coalesced hint. A disconnect can discard that hint and interrupt a pull. Catch-up is a safety check when a leader has no pending hint, queued rerun or active pull. TLC assumes connected hints arrive or the connection closes. It gives no deadline or fairness guarantee. `RevokedCacheEmpty` checks that access loss wipes the scope and prevents reacquisition. LocalSession captures one stream owner, then allows a late reply across cookie loss, sign-out and activation of the same or another user, including shared-device mode. A restart invalidates the attempt. Cookie loss represents a denied request. The model omits transport timing, follower leases and the interval before another tab observes a session change.

The replay helper selects `PushWitnessSpec` with the ordinary named-tab witness bounds. The scripted remote answers synchronously, so the cache replay injects environmental changes between pulls. `Handoff` hides the leader, misses a write and checks the successor's cached record. `Reconnect` injects the server rotation frame, misses a write, then advances the retry clock. `PushMismatch` compacts before nudge delivery and checks the new head request and rehydrated record. `AccessLost` checks the blocked row, removal from active workspaces, the intact sibling checkpoint and the unpaused user. `PushUnauthorized` checks that the stream opened with the committed cursor and that the session pauses and loses its cache. Server rotation timing itself belongs to server tests.

The cache replay also enumerates foreground reads through `engine/reads.ts` with the fake server in `test/local/support.ts`. It places one edit, deletion or expiry before, during or after a list or detail read, then goes offline. The assertions cover list freshness, the visible record revision and the session wipe. This is separate from the TLC state space and does not cover every browser interleaving.

Two tabs share one Workspace database. One record `x` exists at revision 1 before the feed starts. Other devices write `x`, the server may compact its feed once, and the session ends once: by a lost cookie or a sign-out. The model's header states its granularity in full.

| Step | Code |
|---|---|
| `SyncStart(t)` / `FeedLand(t, e)` | `followFeed`: a feed page from the checkpoint. Its commit stores the new cursor only if it is past the stored one (`checkpointAfter` CAS). An upsert marks the list stale. A `cursor_mismatch` wipes the cache and rehydrates. A 401 on a feed, head, list or detail read runs `sessionLost`. |
| `HeadLand` / `ListLand` / `GetLand` | `rehydrate` and `refetch`. Each read is tagged with the cursor read before it (`readAt`). A moved cursor drops the list and marks its records stale. With no checkpoint, the cache drops tagged replies even if the request began before bootstrap. |
| `Enqueue(t)` | `enqueueIntent` under the admission lock `${databaseName(scope)}:admit`. |
| `DrainSend(t)` / `DrainLand` | The drain's pick, cursor read and send, then the atomic `ScopeStorage.settle` (outbox removal + CacheWrite through `guardCache`, tagged with that cursor). Without a checkpoint the reply cannot restore a record. The same guard covers conflict recovery GETs. |
| `OnlineWriteStart(t)` / `OnlineWriteLand` | `LocalStore.online` write-through (`landConfirmed`): guarded by empty outbox (`PendingSync`), active unpaused tab and live cookie, captures `sentAt` before sending, then commits confirmed views with `readAt(sentAt)` and marks lists stale. |
| `ReadBegin(t)` / `ReadEnd` | Two-step collection reader (`Reads.getThrough` / `listThrough`): reads outbox first, then cache (skipping raced records). |
| `SessionLost(t)` / `Hear(t)` | A 401: pause, wipe every cache, notify `session`. The other tab's notice handler pauses and wipes; on `signedOut` (`onSignedOut`) it also forgets its user. |
| `SignOutCount(t, mode)` / `SignOutDrop` | `signOut`: pause, count unsynced intents under the admission lock, then drop the databases (keeping a non-empty outbox in `keepUnsynced` mode) and notify `signedOut`. |
| `OtherWrite` / `Compact` / `LoseCookie` | Server events. |

| Invariant | Meaning |
|---|---|
| `CacheCovered` | A fresh record and a fresh list holding it must cover the revision at the checkpoint. A tombstone removes the list. A racing record reply can land stale and must be validated before display. |
| `OverlayMonotone` | For unpaused, non-wiped, non-deleted collection records whose settle committed a `CacheWrite`, any collection read observing intent `i` absent sees a cached revision at or above `i`'s confirmed revision. |
| `CachesStayEmpty` | Once every tab is paused or signed out and no sign-out is mid-drop, the cache is empty. |
| `NoSilentLoss` | An intent leaves the outbox only when it drained or the user discarded it at sign-out. |
| `CheckpointMonotone` | Action property: the checkpoint moves forward only, apart from a reset to none. |
| `TypeOK` | Variables keep their types. |

Mutants: `no-cas` (`CheckpointMonotone`); `mismatch-no-wipe`, `list-unguarded`, `fresh-list`, `unanchored-fresh`, `drain-no-readat`, `refetch-no-readat`, `writethrough-no-readat` (`CacheCovered`); `settle-outbox-before-cache`, `read-cache-before-outbox` (`OverlayMonotone`); `lost-keeps-cache`, `drain-unguarded`, `notice-only-pauses`, `signout-no-pause` (`CachesStayEmpty`); `signout-ignores-unsynced`, `signout-no-lock` (`NoSilentLoss`). The manifest describes each.

## The model (`formal/local-outbox/LocalSession.tla`)

Two tabs of one origin, users `u` and `v`, one Workspace database per user (cache flag, outbox, `lostAt`), and one session cookie. Each engine entry point is one atomic step, except `activate`: its `adopt` and its cleanup are two steps, so other tabs act in between. The session notice handler (`onSessionNotice`) holds the activation permit, so it never runs on the activating tab in between. `write` and `guard` only wait for an activation in flight (`settled`) and release the permit before they run. The model makes each of them one step that is disabled during an activation, so an activation that starts inside a write or a guard is not modelled. `signOut` takes no permit; the model assumes a tab does not sign out during its own activation.

Session notices carry an epoch from `nextEpoch`, a `localStorage` counter every tab bumps under one Web Lock, and each tab keeps `sessionAt`. The tab's own `adopt` and `signOut` set `sessionAt` to a fresh epoch; a loss marks no boundary. `freshNotice` ignores a notice whose epoch is below `sessionAt`, and otherwise sets `sessionAt` to it. The model's `sat` and each notice's `ep` are naturals, and a fresh epoch is one more than the largest still held, so epochs follow event order and never tie. Time counts in days on two clocks: `now`, the device clock the engine reads (it may be set back), and `real`, a ghost of elapsed time. Retention ends at max(newest `createdAt` + 7, `lostAt` + 3) days, i.e. 168 h and 72 h. Writes create contacts, so each intent is its own aggregate and a drain sends every queued intent. The spec's header states its granularity in full.

| Step | Code |
|---|---|
| `SignIn(t, w, e)` | The shell sets the cookie, then `activate(w, {ephemeral: e})` takes the activation permit and runs `adopt`: pause, mark the boundary (`sessionAt` := a fresh epoch), forget a different user, take `w` and the flag. |
| `Activated(t)` | `activate`'s cleanup for the `w` and `e` it started with: `sweepExpired`, notice `activated` (or `activatedEphemeral`), `retire` other users' databases under the admission lock, then the own databases (`resume`: clear `lostAt`, NeedsSignIn → Queued; ephemeral: wipe the cache), unpause, and `drainAll` unless ephemeral. |
| `LoseCookie` | The server ends the session. |
| `SessionLost(t)` | `sessionLost`: pause, wipe every cache, stamp `lostAt` once on every database, sweep, notice `session`. It marks no boundary. |
| `SignOut(t, mode)` | `signOut`: drop the stored user's databases under the admission lock (`keepUnsynced` refuses while intents wait), then mark the boundary. A shared-device session has no stored user and stamps the user's earlier databases instead. Forget the user, pause, notice `signedOut`; the shell clears the cookie. |
| `Hear(t)` | `onSessionNotice` for the oldest notice, after any activation in flight. A notice older than `sessionAt` is ignored (`stale`). Otherwise `sessionAt` takes its epoch, and: `session` (`Session.pause`) pauses, wipes every cache and stamps the tab's user's databases. `signedOut` (`onSignedOut`) pauses, forgets the user, wipes and stamps that user's databases. `activated` for this tab's user takes the shared-device flag, then wipes the user's caches (`wipeUserCaches`, shared) or resumes its databases (`resumeUser`, stored), unpauses, and drains unless shared. `activated` for another user pauses, forgets the user and stamps its databases. |
| `Write(t)` | `Writes.write`, after any activation in flight. No user: `Unauthorized`. A shared-device session (no stored user) sends direct, refused while paused; a 401 runs `sessionLost`. Otherwise `enqueueIntent` under the admission lock, creating the database if missing; a paused tab stamps it in the same admission (`lostAt ?? now`). |
| `OnlineWrite(t)` | `guard` on a non-read call: `Unauthorized` without a user or while paused; otherwise sent. |
| `Read(t)` | Bootstrap and read a page through `workspaceScope`. The real engine checks for an active stored session. The fake feed answers only when the cookie matches. |
| `DrainSend(t)` | `drainAll` on a later pass. `mayDrain` before the first transaction and again under the activation permit before dispatch. A different stored account in the shared session marker leaves the picked row queued. 2xx drains and updates an already bootstrapped cache, 401 marks the oldest NeedsSignIn and runs `sessionLost`, 403 (another user's cookie) blocks. |
| `TabTick(t)` | `tick` of a paused or user-less tab: `sweepExpired`. |
| `Tick` / `ClockBack(d)` | A day passes; the device clock is set back. |

Each sweep clamps a stamp and each intent's `createdAt` ahead of the clock to now (persisted), then drops what outlived its retention, all under the admission lock. The `sweep_without_lock` mutant splits the read from the drop (`SweepDrop`).

The VIEW leaves out `act` and `hist`, which no step reads. It does keep `StepChecks`, the values of the four invariants that read `act` (`RetentionEnforced`, `ResumeReadies`, `EphemeralWipesOwnCache`, `SignInRetiresOthers`). Without them, a violating state shares its view with a state another step reached first, and TLC never checks it. Where those invariants hold, the extra components are constant and the state counts stay the same. Epochs enter the VIEW by rank among the epochs held (each `sat` and each pending notice's `ep`): only their order decides a later step.

| Invariant | Meaning |
|---|---|
| `NoSilentLoss` | A live intent is in its user's outbox; an intent leaves only by a drain, a discarding sign-out, a sweep past retention or another user's sign-in. |
| `RetentionFloor` | No sweep drops an intent before 3 elapsed days since the loss and 7 since the newest intent. |
| `LossNotExtended` | In a stamped database neither `lostAt` nor any `createdAt` is later than the first stamp's or any later sweep's clock reading: a later loss or a clock set back never extends retention. |
| `RetentionEnforced` | Right after each sweep site (`sessionLost`, a 401 on a drain or a direct write, `activate`, a paused tab's tick) no stamped database is past its retention. |
| `NoOrphanDatabase` | Once every tab is current, each database belongs to a user an unpaused or activating tab holds, or carries a loss stamp. A paused holder does not count: nothing guarantees it resumes. |
| `SessionHeld` | Once every tab is current, the cookie's user is held by an unpaused tab: no notice older than a sign-in paused or forgot the session it started. |
| `LiveSessionUnstamped` | Once every tab is current, no database of a user whom an unpaused stored-mode tab holds under that user's cookie carries a loss stamp. Such a stamp would start a live outbox's retention, and stamp-once would keep it through the next real loss. |
| `NoUnheldDatabase` | The original, weaker form: any tab holding the user counts, paused or not. The three stamp mutants aim at it, since their breaks leave a database with no holder at all. |
| `ResumeReadies` | Right after an activation that still holds `w` under `w`'s cookie, `w`'s database has no loss stamp and no intent waiting for sign-in. |
| `EphemeralWipesOwnCache` | Right after a shared-device activation, its user's cache is empty. |
| `EphemeralLeavesNoCache` | Once every tab is current, no user a shared-device session holds has a cache on the origin. |
| `SignInRetiresOthers` | A sign-in leaves no other user's database. |
| `UserMatchesCookie` | A current tab holds no user other than the cookie's. A tab is current once it handled every notice and no other tab's activation, whose notices are still to come, is in flight. |
| `NoCrossUserWrite` | No request leaves such a tab, or a paused tab, under another user's cookie. A paused tab may not have heard the sign-in that changed the cookie yet; its pause is what stops the send. |
| `NoStoreAfterSignOut` | No such tab writes the database of a user who signed out. |
| `EphemeralStoresNothing` | A tab without a stored user (signed out, forgotten, shared-device) writes no cache or outbox row. |
| `TypeOK` | Variables keep their types. |

Mutants (`Bug` constant; each must fail):

| Mutant | Breaks | Must violate |
|---|---|---|
| `retire-keeps-outbox` | `activate` keeps another user's non-empty outbox (the earlier rule) | `SignInRetiresOthers` |
| `activated-keeps-user` | `onActivated` for another user pauses but keeps the user | `UserMatchesCookie` |
| `activated-no-stamp` | `onActivated` for another user forgets without stamping | `NoUnheldDatabase` |
| `signedout-as-session` | `onSignedOut` only pauses and wipes, keeping the user | `NoStoreAfterSignOut` |
| `signedout-no-stamp` | `onSignedOut` forgets without stamping | `NoUnheldDatabase` |
| `signedout-drops` | `onSignedOut` drops the user's databases, outbox included | `NoSilentLoss` |
| `write-without-user` | `write` and `guard` send without a user | `NoCrossUserWrite` |
| `ephemeral-caches` | a shared-device read caches through the user's scope | `EphemeralStoresNothing` |
| `ephemeral-keeps-cache` | a shared-device activation leaves the user's cache | `EphemeralWipesOwnCache` |
| `ephemeral-signout-no-stamp` | a shared-device sign-out leaves the user's earlier outbox unstamped | `NoOrphanDatabase` |
| `paused-direct-sends` | `write` sends directly from a paused shared-device tab | `NoCrossUserWrite` |
| `ignore-notice-epoch` | `freshNotice` applies a notice older than the tab's `sessionAt` | `SessionHeld` |
| `lost-marks-boundary` | `sessionLost` marks a session boundary, so an older `signedOut` is ignored | `NoStoreAfterSignOut` |
| `activated-no-resume` | `onActivated` for the same stored user unpauses without `resumeUser` | `LiveSessionUnstamped` |
| `pause-no-stamp` | `Session.pause` pauses and wipes without stamping | `NoOrphanDatabase` |
| `paused-queue-no-stamp` | a write admitted while paused leaves its database unstamped | `NoOrphanDatabase` |
| `ephemeral-notice-no-wipe` | `onActivated` for a shared-device session of the same user keeps the cache | `EphemeralLeavesNoCache` |
| `notice-without-permit` | `onSessionNotice` runs without the activation permit | `NoOrphanDatabase` |
| `restamp` | each loss overwrites `lostAt` | `LossNotExtended` |
| `no-clamp` | the sweep leaves a `lostAt` ahead of the clock | `LossNotExtended` |
| `no-clamp-created` | the sweep leaves a `createdAt` ahead of the clock | `LossNotExtended` |
| `sweep-without-lock` | a paused tab's sweep drops without the admission lock | `RetentionFloor` |
| `lost-no-sweep` | `sessionLost` stamps without `sweepExpired` | `RetentionEnforced` |
| `activate-no-sweep` | `activate` skips `sweepExpired` | `RetentionEnforced` |
| `resume-keeps-stamp` | `resume` requeues NeedsSignIn intents but keeps the loss stamp | `ResumeReadies` |

The first eighteen run under `local-session.model`, except `notice-without-permit`, which runs under `local-signins.model`. The next five run under `local-retention.model` and the last two under `local-resume.model`. `activated-no-stamp` and `signedout-no-stamp` aim at `NoUnheldDatabase`: their breaks leave a database that no tab holds at all.

`ephemeral-signout-no-stamp` needs the second sign-out of the sessions bounds. With 1 sign-out, the database a shared-device sign-out leaves is still held by the other tab, and that tab's `onSignedOut` stamps it, so the mutant passes every invariant. In its counterexample, tab `a` queues as `u`'s stored session, then turns shared-device when `b` signs in to `u` on a shared device, and both tabs sign out; neither sign-out stamps `u`'s database. The `EphemeralSignOut` replay reaches a shared-device sign-out whose own stamp is new, so removing that stamp also fails the replay.

`notice-without-permit` needs a third sign-in, so it runs under `local-signins.model` (3 sign-ins, 1 write on day 0, no server session end). Its `Bug = "none"` config, `LocalSession_signins.cfg`, passes every declared invariant at those bounds, so the kill comes from the mutant. It leaves out `LiveSessionUnstamped`, which fails there at depth 13 on the open counterexample; `LocalSession.cfg` keeps it. In the counterexample, `a` queues as `u`, forgets `u` on `b`'s activation as `v` and signs in to `u` again; `a` applies `b`'s sign-out between its `adopt` and its cleanup, and the cleanup resumes the database the notice stamped.

## Bounds

### LocalOutbox

**Base (`LocalOutbox.cfg`).** Settings:

- Tabs `{a, b}` under symmetry.
- Web Locks present or absent.
- Ticks 0..2 of 11 h.
- At most 1 fault (a lost reply, a 422, a foreign edit or the clock set back).
- At most 1 crash.
- At most 1 user step (discard, resolve or an online-only call).

Result: 344,737 distinct states, complete search.

**Wide (`LocalOutbox_wide.cfg`, nightly).** The same, plus ticks 0..3 (past the 24 h key retention) and 2 user steps. Previous result before reviewed edits: 3,794,641 distinct states, depth 42, complete search. It takes about 8 min on one worker (timeout 900 s).

The model abstracts the user-selected payload as a new key generation. The replay checks the replacement body at the transaction boundary. Membership, field comparison, tab-local starting evidence and rejecting a superseded decision are covered by engine and comparison tests outside TLC. A prediction can be corrected by review before it reaches the wire, so `NoInventedRevision` also checks the queued follower itself.

**Mutants.** Each mutant config states its own bounds. `heads-ignore-aggregate`, `invent-chained-revision` and `resolve-requeues-orphans` need 2 user steps. `no-replay-cutoff-duplicates` needs ticks 0..3, past the key retention.

**Replay.** `LocalOutbox_witness.cfg` has the base bounds without VIEW or SYMMETRY, so states that differ only in `act` stay apart and traces name real tabs. The 12 shortest witness traces (`W_*` in the spec):

- `ChainedCreate`
- `Reviewed` checks the new request key, replacement payload, reset attempts and reviewed revision after a 412.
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

**Base (`LocalCache.cfg`).** Tabs `{a, b}` under symmetry; 1 write by another device; 1 queued update; 1 feed compaction; one session end. The push scenario uses the same write and compaction bounds.

**Wide (`LocalCache_wide.cfg`, nightly).** 2 writes by other devices and 1 queued update. Before the list revision and 401 changes the wide run found 5,224,901 distinct states, depth 28, complete search, about 7 min (timeout 1200 s). Before the `signedOut` notice, with 2 queued updates as well it reached 39,650,383 states in about 51 min, past the nightly job's 60-minute cap; with 1 write and 2 updates, 7,800,101 states in about 14 min.

**Replay.** `LocalCache_witness.cfg` has the base bounds with named tabs and no VIEW or SYMMETRY, so traces name real tabs. 15 witnesses: `ExpiredFeed`, `Invalidated`, `RefetchFresh`, `CasRaced`, `MismatchResync`, `ListRaced`, `HearWipes`, `HearSignedOut`, `DrainDropped`, `DrainStale`, `DrainUnanchored`, `ListAfterSignOut`, `Drain401`, `SignOutDiscard`, `EnqueueAfterSignOut`. After every step the harness compares the cached record's revision and stale flag, the list revision or stale marker, the checkpoint, the outbox and blocked intents, each tab's user, paused flag and pending call, the send in flight, the sign-out at its drop, and the server's feed, clock, compaction and cookie loss.

### LocalSession

**Sessions (`LocalSession.cfg`, `local-session.model`).** Tabs `{a, b}` and users `{u, v}` under symmetry; 2 queued writes on day 0; day 0; 2 sign-ins; 1 session the server ends; 2 sign-outs; no clock set-back. No retention can end before day 3, so later days add nothing the retention and resume configs do not check. The push scenario adds one outstanding stream reply.

**Retention (`LocalSession_retention.cfg`, `local-retention.model`).** Tabs `{a, b}` under symmetry and one user; 2 queued writes on days 0..1; days 0..8, past the 7-day newest-intent leg; 1 sign-in; 1 session end; 1 sign-out; 1 clock set-back to any earlier day. It declares every invariant except `SignInRetiresOthers`, `UserMatchesCookie` and `NoCrossUserWrite`, which need a second user. Every declared invariant passes: 120,396 distinct states, depth 22.

**Resume (`LocalSession_resume.cfg`, `local-resume.model`).** The retention invariants with one user; 1 queued write on days 0..1; days 0..8; 2 sign-ins, so `activate`'s sweep drops an outbox past its retention and `resume` runs after a loss; 1 session end; no sign-out or clock set-back. Every declared invariant passes: 67,137 distinct states, depth 23.

**Sign-ins (`LocalSession_signins.cfg`, `local-signins.model`).** Tabs `{a, b}` and users `{u, v}` under symmetry; 1 queued write on day 0; day 0; 3 sign-ins; no server session end; 1 sign-out; no clock set-back. It declares every invariant but `LiveSessionUnstamped`, which fails there at depth 13 on the open counterexample. Every declared invariant passes: 23,501 distinct states, depth 18. It has no wide config: `LocalSession_wide.cfg` already runs 3 sign-ins.

**Wide (nightly).** Each wide config declares the same invariants as its base. `LocalSession_wide.cfg` fails `LiveSessionUnstamped` at depth 13 on an open product counterexample (see the coverage record). Its row is a one-off local run with that invariant removed, in which every other invariant passed. No CI check runs that search:

| Config | Widening | Distinct states | Depth | Time (one worker) |
|---|---|---|---|---|
| `LocalSession_wide.cfg` | 3 sign-ins and days 0..1, but 1 sign-out | 4,671,207 | 24 | about 24 min (timeout 2700 s); about 95 s to the open counterexample |
| `LocalSession_retention_wide.cfg` | writes on days 0..8 | 1,026,406 | 22 | about 4.5 min |
| `LocalSession_resume_wide.cfg` | 1 clock set-back | 957,337 | 24 | about 4.5 min |

Retention with 2 sign-ins took about 15 min. Writes on days 0..8 replaced it: the resume check already runs 2 sign-ins over days 0..8.

**Mutants.** Each mutant config states its own bounds. `sweep-without-lock` lets writes land on days 0..8, so one can fall between the sweep's read and its drop. `activate-no-sweep` and `resume-keeps-stamp` use the resume bounds. `notice-without-permit` runs the sign-ins bounds (see Mutants).

**Replay.** `LocalSession_witness.cfg` (the sessions bounds) and `LocalSession_witness_retention.cfg` (the retention bounds) have named tabs and users, `None = "none"` and no VIEW or SYMMETRY. 32 witnesses: `StampOnce`, `ClampBack`, `Expired`, `Drain401` and `LostSweeps` under the retention bounds; `Resume`, `RetireOutbox`, `ActivatedForgets`, `SignedOutForgets`, `SignedOutStamps`, `ActivatedStamps`, `ForgotRefused`, `WriteRefused`, `HeardAfterActivation`, `EphemeralWipesCache`, `EphemeralDirect`, `EphemeralKeepsStamp`, `EphemeralSignOut`, `ResumedDrain`, `HeldAgain`, `StaleHeld`, `StaleRefused`, `PausedDirectRefused`, `AdoptsFlag`, `StaleSession`, `StaleSignedOut`, `StaleActivated`, `SignedOutAfterLoss`, `PauseStamps`, `PausedQueueStamps`, `EphemeralNoticeWipes` and `HeardResumes` under the sessions bounds. A witness that shows a fix names the fixed step's outcome in `act` (for example `paused-stamped`, `ephemeral-stamped`, or `stale` with `other`), so the shortest trace cannot reach it another way.

The harness runs two tabs on one `LocalMemory` origin, offline, against a fake server that answers 401 without a cookie, 403 under another user's cookie and 2xx otherwise. `SignIn` forks `activate` and holds it at its first origin listing after `adopt` (a gate on the tab's `LocalPersistence.scopes`); `Activated` releases it and joins the fiber, the drain it forks included. After every step it compares the clock, the cookie, each user's database (cache, `lostAt` in days, each outbox row's state and `createdAt` day), each tab's user, shared-device flag, paused flag, `sessionAt` and unhandled session notices with their epochs, the ids the server applied, and the model's ghost flags against the fake server's one flag, `xwire` (a send under another user's cookie). Epochs compare by rank among the epochs held, as in the VIEW, since the origin's counter and the model's differ in value.

## Assumptions and what is not covered

- One user, one Workspace scope and one origin. The online-only call stands for every `online: true` endpoint, and Contacts stand for every collection.
- Each outbox transaction is one atomic step, as an IndexedDB readwrite transaction is. The memory adapter's `updateOutbox` reads and writes without a lock of its own. Only the drain lock and `drainGate` serialise its callers, and the model does not interleave inside it.
- The guard's outbox read and the online call's server effect form one step. In the code, `intents.guard` reads the outbox and then the HTTP call goes out (`intents.ts` `guard`, `layer.ts`), so an intent another tab queues inside that window is not refused. The 412 settle and its `fetchCurrent` also form one step.
- Time moves in 11 h ticks, only with nothing on the wire and no lock holder. Sub-tick backoff timing is not modelled; Backoff rows are due at the next pick. The drain reads the clock just before each outbox transaction (`drain.ts` `pick`), so a tab suspended between that read and the send can send a create past the 22 h window. The 2 h margin between the window and the server's 24 h key retention covers such a suspension; a longer one can create a record twice. No client-side check can close this, because the send itself can be delayed.
- 401 (`NeedsSignIn`), session loss, sign-out, the change feed and cache resync are out of the outbox model. The LocalCache model covers them.
- The outbox model and its replay assume a signed-in user with a stored (not shared-device) session for the whole run. `Unauthorized` without a user, shared-device writes and the retention clock are in LocalSession.
- How the replay interleaves (`localOutbox.replay.test.ts`):
  - The harness gates the scope's drain-lock grant, every `updateOutbox` inside a drain, and every send. Other locks pass through.
  - A crash closes the tab's Effect scope, which interrupts its drain mid-send.
  - The fake server implements C2 and C3 for Contacts only.
- LocalCache:
  - Each cache commit is atomic with its paused check. On IndexedDB a pause landing after the check is answered by a second wipe after the commit, so a commit can be visible for a moment.
  - `sessionLost` and the notice handler are atomic. Sign-out's count and drop are two steps.
  - Not modelled: query projection, subscriber scheduling, background repair after a 304, network page reads through `reads.ts`, the 412 `fetchCurrent` path and direct-send denial (exercised by `formal/local-outbox/localCache.replay.test.ts`), re-activation, the Account database and other collections. LocalSession covers `activate`, `retire` and the notices between users.
  - No tab crashes. A tab that dies between a cache commit and the session wipe can leave cached data at rest until the next activation. ADR-0014 leaves data at rest after tab death open.
  - Cross-lock races neither model sees: a sign-out discard against a drain send already in flight, the `keepUnsynced` window between settle and the CacheWrite, and `discard`/`resolve` outside the admission lock.
  - LocalMemory recreates a dropped database on a later commit, and IndexedDB does not. The model follows LocalMemory.
  - The replay holds every feed, head, get and Contacts list request until the model lands it. A send applies on the server when it goes out, and its reply waits for `DrainLand`.

- LocalSession:
  - Each engine entry point is one atomic step, apart from `activate` (two steps: `adopt`, then the cleanup with the drain it forks). The drain `onActivated` forks is part of its step. So the model does not see a fiber whose user changes midway inside the cleanup or a drain: `drainHeld`'s second `mayDrain`, or a wipe listing a database another fiber then drops. `withListed` closes the list-then-open race in code.
  - The sign-in screen shows only while the tab is signed out or paused, and two tabs' sign-ins do not overlap within one activation's cleanup (a few IndexedDB transactions). A notice that arrives during the tab's own activation waits for the permit, and is then judged against the `sessionAt` its `adopt` set.
  - A tab does not sign out during its own activation: `signOut` takes no activation permit (`layer.ts`), but the sign-in screen offers no sign-out. Another tab's sign-out during the activation is modelled.
  - A tab that has not yet heard a sign-in or sign-out can still send under the new cookie (the BroadcastChannel window). A tab counts as current only once it handled every notice and no other tab's activation is in flight, and the invariants are scoped to current tabs.
  - The fake server, and the model, assume the API answers 401 to a request without a session cookie and 403 to a request for another user's Workspace. The model does not check that the real API does.
  - The device clock moves forward with elapsed time and may be set back; it never jumps ahead of elapsed time. A clock set forward would shorten retention, and nothing on the client can detect it.
  - Notices reach each tab in order. Each carries an epoch from `nextEpoch` (`revoke.ts`), and `freshNotice` ignores one older than the tab's last own sign-in or sign-out. The model draws each epoch one above every epoch held, so two never tie. In the product the bump holds the Web Lock `kvitbit-web:session-epoch`. Without Web Locks two tabs can draw the same epoch, and a tie counts as fresh; that race is not modelled. A notice without an epoch, from an older bundle still open in another tab, always applies; that is not modelled either.
  - Epochs never depend on the device clock, so a clock set back reorders no notice. The clock only moves retention.
  - The model draws an epoch and posts its notice in one step. The product posts after releasing the epoch lock (`revoke.ts` `noticeSession`), and every applied notice advances `sessionAt`. The model assumes each tab's notices arrive at the other tab in epoch order. That needs one tab's `noticeSession` calls never to overlap, and nothing serializes them: a forked drain's 401 `sessionLost` and a `signOut` could. With three or more tabs, a tab can also receive two senders' notices out of epoch order and ignore the older one. Neither is modelled or excluded by the code; both were reported to the session owner as unverified.
  - The replay runs with Web Locks available; no `locksAvailable: false` mode is tested.
  - `sessionLost` runs in the model only on an unpaused tab, which bounds it. The product's `onSessionLost` has no permit and no paused check. A repeat on a paused tab stamps nothing new and sweeps as a paused tab's tick does. It also posts another `session` notice, which the model does not explore.
  - `signOut` marks a boundary even with no user; the model's `SignOut` needs a user. A user-less tab ignoring older notices changes no database.
  - The browser adapter (`@kvitbit/local-adapters`, `packages/local-adapters/src/browser/coordination.ts`) carries `epoch` across the BroadcastChannel. That file is outside the covered files; `apps/web/test/local/coordination.test.ts` unit-tests it.
  - A long shared-device session does not sweep the user's earlier stamped outbox: `tick` sweeps only when paused or user-less. The next sign-in, loss or paused tick sweeps it.
  - Writes create contacts only; each intent is its own aggregate. Day-sized ticks; hours within a day are not modelled.
  - The replay keeps the origin offline and answers each send at once, so it checks no in-flight reply across a session change (LocalCache does).
  - The replay hands each notice to `onNotice` at the model's `Hear`, never during that tab's own activation, so it does not exercise the activation permit around the notice handler. The model checks it with `notice-without-permit`. `packages/ui-port/test/local/retention.test.ts` unit-tests that a notice and an online write wait for an activation in flight. No test covers `activate` holding the permit (`layer.ts` `makeSession`), `write` waiting for it (`writes.ts`), or the window after `settled` (`context.ts`) releases it.
  - `write` and `guard` release the permit before they run, so an activation can start inside one. The model does not explore that; the sign-in screen shows only while the tab is signed out or paused, when such a write is refused or queued with a stamp.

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

- The cache model, reader model and replay remain in sync at `a6769f6ff`. Both cursor guards still return false for None and compare the same values for Some, including a null read cursor. The bounded models, mutants and replay passed. Bypassing the read guard made the `list_unguarded` test accept a raced record as fresh. Restoring it passed.

- At `8b315aba2`, all ten checks (`local-outbox.{model,replay}`, `local-cache.{model,replay}`, `local-cache-reader.model`, `local-session.{model,replay}`, `local-retention.model`, `local-resume.model`, `local-signins.model`) remain in sync after merging `origin/main` (ADR-0018) with the structured error-logging changes in `engine/{intents,session,sync,writes}.ts`; all seven bounded models with their mutants and all three replay suites (`localOutbox.replay.test.ts` 12/12, `localCache.replay.test.ts` 68/68, `localSession.replay.test.ts` 33/33) passed.

- At `b12dfea60`, all nine checks (`local-outbox.{model,replay}`, `local-cache.{model,replay}`, `local-session.{model,replay}`, `local-retention.model`, `local-resume.model`, `local-signins.model`) remain in sync: `engine/{intents,lookups,session,sync,writes}.ts` only add structured logging on previously dropped error arguments for `no-dropped-error-argument` without changing outbox transitions, cache checkpoints, revocation, retention, or session epochs; all bounded models, mutants, and replays rerun green.

- At `d78b33588`, all nine checks remain in sync after merging `#850` (`UNREVISIONED_KINDS` in `outbox.ts` and `schema.ts`, with `UNREVISIONED_KINDS` made non-exported for Knip). All three replay suites (`localOutbox.replay.test.ts` 12/12, `localCache.replay.test.ts` 64/64, `localSession.replay.test.ts` 33/33) passed against the merged `LocalEngine`, and all six `.tla`/`.cfg` specs are unchanged from `2495ae223`.

- At `2495ae223`, all nine PR checks (the outbox, cache, session, retention, resume and sign-ins models plus all three replays) remain in sync at their base bounds after generalizing the revisionless exemption to `UNREVISIONED_KINDS` (`notifications.markRead`, `notifications.updatePreferences`, `workspaceNotifications.updatePreferences`, `workspaceWebhooks.updateWebhook`, `bankMovements.updateFeed`) in `schema.ts`, `outbox.ts` (`sendable`, `confirm`) and `engine/writes.ts` (`revisionMissing`). The TLC models do not exercise those unrevisioned PATCH kinds; the "unrevisioned config PATCH writes" tests in `packages/ui-port/test/local/engine.test.ts` and the unrevisioned FIFO test in `packages/ui-port/test/local/pure.test.ts` cover them. Able-to-fail checks verified and restored: removing the `isUnrevisionedKind` exemption in `writes.ts` `revisionMissing` failed both `engine.test.ts` unrevisioned PATCH tests with `Unexpected`; restricting `outbox.ts` `sendable` back to `notifications.markRead` failed the `pure.test.ts` unrevisioned FIFO test (`OutboxReducer.next` returned `None`). Restoring both passed all tests and all nine formal checks.

- At `941603e71`, the cache replay also checks that a same-head invalidation on either side of the repair commit requests another batch. Treating the stale marker as a network interruption failed both cases. The bounded models and the other replays remain in sync. TLC does not model retry scheduling.

- At `59d787b33`, the cache replay adds a second write on either side of delta repair. Freezing the marker generation let a late repair mark an old list fresh and failed the before-commit case. Restoring the increment passed both orders. The bounded cache model still treats invalidation as one atomic commit. The outbox and session models and replays, including retention, resume and sign-ins, remain in sync. The PR bounds and invariants are unchanged.

- At `1492066e3`, the outbox, cache, session, retention, resume and sign-in models and all three replays remain in sync after merging offline backfill. Revocation clears both query indexes and edit bases. The PR bounds, mutants and replays passed. Reusing the previous key in a disposable copy made `W_Reviewed` diverge at Resolve. The restored replay passed.

- At `fcb8a8541`, the shared review-kind predicate leaves all nine checks in sync. The outbox still requires review for stale server contact and draft edits. A synchronous settings refusal now releases its row so the next edit can drain after reload. The signed-in settings test covers this client behavior. The bounded models, mutants and replays passed. Reusing the previous request key in a disposable copy made `W_Reviewed` diverge at Resolve. The restored replay passed.

- At `d862a495f`, the outbox model and replay were updated for explicit contact and draft review. The cache, session, retention, resume and sign-in models and the cache and session replays remain in sync. The bounded checks, mutants and replays passed. The model now checks invented follower revisions at admission because a later review can replace one before dispatch. In a disposable copy, retaining the old payload in `replaceReviewed` made `W_Reviewed` fail with “review lost payload”. Removing the previous-key check also failed the superseded-decision transaction test. The tests cover the field choices and scope checks outside the model.

- At `e02ad1659` all nine PR checks remain in sync with queued expense
  and price list edits. The cache replay retains both the online switch
  for drain steps and the backfill interleavings. Coverage reads share
  the scope database with record confirmations but leave the outbox and
  confirmations untouched. The models and PR bounds are unchanged.

- At `3520dd370` the outbox, cache and session models and replays, retention,
  resume and sign-ins remain in sync after merging `15ed5d702`. Both parents'
  covered files remain tracked. The template overlay rechecks availability
  after reading pending edits. A delayed outbox read test covers this timing
  outside the models. The queue, checkpoint and session rules are unchanged.

- At `b1aced835` the cache and session models and replays, retention, resume,
  sign-ins and outbox checks remain in sync. Snapshot removals can finish
  across same-user activations without admitting stale positive replies.
  This uses the existing cache wipe and leaves modeled session and outbox
  transitions intact. Peer activation tests cover the snapshot timing.

- At `80f341d0c` the cache and session models and replays remain in sync.
  The lookup read rechecks the marker and cleanup serializes marker updates
  with the existing admission lock. Neither changes checkpoint, session or
  outbox transitions. The delayed lookup regression covers the read race.

- At `3e442176c` the cache and session models and replays, retention, resume,
  sign-ins and outbox checks remain in sync. Failed snapshot redaction retries
  the existing cache-only wipe without changing outbox or session transitions.
  The separate workspace marker, peer warning and offline read block are outside
  TLC and covered by the two-tab deletion regression in `views.test.ts`.

- Sync commit `fb5823a97` integrates the atomic coverage read from
  `d4eb02d95` with saved views. Updated the cache replay to retain the
  view invalidation cases alongside the resumed detail cases. The cache,
  session, retention, resume and sign-ins models, outbox replay and session
  replay remain in sync. The read observes one committed cache state without
  changing durable rows, session boundaries or outbox transitions. The
  rehydration checkpoint retains the server view version. UI readiness and
  storage exhaustion are outside TLC. Tests deliver a delayed eviction or
  repair both before and after restoring only the same cursor.

- In sync at `ba16a7ae2` for the cache and session models and replays,
  retention, resume and sign-ins. Eviction notices carry only a failure
  category and cannot authorize reads. Rechecking the checkpoint during
  status publication does not change durable cache or session transitions.
  The models do not check the displayed warning. Lookup tests interleave
  maintenance before and after the wipe and deliver the notice to a peer.

- In sync at `0b404657f` for `local-cache.model` and `local-cache.replay`.
  Lookup quota recovery uses the same generation and session guards for
  an empty snapshot. It advances no feed cursor and changes no outbox rows.
  The model does not simulate storage exhaustion. Adapter tests inject
  quota after completed backfill and the maintenance test rejects both
  lookup commits to exercise the last-resort wipe and subsequent recovery.

- Sync commit `9d81450cb` integrates #723. The cache replay is updated to
  exercise both lookup revocation and resumed detail batches. The cache,
  session, retention, resume and sign-ins models and the session replay
  remain in sync. Lookup snapshot generations apply only to lookup records.
  Backfill progress compares the previous collection marker in the same
  transaction as the page or detail batch. Neither guard changes session
  epochs or the outbox protocol.

- Sync commit `df49c2433`. Cache and session models and replays, retention,
  resume and sign-ins remain in sync after integrating the operation policy
  from #709. The site request guard in the shared layer is independent of
  the per-engine query indexes and coverage state.

- Sync commit `ba7d620e6`. Cache and session models and replays remain in sync
  at PR bounds. Resume rebuilds denied coverage from the existing revocation
  epoch comparison. The peer activation regression caught the disappearing
  warning and checks its release after a newer activation. This observation
  is outside the models and changes no durable transition.

- Sync commit `e7ffa4945`. The cache and session models and replays, retention,
  resume and sign-in checks remain in sync at their PR bounds. A delayed feed
  response after peer revocation used to replace denied with incomplete. The
  two-tab push regression failed before the fix and now checks both the late
  response and the following tick. Serializing shell updates changes no durable
  transition. TLC does not model the displayed status.

- Sync commit `4c2baf97c`. In sync with `local-cache.model`, `local-cache.replay`,
  `local-session.model` and `local-session.replay` at the PR bounds. Reads prefer
  a fresh complete projection to a stale exact page. An accepted peer denial now
  also changes the follower's displayed coverage. The epoch and user guards,
  checkpoint comparisons and durable session transitions are unchanged. The push
  test checks the displayed status before and after the current denial, outside TLC.

- Sync commit `8c0811f55` (issue #710, compared with `1a2e5d672`). Updated
  `local-cache.replay` to enumerate an edit, deletion and session expiry before,
  during and after a resumed expense detail read. Removing the guard that drops
  a batch when its feed checkpoint moved made the deletion during a read fail.
  All nine cases passed again after restoration.
- In sync at the existing PR bounds: `local-cache.model`, `local-session.model`,
  `local-retention.model`, `local-resume.model`, `local-signins.model` and
  `local-session.replay`. The reserved progress row shares collection invalidation
  and session cleanup. Status and query indexes add no durable session state.
  The models do not establish progress under repeated invalidation, storage capacity,
  query equivalence or adapter performance. Adapter and query tests cover examples.

- At `8a1ccd1cc`, the outbox, cache, session, retention, resume and sign-in models and the three replays remain in sync after merging template and notification writes. Template followers use the template aggregate. Only single notification acknowledgements can drain as revisionless non-create writes. Removing that exception in a disposable copy failed the lost-response acknowledgement test and restoring it passed. Models, mutants and replays passed at the [base bounds](#bounds).

- At `8b071cd22`, all local models and replays remain in sync. The reachability probe precedes the final session and workspace checks. Cancellation only touches a still-listed scope. Previously, ending the session during the probe allowed an expense request after sign-out or session loss. Both regressions failed before the fix. After it, the discarded scope stayed absent and the retained expense synced on reactivation. The client tests cover this pause inside dispatch. The bounded models, mutants and replays passed.

- At `a4f8d15c4`, the outbox, cache, session, retention, resume and sign-in models and all three replays remain in sync. A disconnection while the pick waits now cancels the unsent attempt just like a superseded session. The model sees no send. Without the dispatch check, the activation regressions for both record types observed Backoff with a first-send timestamp. With the check, unsent creates keep their keys and a lost reply keeps its cutoff. Normal bounds, mutants and replays passed.

- At `798ef6174`, the outbox, cache and session replays now supply connectivity at the model's send steps, including session activation and notice handling. Writes intended to queue still run offline. The outbox, cache, session, retention, resume and sign-in models remain in sync. A known-offline drain skips the pick, leaving the queue unchanged. Without this guard the offline activation test observed Backoff and a consumed attempt before reconnect. With the guard, both creates survived a day offline with their original keys. Normal bounds, mutants and replays passed after integration with cached workspace views.

- At `e613a2257`, all local outbox, cache, session, retention, resume and sign-in models and replays remain in sync after integration with workspace lookups. A resolved edit retains the create id even when its confirmation expires between lookup and admission. The model sees the same server target and revision. Removing the link failed the restart regression. Removing the server target failed `W_ChainedCreate` at step 7. Both passed after restoration, as did the normal bounds, mutants and replays.

- At `1ff102d49`, the outbox, cache, session, retention, resume and sign-in models and their replays remain in sync. Admission maps an editor’s exact predecessor to the server target before the modeled enqueue. A queued predecessor still chains. A confirmed predecessor supplies its acknowledged revision. No modeled cache or session transition changes.
- The model does not track open editors or the bounded acknowledgement history. Record and adapter tests cover peer reads, recovery after eviction, backoff, conflict handling and storage compatibility. At `7f160b616`, corrupting the follower’s create id failed both tests with 199 intervening acknowledgements. At `1ff102d49`, dropping the server target during drain failed `W_ChainedCreate` at step 7. Restored tests, normal bounds, mutants and replays passed.

- At `18bf2f3a5`, updated the outbox replay to compare the aggregate on every row. Routing a confirmed Contact create’s follower to the document aggregate used to pass. It now fails `W_ChainedCreate` at step 6 and the restored implementation passes. The outbox model remains in sync. Contacts still represent each revisioned collection. The record tests cover the concrete price list and expense keys and rejection of cross-collection pending references.
- The cache, session, retention, resume and sign-ins models and the cache and session replays are in sync at the same revision. Filtering the pending overlay by collection leaves cache commits unchanged. Capture uses the guarded direct send and never adds an outbox row. Blob storage and upload retries remain outside the models. The normal bounds, mutants and replays passed on rerun, including the isolated expiry witness.
- In sync at `11b80e1c9` for all nine PR checks. After a template 412, the existing FetchCurrent effect refreshes the lookup under the original dispatch, session, lock and cursor guards. This changes neither the stale transition nor cache admission. All PR models, mutants and replays passed with unchanged bounds. The template-specific refresh is outside the TLC models. Removing that branch in a disposable copy failed `bun test packages/ui-port/test/local/lookups.test.ts -t "rejected template"` by returning revision 1 instead of 2. Restoring it passed.

- In sync at `78aad4199` for all nine PR checks. Template creates use the modeled request-key path. Template edits and schedule removal share the revisioned aggregate path. The schedule read precedes the guarded write within one send. Its second session check can cancel that send as a network failure. Template overlays never persist, and confirmed replies use the existing lookup cursor and snapshot guards.
- The contact witnesses do not exercise schedule semantics or revisionless, idempotent inbox acknowledgements. Run `bun test packages/ui-port/test/local/lookups.test.ts apps/web/test/local/remote/send.test.ts` for these cases, including a schedule attached before replay, session replacement, revocation, restart, and single-id retries. A scratch change replacing the key in `begin` failed `W_ChainedCreate` at step 4. Restoring it passed. Bounds, mutants and invariants are unchanged.

- At `31215281c`, the updated cache replay covers both lookup revocation and saved replies racing with invalidation. Removing the cursor and version guard in a disposable copy let stale replies survive advances, partial pages and denials. The merged reconnect path uses the existing checkpoint and session guards. All models and the outbox and session replays remain in sync. The PR bounds, seeded mutants and replays passed.

- Updated `local-cache.replay` at `31f06a998`. It exhausts the two orders of one saved reply and one feed advance, partial page, wipe or denial. Removing the cursor and version guard let late replies survive an advance, partial page or denial. The cache model remains in sync because these replies use the existing checkpoint transition. Codec selection, receipt times and capacity are covered by client tests. The session, retention, resume, sign-ins and queue checks remain in sync. Reconnect wakes subscribers without changing the state machine.
- At `4cb75225b`, compared with `7a6aa3a28` (outbox) and `ba408c69a` (cache and session), the cache replay was updated for lookup reads. The outbox and session replays and all models remain in sync at the PR bounds above. The pipe refactor at `c5ca4d881` and policy check at `e8892cb22` preserve the modeled steps. Lookup refreshes use the existing checkpoint and session guards, never advance a feed cursor and never admit or settle an intent.
- The additional real-engine regression revokes access between dispatch and a successful lookup reply. Temporarily skipping the Workspace access check in `requireCurrent` returned a list to the caller. The test failed, then passed after restoration. TLC does not model lookup tags, per-field authorization, competing lookup generations or browser storage. The HTTP and local-store tests exercise those response and generation rules. The existing wide session counterexample remains open.

- In sync at `ba408c69a` for the outbox, cache, session, retention, resume and sign-ins models and all three replays. The only change in the covered engine layer restricts site requests before dispatch. It changes no modeled transition or bound. The bounded suites passed with their seeded mutants. The operation policy and file route matching are covered by adapter and engine tests outside TLC.

- Updated at `67840f367`. A pick cancelled before dispatch restores the previous attempt count and first-send time. The push suite checks an unsent create after 23 hours. `HeldAgain` replays two drains after cookie expiry. A held drain receives no 401 and leaves the peer marker intact.

- Updated at `4c71a3296`. The checkpoint-delay regression covers activation while a queued send is being prepared. The session model and replay distinguish a known peer account change (`StaleHeld`) from an unseen one (`StaleRefused`). The first preserves the original queued edit without sending. The second still checks the server’s 403 response. No invariant or mutant was removed.

- In sync at `f913387f4`. LocalSession covers stale session notices and delayed push replies. The push test suite additionally holds network-only GET and list errors across activation and checks that late denials from reads, explicit sync and fallback polling cannot wipe or stamp a replacement session or block its new edits. Companion tests delay or omit a peer activation notice after sign-in and require the current request’s denial to take effect. The repeated-denial test checks that a peer’s repopulated cache is wiped and its earlier activation cannot restore offline writes when delivered later. Queued-send regressions check that a superseded denial recovers the in-flight row with its original key before settlement, whether the activation notice has arrived or is still pending. The tests also hold activation and outbox settlement open to check local and cross-tab exclusion.

- In sync at `1129faa19`. The push tests cover network-only list and detail denials and a marker read failure after a successful commit. The latter blocks access until storage recovers but does not authorize erasure. The bounded models still assume reliable storage.

- In sync at `1c68509e4`. The models assume readable storage. The push regression covers a persisted cleanup marker that becomes unreadable during activation. Until a read succeeds, the engine neither serves the cache nor drains the outbox. Only a confirmed marker permits cleanup.

- In sync at `2a86d9458`. The models still assume storage operations complete. The engine now keeps denied workspaces unavailable while a failed wipe retries. Run `bun test packages/ui-port/test/local/push.test.ts` for the transient storage and dropped marker cases, including recovery after activation and leadership by the newer tab. If neither storage system accepts writes, only the running engine can remember cleanup across activation. Broadcast health and denial use the activation notice epoch. The sender retains its earlier session boundary for ordering other session notices.

- Updated at `9d2811628`. The push slice checks acquisition, handoff and reconnect between pulls, denial, and the checkpoint boundary. The session slice covers late replies. See the push bounds and replay assumptions above. The outbox ordering and retention contracts remain unchanged.

### Access checks during writes at `15f692b78`

The cache replay is **updated**. With a warm workspace, a recovery GET returning 401 or Workspace 404 and a direct send returning Workspace 404 must leave no checkpoint, record or offline result. These real-engine checks failed before the fix. They exercise error paths outside the TLC transitions.

The outbox replay is **updated**. Its initial confirmed contact now has a checkpoint. Without that checkpoint, `ForeignStale` diverged when the guarded recovery GET discarded the record at step 9. The cache replay separately checks that replies without a checkpoint cannot populate storage. The cache and outbox models are **in sync**. The access checks reuse the session and workspace wipes without changing queue order or request keys.

The session model, its retention, resume and sign-in configurations and the session replay are **updated**. In `HeardResumes`, the server applied the write at step 8 but the engine correctly left the cache empty after the earlier wipe. The old model predicted a nonempty cache. The model now treats `Read` as bootstrap followed by a record read. A drain alone cannot change an empty cache to a warm one. The replay runs the real workspace sync for the matching cookie. All session invariants remain unchanged.

### Outbox replies after workspace denial at `90af2b10d`

The cache model and replay are **updated**. With two tabs, one external edit, one queued edit, one compaction and one session end, `CacheCovered` now also requires an absent record while the checkpoint is absent. `DrainUnanchored` witnesses a dropped reply. The checkpoint guard alone protected the cache when the paused guard was disabled, so the `drain-unguarded` mutant now bypasses both guards. It violates `CachesStayEmpty`. The real engine replay separately denies workspace access during a successful create and a conflict recovery GET before bootstrap. Both tests failed with the old guard and passed after restoring the fix. The outbox and session checks are **in sync** with unchanged covered inputs.

### Pre-bootstrap revocation at `c254072b8`

The cache model is **in sync**. Scheduling subscriber notifications before refetch leaves the modeled storage steps unchanged. The cache replay is **updated** to exercise foreground GET and list replies after workspace denial without a checkpoint. It checks deletion of prior unanchored data and that neither late response restores a row. Foreground reads are covered by these engine tests outside the TLC state variables.

### Short-page session expiry at `5aec51008`

The cache model and replay are **in sync**. A 401 on a speculative shorter list uses the existing expired-list transition. The engine regression test with 26 contacts failed before routing that response to session loss and passed after the fix. The replay covers expiry around foreground reads and on reconnect.

### Local-first reads at `3f0d2c6e7`

Compared with `c234b7812`, the cache model and replay are **updated**. The old model passed while tracking list membership alone. It now distinguishes invalidated rows from fresh revisions, drops anchored replies after a wipe and applies session loss to expired read requests. The base and all mutants passed at the existing bounds. The `fresh-list` mutant violated `CacheCovered`. Removing the real feed plan's list invalidation failed the foreground GET followed by an edit. Restoring it passed all foreground cases. The cache replay also passed both new TLC witnesses.

The outbox model and replay, session model and replay, retention, resume and sign-ins checks are **in sync** at this revision. The direct-send sync and reconnect trigger schedule existing feed steps. They do not alter outbox admission, wire identity, retention or session epochs. The standard checks passed. The wide session counterexample recorded below remains outside these bounds.


### LocalOutbox

- Sync commit: `d8f312f54` (in sync: `local-outbox.replay` covered files `memory.ts` and `localOutbox.replay.test.ts` only renamed `*Shape` types to `*Service` and refactored nested ternaries; model, mutants and 12 replays rerun green).
- Sync commit: `c234b7812` (before: `c165bf164`, `3c813a152`, `ffa92321f`). The session epochs and the paused write's stamp (`writes.ts` `stampOpen`) leave a signed-in user's outbox steps unchanged. Model, mutants and replay passed unchanged. The session-boundary changes to `drain.ts`, `writes.ts` and `intents.ts` (`mayDrain`, `Unauthorized` without a user, waiting for an activation in flight) leave a signed-in user's outbox steps unchanged; model, mutants and replay rerun green. The LocalCache fixes to `drain.ts` and `writes.ts` (CacheWrite tagging, the admission lock) leave the outbox steps unchanged; model, mutants and replay rerun green.
- The VIEW-free witness search found a replay divergence: tab b held the lock across two ticks between `Acquire` and `Pick`, and the real `pick` used the clock read before its gated transaction. A drain cannot idle holding the lock, so `Tick` and `ClockBack` now require no holder; the suspension case is a stated assumption above.
- The bug found and fixed: `OutboxReducer.resolve` requeued an edit of a discarded create. That edit could never get a server id. Found by `OrphanEditsNeedUser`. Fixed in `ffa92321f` with a pure test in `packages/ui-port/test/local/pure.test.ts`.
- Able-to-fail, recorded 2026-12-08. Each break was undone with `git checkout HEAD -- <file>` and the replay rerun green:
  - `outbox.ts` `begin` derives a new `requestKey` per attempt → 7 of 11 replays fail, `CrashResend` among them.
  - `outbox.ts` `replayExpired` always false → `Unconfirmed` and `UnconfirmedResent` fail.
  - `intents.ts` `collides` counts only Queued and InFlight intents → `GuardStale` fails. This break passed the first 10 witnesses, which is why `GuardStale` was added.
- Rerun 2026-12-08 on the stricter harness at `2d5302de9`: the fresh-key break fails 8 of 11 replays and the Queued/InFlight-only guard fails `GuardStale`. `bun formal/run-formal.ts --wide --only local-outbox.model --only local-cache.model` passed in 976 s (LocalOutbox_wide 3,794,641 distinct states in 470 s, LocalCache_wide 5,477,537 in 416 s).
- The orphaned-edit path needs 2 user steps, so no base-model witness reaches it. The `resolve-requeues-orphans` mutant and the pure test cover it.

### LocalCache

- Sync commit: `d8f312f54` (updated: `formal/manifest.json` `guardedSymbols` renamed `LocalRemoteShape` / `LocalCoordinationShape` to `LocalRemoteService` / `LocalCoordinationService`; covered files only renamed `*Shape` types and refactored nested ternaries; model, mutants and 64 replays rerun green).
- Sync commit: `c234b7812` (before: `c165bf164`, `d36040150`). The session notice now carries an epoch and the tab's `sessionAt` judges it; `Session.pause` and a paused write stamp the database. LocalCache models neither: its `lostAt` is the server's cookie loss, not a database stamp. LocalSession covers both. Model, mutants and replay passed unchanged. At `c165bf164` the session notice gained a kind: `signedOut` also forgets the hearing tab's user (`onSignedOut`), and the new `HearSignedOut` witness replays it. Model, mutants and replay rerun green.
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
- ADR-0018 extensions (2026-12-21):
  - Added atomic `ScopeStorage.settle`, outbox-before-cache two-step collection reader, `raced` tracking, `OverlayMonotone` (bounded by settles that committed a `CacheWrite` and reset on wipe or delete), and `LocalStore.online` write-through (`OnlineWriteStart` / `OnlineWriteLand`).
  - Added three mutants: `settle-outbox-before-cache` (`OverlayMonotone`), `read-cache-before-outbox` (`OverlayMonotone`), and `writethrough-no-readat` (`CacheCovered`).
  - Added three write-through witnesses (`WriteThroughFresh`, `WriteThroughStale`, `WriteThroughDropped`) replayed on real `LocalStore.online` (`contacts.fromIco`) in `localCache.replay.test.ts` (67 pass).
  - Base `LocalCache.cfg` passes (1,472,004 distinct states, ~147 s on 1 worker); `LocalCache_wide.cfg` passes (9,246,192 distinct states, ~23 min on 1 worker, `wideTimeoutSeconds: 2400`).
  - Known residual: a rehydrate list read begun before a drained write and landing after settle can store a fresh list row with the prior revision until the next feed page (because the feed checkpoint did not move); `OverlayMonotone` scopes to collection record reads.
- Known residuals:
  - Lists are not cached before the first checkpoint.
  - The admission lock is held across `deleteDatabase`, which can take unbounded time.
  - A drop that fails right after a concurrent `sessionLost` restores the earlier `paused` value; the session notice pauses the tab again.

### LocalSession

- Sync commit: `d8f312f54` (updated for `local-session.model` and `local-session.replay` where `formal/manifest.json` `guardedSymbols` renamed `LocalRemoteShape` / `LocalCoordinationShape` to `LocalRemoteService` / `LocalCoordinationService`; in sync for `local-retention.model`, `local-resume.model`, and `local-signins.model`; covered files only renamed `*Shape` types and refactored nested ternaries; all models, mutants and 33 replays rerun green).
- Sync commit: `c234b7812`. Earlier ones: the session engine `6965d3e40`, the retention fixes `14abfd4f6`, writes that wait for an activation in flight `c165bf164`, and the fixes since `b3ee6c8ab`, `0c4fdfb21` and `ec2aad795`. `Write`, `OnlineWrite` and `Hear` are not enabled on a tab between its `SignIn` and `Activated`. For `Hear` that matches `c234b7812`, where `onSessionNotice` holds the activation permit. For `write` and `guard`, which only wait for an activation in flight, it is stronger than the code (see Assumptions).
- Bug found and fixed: a tab that had not yet heard the sign-out queued an intent, recreating the signed-out user's database; `onSignedOut` then forgot the user without stamping it, leaving a database no tab held and no sweep would ever drop. Found by `NoOrphanDatabase`. Fixed in `14abfd4f6`: `onSignedOut` stamps the user's databases, and `onActivated` for another user stamps instead of dropping. `signedout-no-stamp` and `activated-no-stamp` restore the gap.
- Product counterexamples from council round 1, confirmed by TLC and fixed in `b3ee6c8ab` and `0c4fdfb21`; sync round 2 then reworked the fix for the third. Each fix now has a mutant:
  - Fixed by running `onSessionNotice` under the permit (`notice-without-permit`): a notice heard mid-activation undid its own stamp (`NoOrphanDatabase`, `NoUnheldDatabase`). `onNotice` ran on its own fiber without the activation permit. A stale `signedOut` or another user's `activated` that landed between `adopt` and the cleanup forgot the user and stamped the database, then `resume` cleared the stamp and `activate` unpaused. The tab was left unpaused without a user, beside an unstamped database no sweep drops. `StampUndone` replayed the whole path on the real engine.
  - Fixed by `stampOpen` on a paused write and the stamp in `Session.pause` (`paused-queue-no-stamp`, `pause-no-stamp`): a write queued after the session ended created an unstamped database (`NoOrphanDatabase`). A paused tab admits queued writes (`writes.ts` `write`), and `openStorage` creates the database. In one variant the tab was paused after its own `sessionLost`. In the other it queued before hearing another tab's `session` notice, and `Session.pause` stamped nothing. Council's weaker form (a paused holder counts while the cookie is that user's) failed on the same traces when probed in round 1; the spec does not keep it. `QueuedOrphan` replayed the first variant on the real engine.
  - Fixed by session notice times, now epochs (`ignore-notice-epoch`, checked by `SessionHeld`): a stale `session` notice paused a newer session (`NoOrphanDatabase`). A tab that signed in after another tab's `sessionLost` heard the older notice and paused, under its own user's cookie, with an unstamped database.
  - Fixed by ignoring the stale notice and by `wipeUserCaches` on a same-user `activatedEphemeral` (`ephemeral-notice-no-wipe`): a shared-device tab left a cache on the origin (`EphemeralLeavesNoCache`). A stale stored-mode `activated` flipped a tab out of shared-device mode, and its drain cached. `onActivated` for `activatedEphemeral` also never wiped the cache that tab wrote before hearing it. `EphemeralCacheLeft` replayed it on the real engine.
- Council round 1 also tightened the model: the two-step `activate`; `NoOrphanDatabase` no longer counts a paused holder; `ResumeReadies`, `EphemeralWipesOwnCache` and `EphemeralLeavesNoCache` with their mutants (and `ephemeral-signout-no-stamp`); the `local-resume.model` config, in which `activate`'s sweep acts; `SweepSite` now covers a direct write's 401 and a resumed drain's 401; and `Resume`, `ForgotRefused` and `ClampBack` now reach their targets (`ClampBack` clamps a `createdAt`, `ForgotRefused` and the new `WriteRefused` use a tab that forgot its user on a notice).
- Mutant coverage: `activated-keeps-user` passed against `NoCrossUserWrite`, because a paused tab sends nothing; `UserMatchesCookie` was added so that keeping a stale user fails. `signedout-drops` passed against `NoSilentLoss` until the invariant also bounded the set of intent fates. `sweep-without-lock` needs writes past day 1 to land inside the sweep window.
- Able-to-fail, recorded 2026-12-08 at `09a48fa6d`. Each break was undone with `git checkout HEAD -- <file>`, `git diff HEAD` was empty, and the replay reran green (16 pass):
  - `revoke.ts` `stampScopes` overwrites an existing `lostAt` → `StampOnce` fails at step 6 (real `lostAt` day 1, model day 0).
  - `session.ts` `onSignedOut` skips `stampUser` → `SignedOutStamps` fails at step 6 (real `lostAt` none, model day 0). The first 14 witnesses passed this break: in none of them does a tab queue into a dropped database before the notice, and a first draft of the new witness reached its stamp through a shared-device sign-out instead. `Hear` now records `forgot-stamped` when the notice itself stamps an unstamped database, and `SignedOutStamps` and `ActivatedStamps` were added.
  - `session.ts` `onActivated` for another user skips `stampUser` → `ActivatedStamps` fails.
- Able-to-fail after council round 1, recorded 2026-12-08 on the two-step model with 19 witnesses. Each break touched only the product file, was undone with `git checkout HEAD -- <file>`, and left `git diff HEAD -- packages` empty:
  - `session.ts` `resume` keeps `lostAt` → `Resume` fails at step 7, `Activated a u resumed` (real `lostAt` day 0, model none). Before round 1, `Resume` reached its predicate without running `resume` and would have passed this break.
  - `session.ts` `wipeOwnCache` does nothing → `EphemeralWipesCache` fails.
- Wired in `444126bad`: `formal:tlc:local-{session,retention,resume}`, `formal:replay:local-session` and `formal:wide:local-{session,retention,resume}` in `package.json`, with their `//#formal:*` tasks in `turbo.json`.
- Review round 1 (role-review on `9733463d9`):
  - The mutant table named `NoOrphanDatabase` for the three stamp mutants, whose configs target `NoUnheldDatabase`. The table is now corrected.
  - `NoOrphanDatabase` and `EphemeralLeavesNoCache` have no mutant until the product fix lands (see Mutants).
  - Three product breaks passed the 19 witnesses. Each now has a witness, and two have a mutant:
    - `LostSweeps`, with mutant `lost-no-sweep`;
    - `PausedDirectRefused`, with mutant `paused-direct-sends`, for which `NoCrossUserWrite` now also covers a paused tab;
    - `AdoptsFlag`.
  - `QueuedOrphan`, `EphemeralCacheLeft` and `StampUndone` replayed the then-open counterexamples. They were retired once the fixes made them unreachable.
  - The configs and the property no longer claim what fails today, and the sign-out assumption is stated.
- Review round 1 also found that `act` outside the VIEW can hide a step invariant. `lost-no-sweep` passed at first, with 127,325 distinct states: a `SessionLost` that skips its sweep left a state that another step had already reached. `StepChecks` in the VIEW fixed it, and every base, `gaps_closed` and wide count stayed the same.
- Able-to-fail after review round 1, recorded 2026-12-08 with 25 witnesses. Each break was undone with `git checkout HEAD -- <file>` and left `git diff HEAD -- packages` empty:
  - `revoke.ts` `sessionLost` skips `sweepExpired` → `LostSweeps` fails at step 13, `SessionLost b`.
  - `writes.ts` `write` drops the paused check before `sendDirect` → `PausedDirectRefused` fails.
  - `session.ts` `onActivated` for the same user keeps its shared-device flag → `AdoptsFlag` fails at step 4, `Hear b resumed activated`.
- Sync round 2 (session epochs), recorded 2026-12-08. Against `b3ee6c8ab`, where each notice carried the poster's clock reading, TLC found three product counterexamples. They were reported to the session owner and fixed in `ec2aad795`:
  - `NoStoreAfterSignOut`: `sessionLost` marked a session boundary, so a `signedOut` posted before the tab's own loss counted as stale. The tab kept the signed-out user and queued into that user's database. Fix: a loss marks no boundary (`lost-marks-boundary`, witness `SignedOutAfterLoss`).
  - `LiveSessionUnstamped`: a stamp the tab set while paused (`Session.pause`, or a paused write) outlived the same user's `activated`, which only unpaused. A live outbox then carried a loss stamp, and stamp-once would keep it through the next real loss. Fix: a same-user stored `activated` runs `resumeUser` (`activated-no-resume`, witness `HeardResumes`). A same-user `activatedEphemeral` runs `wipeUserCaches` (`ephemeral-notice-no-wipe`, witness `EphemeralNoticeWipes`).
  - `SessionHeld`: notice times came from the device clock. Once the clock was set back, a notice posted before a sign-in could rank above it and pause the session that sign-in started. Fix: the origin-wide counter `nextEpoch` replaced the clock reading, and the model's `SetBackOrders` constant went with it.
- Open product counterexample, 3 sign-ins only (the wide config, and the sign-ins bounds with `LiveSessionUnstamped` added): `LiveSessionUnstamped` fails at depth 13. It was reported to the session owner, who is deciding on a per-database resume time. The invariant stays strict in every config that declares it. The path:
  1. Tab `a` activates `u` (stored) and queues an intent.
  2. Tab `b` activates `u` on a shared device. `a` hears `activatedEphemeral` and turns shared-device.
  3. `a` signs out. A shared-device sign-out stamps `u`'s database (`session.ts:248`) and posts `signedOut`.
  4. `a` signs in as `u` again, stored. `resume` clears the stamp, and `activate` posts `activated`.
  5. `b` ignores the `activated` from step 1, which is older than its own sign-in.
  6. `b` applies the `signedOut` from step 3, which is newer. `onSignedOut` forgets `u` and stamps `u`'s database (`session.ts:281`).
  7. `b` applies `a`'s new `activated`, but `onActivated` returns at once because `b` holds no user (`session.ts:192`).

  `a` now holds `u` live and unpaused under `u`'s cookie, while `u`'s database carries a loss stamp.

  A second path uses a server session end instead of the sign-out (3 sign-ins, 1 loss, no sign-out, 1 write, day 0; depth 14). `a` and `b` activate `u` and `v`, stored, and `a` queues. The server ends the session: `a`'s `sessionLost` stamps `u`'s database, and `b` pauses on the `session` notice. `b` signs in as `u`, and `resume` clears the stamp. `a` then applies `b`'s older `activated` for `v`, which is fresh against `a`'s own boundary: `onActivated` forgets `u` and stamps `u`'s database (`session.ts:193-197`), and `b`'s new `activated` finds `a` without a user (`session.ts:192`). It was reported with the first path.
- Mutants added in sync round 2: `ignore-notice-epoch`, `lost-marks-boundary`, `activated-no-resume`, `pause-no-stamp`, `paused-queue-no-stamp`, `ephemeral-notice-no-wipe` and `notice-without-permit`.
  - `GapsClosed` is gone: with notices under the permit, `activated-no-stamp` and `signedout-no-stamp` fail `NoUnheldDatabase` without it.
  - `ephemeral-signout-no-stamp` passed every invariant at the sessions bounds and was moved to 3 sign-ins (see Mutants). Council round 2 added `local-signins.model` as the `Bug = "none"` control for it and `notice-without-permit`. Review round 1 moved it back under `local-session.model`, whose second sign-out kills it.
  - `session_pre_notice` restored the earlier `session` notice before `activated`. It passed every invariant at the sessions bounds (191,050 distinct states) and at 3 sign-ins with 1 write on day 0 (414,758), so it was dropped. For a stored activation, the `activated` that follows resumes or forgets what the extra notice paused. After a same-user shared-device activation the extra stamp stays. The tab is then shared-device, and its sign-out stamps those databases anyway.
- Witnesses in sync round 2:
  - `HearMidActivation` became `HeardAfterActivation`, since a notice now waits for the activation.
  - The fixed counterexamples' replays gave way to `StaleSession`, `StaleSignedOut`, `StaleActivated`, `SignedOutAfterLoss`, `PauseStamps`, `PausedQueueStamps`, `EphemeralNoticeWipes` and `HeardResumes`.
  - `EphemeralSignOut` now needs the sign-out's own stamp to be new (`ephemeral-stamped`); before, it could reach its predicate through a database that was already stamped. A probe found such a sign-out at depth 7, but never one while no other tab held a user (1,702,457 distinct states without VIEW at the sessions bounds).
- Able-to-fail after sync round 2, recorded 2026-12-08 at `c76e07385`. Each break touched one product file, was undone with `git checkout HEAD -- <file>`, and left `git diff HEAD` empty:
  - `session.ts` `onActivated` (stored) skips `resumeUser` → `HeardResumes` fails at step 8, `Hear a resumed-unstamped activated`.
  - `session.ts` `onActivated` (shared-device) skips `wipeUserCaches` → `EphemeralNoticeWipes` fails at step 6.
  - `revoke.ts` `sessionLost` calls `markBoundary` → `SignedOutAfterLoss` fails at step 7, `SessionLost b`.
  - `session.ts` `freshNotice` never refuses → `StaleSession`, `StaleSignedOut` and `StaleActivated` fail. At `bcd64186e`, `StaleActivated` passed this break: its shortest trace heard a stale `activated` for the tab's own user, which changes nothing. `Hear` now records whether a stale notice named the tab's user.
  - `session.ts` `pause` skips `stampUser` → `PauseStamps` fails at step 9.
  - `writes.ts` `write` skips `stampOpen` while paused → `PausedQueueStamps` fails at step 5.
  - `session.ts` `signOut` skips the shared-device `stampUser` → `EphemeralSignOut` fails at step 6.
  - Rerun after review round 1 changed the witness bounds, on the commit that changed them: all seven breaks fail at the same steps, and `StaleSession`, `StaleSignedOut` and `StaleActivated` at steps 8, 6 and 5. `git diff HEAD` was empty after each.
- The first version of that `Hear` record held the notice's user name, and the sessions base then found 148,576 distinct states instead of 148,160. Recording `own` or `other` restored the count. That is an observation, not a documented TLC rule: `act` already holds model values (the tab, and a user in `SignIn` and `Activated`), and with SYMMETRY and the VIEW, one more changed which states merged. Prefer derived flags in new `act` fields, and recheck the base counts after adding one.
- PR budget, review round 1 (2026-12-08, at `cabac417b`). PR CI runs `turbo run //#formal:all` on a 2-vCPU runner, in a job capped at 15 min. turbo starts up to 10 formal tasks at once, so each TLC run gets a fraction of a core while its own timeout runs.
  - The reviewer ran the full set on 2 pinned cores with the cache bypassed. At `cabac417b` it took 618 s and 8 runs timed out; the base `fc66d035b` passed in 351 s.
  - The PR bounds were cut. The sessions base dropped day 1 and gained a sign-out (47,858 distinct states instead of 148,160); the second sign-out kills `ephemeral-signout-no-stamp`, which moved back under `local-session.model`. The sign-ins control dropped the session end (23,908 instead of 285,574). The five LocalSession tasks fell from about 507 s to about 240 s of single-core work.
  - The local-store timeouts went up: the LocalOutbox and LocalCache bases to 600 s, the outbox replay to 600 s, retention to 480 s, and the session replay to 900 s, with 600 s per witness.
  - Measured again on 2 pinned cores of a 12-core machine, cache bypassed. With turbo's default concurrency the full set took 546 s, and every local-store check passed. `outbox.alerts`, another skill's check, timed out at its 360 s. The base, run beside another measurement, took 393 s, and its LocalCache base timed out at 240 s. So the default concurrency is fragile on 2 cores with or without these checks. With `--concurrency=2`, every check passed in 530 s. That flag belongs to `verify:formal` and `ci.yml`, which this skill does not own.
- Nightly cap, estimated 2026-12-08 from single-worker runs on a loaded 12-core machine; no nightly has run these checks on CI yet. `bun formal/run-formal.ts --wide` runs a check's wide config and its mutants. The LocalSession checks add about 2.2 min (session, while the wide config stops at the open counterexample), 4.6 min (retention), 4.4 min (resume) and 15 s (sign-ins, which has no wide config), and their replay about 2 min. The LocalOutbox and LocalCache wide checks and replays add about 17 min. That is about 30 min of single-core work, and about 52 min once the open counterexample is fixed and the sessions wide config runs its full 24 min. The checks already on `main` took 2–4 min of wall time on the 2-vCPU runner. On 2 vCPUs the job should take about 15 min, and about 26 min after the fix, plus the test suite, so it fits the 60-minute cap and the wide bounds stay as they are. turbo runs the wide checks at once, so each run gets a fraction of a core; the replay timeouts (600 s and 900 s) leave room for that. The sessions wide config is the critical path. If the job nears the cap, cut that config to 1 write (the open counterexample needs only one).
- ADR-0018 (2026-12-21, product commits `f0a6ff6fd`, `a045e02a1`): added atomic `ScopeStorage.settle`, outbox-before-cache collection reads, `OverlayMonotone` (bounded by settles that commit a `CacheWrite`, reset on wipe or delete of `x`), and `LocalStore.online` write-through (`OnlineWriteStart` / `OnlineWriteLand`) to `LocalCache.tla`, plus mutants `settle-outbox-before-cache`, `read-cache-before-outbox`, and `writethrough-no-readat`, `local-cache-reader.model` (`LocalCache_reader.cfg` single-tab two-intent check where `ReadBegin` / `ReadEnd` execute under outbox-first order, plus mutant `reader-cache-first`), and witnesses `WriteThroughFresh`, `WriteThroughStale`, `WriteThroughDropped`, and `OutboxFirstRead` in `localCache.replay.test.ts`. Verified sequentially with tla2tools 1.7.4 / JDK 17 (`JAVA_TOOL_OPTIONS=-Xmx2g`): `LocalCache.cfg` base passed (1,472,004 distinct states), `LocalCache_reader.cfg` passed (182,215 distinct states; `reader-cache-first` violated `OverlayMonotone` in 17,052 states), `LocalCache_wide.cfg` passed (9,246,192 distinct states; `wideTimeoutSeconds` raised to 2400), all 20 `local-cache.model` mutants failed with their expected violations, `local-cache.replay` passed 68/68, and all other `verify-local-outbox` models and replays passed. Residual gap outside `OverlayMonotone` model scope: a rehydrate list read started before a drained write and landing after settle can store a fresh list row holding the old revision in storage, which `Reads.listThrough` overlays from the newer record-cache revision on read.
