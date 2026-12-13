----------------------------- MODULE LocalCache -----------------------------
(***************************************************************************)
(* The local-first cache side of ADR-0014 ("Server read-sync contract",   *)
(* invariants 3 and 5, the retention rule): one Workspace database shared *)
(* by two tabs of one origin, its change-feed checkpoint, cursor_mismatch *)
(* resync, and the session-loss and sign-out cleanup.                      *)
(*                                                                         *)
(* Code (packages/ui-port/src/local):                                     *)
(*   cache.ts          planChanges/planCheckpoint/planList/planRecord and *)
(*                     guardPlan: checkpointAfter CAS, readAtCursor guard.*)
(*   engine/sync.ts    followFeed, rehydrate, rehydrateCollection, refetch*)
(*   engine/context.ts cacheStorage: a commit drops while the tab paused. *)
(*   engine/drain.ts   step/runEffect: the CacheWrite after a 2xx.        *)
(*   engine/revoke.ts  sessionLost: pause, wipe every cache, notify.      *)
(*   engine/layer.ts   onNotice "session": pause and wipe; "signedOut":   *)
(*                     pause, forget the user and wipe (onSignedOut).     *)
(*   engine/session.ts signOut: count unsynced, then drop the databases.  *)
(*   engine/writes.ts  enqueueIntent (admission).                         *)
(*                                                                         *)
(* Granularity. A step is what one engine fiber runs between two remote   *)
(* calls: the in-memory storage never suspends, so the replay can stop a  *)
(* fiber only at a remote call. A read request issued at server event `s` *)
(* is answered from the server state after some event e in s..clock,      *)
(* chosen when its reply lands (Land(t, e)): this is the same set of      *)
(* behaviours as a separate serve step anywhere between the request and   *)
(* the landing, without its intermediate states.                          *)
(* A drained write is picked, its checkpoint cursor read and the write    *)
(* sent in one step (DrainSend, or DrainLand for the next pick). The pick *)
(* and the cursor read are local and other steps commute with them,       *)
(* except a feed page landing in between: it only makes the real cursor   *)
(* older than the model's, so the real reply lands stale where the model  *)
(* may land it fresh, the direction CacheCovered tolerates.               *)
(* signOut's count and drop are two steps: another fiber or tab can       *)
(* enqueue between them (separate IndexedDB transactions). sessionLost    *)
(* and the notice handler are atomic: a commit between their pause and    *)
(* their wipe is wiped by it or dropped by the pause.                     *)
(* Each cache commit is atomic with its paused check (guardCache). On     *)
(* IndexedDB the commit can suspend after the check; a pause landing      *)
(* there is answered by a second wipe after the commit, which reaches a   *)
(* state the model has.                                                   *)
(* Not modelled: network reads through reads.ts (tagged with readAt like *)
(* refetch), the 412 FetchCurrent path, the Account database and other    *)
(* collections. Re-activation, other users' databases, the lost-session   *)
(* retention and shared-device sessions are in LocalSession.tla.          *)
(*                                                                        *)
(* One record id x, one list query, one user; x exists at revision 1     *)
(* before the feed starts. Other devices write x (MaxOther writes), the   *)
(* server may compact its feed once (cursor_mismatch for older cursors)  *)
(* and the session cookie may be lost once; no server event follows the  *)
(* loss (no reply could observe it). The session ends at most once: by    *)
(* the lost cookie or by a sign-out, not both. The tabs queue at most     *)
(* MaxIntents updates of x, named i1, i2 in queue order; one drainer runs *)
(* at a time (the database's Web Lock). A commit to a dropped database    *)
(* recreates it, as LocalMemory does. The tabs are symmetric (SYMMETRY).  *)
(***************************************************************************)
EXTENDS Naturals, Integers, Sequences, FiniteSets, TLC

CONSTANTS
  Tabs,       \* the tabs of the origin, e.g. {"a", "b"}
  MaxOther,   \* writes of x by other devices
  MaxIntents, \* updates of x queued by the tabs (at most 2)
  Bug         \* "none" in the base; a mutant config names the broken step

Intents == {"i1", "i2"}
Symmetry == Permutations(Tabs)

VARIABLES
  sse,       \* stream scheduler in the push slice
  clock,     \* server events so far (writes, compaction, cookie loss)
  feed,      \* the change feed: <<[op, rev, at]>>; cursor n = first n changes
  forgot,    \* [at, below]: from event `at` on, cursors below `below` get 422
  lostAt,    \* the event that lost the session cookie (0: still valid)
  others,    \* writes made by other devices so far
  cache,     \* [rec: revision of x cached (0 none), stale, list: a cached
             \*  list holds x, cp: checkpoint cursor (-1 none)]
  outbox,    \* the database's intents, in order
  blocked,   \* intents a 404 or 401 settled (kept, no longer picked)
  accepted,  \* ghost: intents the user was told are queued
  dropped,   \* ghost: intents a sign-out deleted
  discarded, \* ghost: intents the user chose to discard at sign-out
  user,      \* tab -> signed in (engine.user is some)
  paused,    \* tab -> engine.paused
  inbox,     \* tab -> the session notice not yet handled: "none", "session"
             \* (sessionLost) or "signedOut" (signOut)
  sy,        \* tab -> its feed sync fiber
  dr,        \* the drainer (one at a time: Web Lock)
  so,        \* the sign-out between its count and its drop
  act        \* history: <<step, tab, detail, server event answered>>

vars == <<clock, feed, forgot, lostAt, others, cache, outbox, blocked, accepted,
          dropped, discarded, user, paused, inbox, sy, dr, so, act>>

(* Configs fingerprint states without the history variable (VIEW View). *)
View == <<sse, clock, feed, forgot, lostAt, others, cache, outbox, blocked, accepted,
          dropped, discarded, user, paused, inbox, sy, dr, so>>

EmptyCache == [rec |-> 0, stale |-> FALSE, list |-> 0, cp |-> -1]
Idle == [pc |-> "idle", cur |-> -1, rd |-> -1, since |-> 0, why |-> "none"]
NoDrain == [pc |-> "idle", tab |-> "none", it |-> "none", rd |-> -1, val |-> -1]
NoSignOut == [pc |-> "idle", tab |-> "none"]

(* Reply codes. *)
Err == -2       \* the request failed (401 on a read): sessionLost
Mismatch == -3  \* 422 page.cursor_mismatch
NotMod == -4    \* no change after the cursor

Range(s) == {s[i] : i \in 1..Len(s)}
NextIntent == IF "i1" \in accepted THEN "i2" ELSE "i1"

(* The server after event e. *)
FeedLen(e) == Cardinality({i \in 1..Len(feed) : feed[i].at <= e})
SrvAt(e) == IF FeedLen(e) = 0 THEN 1
            ELSE IF feed[FeedLen(e)].op = "delete" THEN 0 ELSE feed[FeedLen(e)].rev
CookieAt(e) == lostAt = 0 \/ e < lostAt
ForgotAt(e) == IF forgot.at > 0 /\ e >= forgot.at THEN forgot.below ELSE 0
Srv == SrvAt(clock)
Cookie == CookieAt(clock)

Start(initialCache) ==
  /\ clock = 0
  /\ feed = <<>>
  /\ forgot = [at |-> 0, below |-> 0]
  /\ lostAt = 0
  /\ others = 0
  /\ cache = initialCache
  /\ outbox = <<>>
  /\ blocked = {}
  /\ accepted = {}
  /\ dropped = {}
  /\ discarded = {}
  /\ user = [t \in Tabs |-> TRUE]
  /\ paused = [t \in Tabs |-> FALSE]
  /\ inbox = [t \in Tabs |-> "none"]
  /\ sy = [t \in Tabs |-> Idle]
  /\ dr = NoDrain
  /\ so = NoSignOut
  /\ act = <<"Init", "none", "", 0>>

-----------------------------------------------------------------------------
(* Cache plans (cache.ts), applied as applyCachePlan does.                 *)

(* mergeRecord: a lower revision never replaces a cached one. *)
Merge(c, r, mark) ==
  IF c.rec = 0 \/ r >= c.rec THEN [c EXCEPT !.rec = r, !.stale = mark] ELSE c

PageUpserts(from, to) == \E i \in (from + 1)..to : feed[i].op = "upsert"
PageDeletes(from, to) == \E i \in (from + 1)..to : feed[i].op = "delete"

(* planChanges for the page (from, to]: stale marks, tombstones, and the   *)
(* checkpoint, stored only when the cursor is still `from` (checkpointAfter).*)
(* List holds x at a confirmed revision, 0 absent, -1 held but invalidated. *)
Invalidate(c) == IF c.list > 0 THEN [c EXCEPT !.list = -1] ELSE c

PageApply(c, from, to) ==
  LET c1 == IF PageUpserts(from, to) /\ c.rec > 0 THEN [c EXCEPT !.stale = TRUE] ELSE c
      c2 == IF PageDeletes(from, to)
              THEN [c1 EXCEPT !.rec = 0, !.stale = FALSE, !.list = 0] ELSE c1
      c3 == IF PageUpserts(from, to) /\ Bug # "fresh_list" THEN Invalidate(c2) ELSE c2
  IN IF Bug = "no_cas" \/ c.cp = from THEN [c3 EXCEPT !.cp = to] ELSE c3

(* A read tagged with the cursor seen before it (readAt) lands stale when  *)
(* the checkpoint moved meanwhile, or when it began with no checkpoint: a *)
(* later head commit would cover changes the read missed.                 *)
Moved(c, rd) == (rd = -1 /\ Bug # "unanchored_fresh") \/ c.cp # rd

(* refetch: planRemove on 404, else planRecord with readAt. *)
GetMoved(c, rd) == Bug # "refetch_no_readat" /\ Moved(c, rd)
GetApply(c, r, rd) ==
  IF r = 0 THEN [c EXCEPT !.rec = 0, !.stale = FALSE, !.list = 0]
  ELSE IF c.cp = -1 THEN c ELSE Merge(c, r, GetMoved(c, rd))

(* planCheckpoint: the head cursor commits only onto an empty checkpoint. *)
HeadApply(c, h) == IF Bug = "no_cas" \/ c.cp = -1 THEN [c EXCEPT !.cp = h] ELSE c

(* rehydrateCollection: planList tagged readAt(head). A raced list lands   *)
(* its records stale and stores no list row.                               *)
ListMoved(c, h) == Bug # "list_unguarded" /\ Moved(c, h)
ListApply(c, v, h) ==
  LET c1 == IF ListMoved(c, h) THEN c ELSE [c EXCEPT !.list = v]
  IN IF c.cp = -1 THEN c ELSE IF v > 0 THEN Merge(c1, v, ListMoved(c, h)) ELSE c1

(* cacheStorage: a commit that lands while the tab is paused is dropped. *)
Guarded(t, new) == IF paused[t] THEN cache ELSE new

(* runEffect CacheWrite after a 2xx: guarded like cacheStorage and tagged  *)
(* with the cursor read before the send.                                   *)
DrainMoved(c, rd) == Bug # "drain_no_readat" /\ Moved(c, rd)
DrainCache(t, r, rd) ==
  IF paused[t] /\ Bug # "drain_unguarded" THEN cache
  ELSE IF cache.cp = -1 /\ Bug \notin {"unanchored_fresh", "drain_no_readat", "drain_unguarded"} THEN cache
  ELSE Merge(Invalidate(cache), r, DrainMoved(cache, rd))

Pickable(q) == q # <<>> /\ Head(q) \notin blocked

(* sessionLost: pause, wipe every cache (outboxes stay), notify the others. *)
LostEffect(t) ==
  /\ paused' = [paused EXCEPT ![t] = TRUE]
  /\ cache' = IF Bug = "lost_keeps_cache" THEN cache ELSE EmptyCache
  /\ inbox' = IF user[t] THEN [u \in Tabs |-> IF u = t THEN inbox[u] ELSE "session"] ELSE inbox

-----------------------------------------------------------------------------
(* The feed sync of tab t (syncWorkspace -> followFeed / rehydrate).       *)

ServerVars == <<clock, feed, forgot, lostAt, others>>
OutboxVars == <<outbox, blocked, accepted, dropped, discarded>>

SetSy(t, r) == sy' = [sy EXCEPT ![t] = r]

(* workspaceScope (signed in, not paused), readCheckpoint, remote.changes; *)
(* no checkpoint: rehydrate (wipeCache, then the head cursor request).    *)
SyncStart(t) ==
  /\ sy[t].pc = "idle" /\ user[t] /\ ~paused[t]
  /\ IF cache.cp = -1
       THEN /\ cache' = EmptyCache
            /\ SetSy(t, [Idle EXCEPT !.pc = "head", !.since = clock, !.why = "boot"])
       ELSE /\ SetSy(t, [Idle EXCEPT !.pc = "feed", !.since = clock, !.cur = cache.cp])
            /\ UNCHANGED cache
  /\ act' = <<"SyncStart", t, IF cache.cp = -1 THEN "boot" ELSE "feed", clock>>
  /\ UNCHANGED <<ServerVars, OutboxVars, user, paused, inbox, dr, so>>

(* The changes reply, as the server computed it after event e. *)
FeedReply(cur, e) ==
  CASE ~CookieAt(e) -> Err
    [] cur < ForgotAt(e) -> Mismatch
    [] cur = FeedLen(e) -> NotMod
    [] OTHER -> FeedLen(e)

FeedLand(t, e) ==
  /\ sy[t].pc = "feed" /\ e \in sy[t].since..clock
  /\ LET s == sy[t]
         v == FeedReply(s.cur, e)
     IN
     CASE v \in {Err, NotMod} ->
            /\ SetSy(t, Idle) /\ (IF v = Err THEN LostEffect(t) ELSE UNCHANGED cache)
            /\ act' = <<"FeedLand", t, IF v = Err THEN "err" ELSE "notmod", e>>
       [] v = Mismatch /\ Bug = "mismatch_no_wipe" ->
            /\ cache' = Guarded(t, [cache EXCEPT !.cp = FeedLen(e)])
            /\ SetSy(t, Idle)
            /\ act' = <<"FeedLand", t, "mismatch", e>>
       [] v = Mismatch ->
            /\ cache' = EmptyCache
            /\ SetSy(t, [Idle EXCEPT !.pc = "head", !.since = clock, !.why = "mismatch"])
            /\ act' = <<"FeedLand", t, "mismatch", e>>
       [] OTHER ->
            LET next == Guarded(t, PageApply(cache, s.cur, v)) IN
            /\ cache' = next
            /\ IF PageUpserts(s.cur, v) /\ next.rec > 0 /\ next.stale
                 THEN SetSy(t, [Idle EXCEPT !.pc = "get", !.since = clock, !.rd = next.cp])
                 ELSE SetSy(t, Idle)
            /\ act' = <<"FeedLand", t,
                        CASE paused[t] -> "dropped"
                          [] cache.cp = s.cur -> "advanced"
                          [] OTHER -> "raced", e>>
  /\ (CookieAt(e) => UNCHANGED <<paused, inbox>>)
  /\ UNCHANGED <<ServerVars, OutboxVars, user, dr, so>>

(* refetch of the stale x: remote.get, then planRecord readAt / planRemove. *)
GetLand(t, e) ==
  /\ sy[t].pc = "get" /\ e \in sy[t].since..clock
  /\ LET s == sy[t]
         v == IF CookieAt(e) THEN SrvAt(e) ELSE Err
     IN
     /\ IF v = Err THEN LostEffect(t) ELSE cache' = Guarded(t, GetApply(cache, v, s.rd))
     /\ act' = <<"GetLand", t,
                 CASE v = Err -> "err"
                   [] paused[t] -> "dropped"
                   [] v = 0 -> "gone"
                   [] GetMoved(cache, s.rd) -> "stale"
                   [] OTHER -> "fresh", e>>
  /\ SetSy(t, Idle)
  /\ (CookieAt(e) => UNCHANGED <<paused, inbox>>)
  /\ UNCHANGED <<ServerVars, OutboxVars, user, dr, so>>

(* rehydrate: the head cursor (taken before the list reads) commits onto  *)
(* an empty checkpoint, then the contacts list read is requested.         *)
HeadLand(t, e) ==
  /\ sy[t].pc = "head" /\ e \in sy[t].since..clock
  /\ LET s == sy[t] IN
     IF ~CookieAt(e)
       THEN /\ SetSy(t, Idle) /\ LostEffect(t)
            /\ act' = <<"HeadLand", t, "err", e>>
       ELSE /\ cache' = Guarded(t, HeadApply(cache, FeedLen(e)))
            /\ SetSy(t, [Idle EXCEPT !.pc = "list", !.since = clock, !.rd = FeedLen(e),
                         !.why = s.why])
            /\ act' = <<"HeadLand", t,
                        CASE paused[t] -> "dropped"
                          [] cache.cp = -1 -> "set"
                          [] OTHER -> "raced", e>>
  /\ (CookieAt(e) => UNCHANGED <<paused, inbox>>)
  /\ UNCHANGED <<ServerVars, OutboxVars, user, dr, so>>

(* rehydrateCollection: the full contacts list read. *)
ListLand(t, e) ==
  /\ sy[t].pc = "list" /\ e \in sy[t].since..clock
  /\ LET s == sy[t]
         v == IF CookieAt(e) THEN SrvAt(e) ELSE Err
     IN
     /\ IF v = Err THEN LostEffect(t) ELSE cache' = Guarded(t, ListApply(cache, v, s.rd))
     /\ act' = <<"ListLand", t,
                 (CASE v = Err -> "err"
                    [] paused[t] -> "dropped"
                    [] ListMoved(cache, s.rd) -> "stale"
                    [] OTHER -> "fresh") \o "/" \o s.why, e>>
  /\ SetSy(t, Idle)
  /\ (CookieAt(e) => UNCHANGED <<paused, inbox>>)
  /\ UNCHANGED <<ServerVars, OutboxVars, user, dr, so>>

-----------------------------------------------------------------------------
(* Writes: a queued update of x (writes.ts enqueueIntent) and its drain    *)
(* (drain.ts drainHeld -> step -> runEffect).                              *)

(* enqueueIntent: queued while signed in, paused or not. A sign-out holds  *)
(* the admission lock from its count to its drop.                          *)
Enqueue(t) ==
  /\ user[t] /\ Cardinality(accepted) < MaxIntents
  /\ so.pc = "idle" \/ Bug = "signout_no_lock"
  /\ outbox' = Append(outbox, NextIntent)
  /\ accepted' = accepted \cup {NextIntent}
  /\ act' = <<"Enqueue", t, "", clock>>
  /\ UNCHANGED <<ServerVars, cache, blocked, dropped, discarded, user, paused, inbox, sy, dr, so>>

(* Send(t, it, rd): the server applies the update `it` that tab t sent    *)
(* after reading the checkpoint cursor rd: the new revision, 404 (0) once *)
(* x is deleted, or 401 (-1) once the cookie is gone.                     *)
Send(t, it, rd) ==
  IF Cookie /\ Srv > 0
    THEN /\ clock' = clock + 1
         /\ feed' = Append(feed, [op |-> "upsert", rev |-> Srv + 1, at |-> clock + 1])
         /\ dr' = [pc |-> "sent", tab |-> t, it |-> it, rd |-> rd, val |-> Srv + 1]
    ELSE /\ dr' = [pc |-> "sent", tab |-> t, it |-> it, rd |-> rd,
                   val |-> IF Cookie THEN 0 ELSE -1]
         /\ UNCHANGED <<clock, feed>>

(* drainHeld under the Web Lock: mayDrain, pick the head, read the        *)
(* checkpoint cursor, send.                                                *)
DrainSend(t) ==
  /\ dr.pc = "idle" /\ user[t] /\ ~paused[t] /\ Pickable(outbox)
  /\ Send(t, Head(outbox), cache.cp)
  /\ act' = <<"DrainSend", t, "", clock>>
  /\ UNCHANGED <<forgot, lostAt, others, OutboxVars, cache, user, paused, inbox, sy, so>>

(* settle, runEffect, then the next pick while mayDrain holds. *)
DrainLand ==
  /\ dr.pc = "sent"
  /\ LET t == dr.tab
         rest == SelectSeq(outbox, LAMBDA i : i # dr.it)
     IN
     CASE dr.val > 0 ->
            LET next == DrainCache(t, dr.val, dr.rd) IN
            /\ outbox' = rest
            /\ cache' = next
            /\ IF user[t] /\ ~paused[t] /\ Pickable(rest)
                 THEN Send(t, Head(rest), next.cp)
                 ELSE /\ dr' = NoDrain /\ UNCHANGED <<clock, feed>>
            /\ act' = <<"DrainLand", t,
                        CASE paused[t] /\ Bug # "drain_unguarded" -> "dropped"
                          [] cache.cp = -1 /\ dr.rd = -1 -> "unanchored"
                          [] DrainMoved(cache, dr.rd) -> "stale"
                          [] OTHER -> "fresh", clock>>
            /\ UNCHANGED <<blocked, user, paused, inbox>>
       [] dr.val = 0 ->
            /\ blocked' = blocked \cup {dr.it}
            /\ dr' = NoDrain
            /\ act' = <<"DrainLand", t, "404", clock>>
            /\ UNCHANGED <<clock, feed, outbox, cache, user, paused, inbox>>
       [] OTHER ->
            /\ blocked' = blocked \cup {dr.it}
            /\ LostEffect(t)
            /\ dr' = NoDrain
            /\ act' = <<"DrainLand", t, "401", clock>>
            /\ UNCHANGED <<clock, feed, outbox, user>>
  /\ UNCHANGED <<forgot, lostAt, others, accepted, dropped, discarded, sy, so>>

-----------------------------------------------------------------------------
(* The session.                                                            *)

(* The shell reports the lost session: sessionLost. *)
SessionLost(t) ==
  /\ ~Cookie /\ user[t] /\ ~paused[t]
  /\ LostEffect(t)
  /\ act' = <<"SessionLost", t, "", clock>>
  /\ UNCHANGED <<ServerVars, OutboxVars, user, sy, dr, so>>

(* onNotice "session" (pause) or "signedOut" (onSignedOut, which also    *)
(* forgets the user): pause, then wipe what landed since the other tab's  *)
(* wipe.                                                                   *)
Hear(t) ==
  /\ inbox[t] # "none"
  /\ inbox' = [inbox EXCEPT ![t] = "none"]
  /\ paused' = [paused EXCEPT ![t] = TRUE]
  /\ user' = IF inbox[t] = "signedOut" THEN [user EXCEPT ![t] = FALSE] ELSE user
  /\ cache' = IF Bug = "notice_only_pauses" THEN cache ELSE EmptyCache
  /\ act' = <<"Hear", t, IF cache = EmptyCache THEN "clean" ELSE "wiped", clock>>
  /\ UNCHANGED <<ServerVars, OutboxVars, sy, dr, so>>

(* signOut: count the unsynced intents (keepUnsynced refuses when any),   *)
(* take the admission lock and pause; the drop is the next step.          *)
SignOutCount(t, mode) ==
  /\ so.pc = "idle" /\ user[t] /\ lostAt = 0
  /\ mode = "discard" \/ outbox = <<>> \/ Bug = "signout_ignores_unsynced"
  /\ so' = [pc |-> "drop", tab |-> t]
  /\ discarded' = IF mode = "discard" THEN discarded \cup Range(outbox) ELSE discarded
  /\ paused' = IF Bug = "signout_no_pause" THEN paused ELSE [paused EXCEPT ![t] = TRUE]
  /\ act' = <<"SignOutCount", t, mode, clock>>
  /\ UNCHANGED <<ServerVars, cache, outbox, blocked, accepted, dropped, user, inbox, sy, dr>>

(* Drop the user's databases (cache and outbox), forget the user, post  *)
(* "signedOut".                                                           *)
SignOutDrop ==
  /\ so.pc = "drop"
  /\ LET t == so.tab IN
     /\ dropped' = dropped \cup Range(outbox)
     /\ outbox' = <<>>
     /\ cache' = EmptyCache
     /\ user' = [user EXCEPT ![t] = FALSE]
     /\ inbox' = [u \in Tabs |-> IF u = t THEN inbox[u] ELSE "signedOut"]
     /\ act' = <<"SignOutDrop", t, "", clock>>
  /\ so' = NoSignOut
  /\ UNCHANGED <<ServerVars, blocked, accepted, discarded, paused, sy, dr>>

-----------------------------------------------------------------------------
(* The server and other devices: each is one server event.                *)

OtherWrite(op) ==
  /\ others < MaxOther /\ Srv > 0 /\ lostAt = 0
  /\ clock' = clock + 1
  /\ feed' = Append(feed, [op |-> op, rev |-> IF op = "upsert" THEN Srv + 1 ELSE Srv,
                           at |-> clock + 1])
  /\ others' = others + 1
  /\ act' = <<IF op = "upsert" THEN "OtherUpsert" ELSE "OtherDelete", "server", "", clock + 1>>
  /\ UNCHANGED <<forgot, lostAt, OutboxVars, cache, user, paused, inbox, sy, dr, so>>

(* The feed keeps the changes after the current head only: older cursors *)
(* get 422 from now on.                                                    *)
Compact ==
  /\ forgot.at = 0 /\ Len(feed) > 0 /\ lostAt = 0
  /\ clock' = clock + 1
  /\ forgot' = [at |-> clock + 1, below |-> Len(feed)]
  /\ act' = <<"Compact", "server", "", clock + 1>>
  /\ UNCHANGED <<feed, lostAt, others, OutboxVars, cache, user, paused, inbox, sy, dr, so>>

LoseCookie ==
  /\ lostAt = 0 /\ \A t \in Tabs : user[t] /\ so.pc = "idle"
  /\ clock' = clock + 1
  /\ lostAt' = clock + 1
  /\ act' = <<"LoseCookie", "server", "", clock + 1>>
  /\ UNCHANGED <<feed, forgot, others, OutboxVars, cache, user, paused, inbox, sy, dr, so>>

(* Every fiber idle is not a deadlock: the tabs wait for the user. *)
Rest ==
  /\ \A t \in Tabs : sy[t].pc = "idle"
  /\ dr.pc = "idle" /\ so.pc = "idle"
  /\ UNCHANGED vars

Next ==
  \/ \E t \in Tabs :
       \/ SyncStart(t) \/ Enqueue(t) \/ DrainSend(t) \/ SessionLost(t) \/ Hear(t)
       \/ \E e \in 0..clock : FeedLand(t, e) \/ GetLand(t, e) \/ HeadLand(t, e) \/ ListLand(t, e)
       \/ \E mode \in {"keep", "discard"} : SignOutCount(t, mode)
  \/ DrainLand \/ SignOutDrop
  \/ \E op \in {"upsert", "delete"} : OtherWrite(op)
  \/ Compact \/ LoseCookie
  \/ Rest

(* A second initial state keeps the push scheduler independent of drainer
   interleavings. Start with a warm database. A write queues one coalesced
   hint if connected. A disconnect loses it, even mid-request. *)
PushState(enabled) ==
  [enabled |-> enabled, leaders |-> {}, dirty |-> FALSE, pending |-> FALSE,
   previous |-> {}, missed |-> FALSE, reason |-> "", revoked |-> FALSE, nudged |-> FALSE,
   badHint |-> FALSE, badRead |-> FALSE]

PushIdle == \A t \in Tabs : sy[t].pc = "idle"
PushFrame == <<ServerVars, OutboxVars, user, paused, inbox, sy, dr, so>>
AcquireSseLeader(t) ==
  /\ ~sse.revoked /\ ~paused[t] /\ t \notin sse.leaders
  /\ sse.leaders = {} \/ Bug = "two_sse_leaders"
  /\ sse' = [sse EXCEPT !.leaders = @ \cup {t}, !.dirty = Bug # "no_connect_catchup"]
  /\ act' = <<"Acquire", t, "", clock>>
  /\ UNCHANGED <<PushFrame, cache>>

ReleaseSseLeader(t, why) ==
  /\ sse' = [PushState(TRUE) EXCEPT !.previous = {t}, !.reason = why,
                                   !.revoked = why = "AccessLost"]
  /\ cache' = IF why = "AccessLost" THEN EmptyCache ELSE cache
  /\ sy' = [sy EXCEPT ![t] = Idle]
  /\ act' = <<why, t, "", clock>>
  /\ UNCHANGED <<ServerVars, OutboxVars, user, paused, inbox, dr, so>>

OnNudge(t) ==
  /\ sse.pending
  /\ cache' = IF Bug = "nudge_advances_cp" THEN [cache EXCEPT !.cp = Len(feed)] ELSE cache
  /\ sse' = [sse EXCEPT !.pending = FALSE, !.dirty = TRUE, !.nudged = TRUE,
                       !.badHint = cache'.cp # cache.cp]
  /\ act' = <<"Nudge", t, "", clock>>
  /\ UNCHANGED PushFrame

CacheReadFirst(t) ==
  /\ cache.cp >= 0 /\ cache.rec > 0 /\ ~cache.stale
  /\ LET answer == IF Bug = "old_snapshot" THEN 1 ELSE cache.rec
     IN /\ act' = <<"ReadFirst", t, answer, clock>>
        /\ sse' = [sse EXCEPT !.badRead = answer < cache.rec]
  /\ UNCHANGED <<PushFrame, cache>>

PushNext ==
  \/ \E t \in Tabs : AcquireSseLeader(t)
  \/ \E t \in sse.leaders :
       \/ \E why \in {"Hide", "Reconnect", "AccessLost"} : ReleaseSseLeader(t, why)
       \/ OnNudge(t)
       \/ CacheReadFirst(t)
       \/ sse.dirty /\ SyncStart(t) /\ sse' = [sse EXCEPT !.dirty = FALSE]
       \/ \E e \in 0..clock :
            /\ FeedLand(t, e) \/ GetLand(t, e) \/ HeadLand(t, e) \/ ListLand(t, e)
            /\ UNCHANGED sse
  \/ OtherWrite("upsert") /\ sse' = [sse EXCEPT !.pending = sse.leaders # {},
                                          !.missed = sse.leaders = {} /\ sse.previous # {}]
  \/ Compact /\ UNCHANGED sse
  \/ Rest /\ UNCHANGED sse

PushInit == Start([EmptyCache EXCEPT !.cp = 0, !.rec = 1, !.list = 1]) /\ sse = PushState(TRUE)
PlainInit == Start(EmptyCache) /\ sse = PushState(FALSE)
Step == IF sse.enabled THEN PushNext ELSE Next /\ UNCHANGED sse
Spec == PlainInit /\ [][Step]_<<vars, sse>>
CombinedSpec == (PlainInit \/ PushInit) /\ [][Step]_<<vars, sse>>
PushSpec == PushInit /\ [][Step]_<<vars, sse>>

(* The replay remote answers synchronously. Restrict its environmental
   inputs to between drains, with compaction before hint delivery. *)
WitnessNext ==
  /\ PushNext
  /\ act'[1] \in {"Hide", "Reconnect", "AccessLost", "OtherUpsert", "Nudge", "Compact"}
     => PushIdle /\ ~sse.dirty
PushWitnessSpec == PushInit /\ [][WitnessNext]_<<vars, sse>>

SseLeaderUnique == Cardinality(sse.leaders) <= 1
NudgeNeverAdvancesCheckpoint == ~sse.badHint
NoStaleReadOnLiveCache == ~sse.badRead
(* Quiescent safety, without a fairness assumption about reconnection. *)
CaughtUp == sse.leaders # {} /\ ~sse.dirty /\ ~sse.pending /\ PushIdle
EventualCatchUpAfterMissedNudge == CaughtUp => cache.cp = Len(feed)
RevokedCacheEmpty == sse.revoked => cache = EmptyCache /\ sse.leaders = {}

NotW_Handoff == ~(CaughtUp /\ sse.reason = "Hide" /\ sse.previous # sse.leaders
                  /\ cache.cp > 0 /\ sse.missed /\ ~sse.nudged /\ act[1] = "ReadFirst")
NotW_Reconnect == ~(CaughtUp /\ sse.reason = "Reconnect" /\ sse.previous = sse.leaders
                    /\ cache.cp > 0 /\ sse.missed /\ ~sse.nudged)
NotW_PushMismatch == ~(sse.nudged /\ act[1] = "ListLand" /\ act[3] = "fresh/mismatch")
NotW_AccessLost == ~sse.revoked


-----------------------------------------------------------------------------
TypeOK ==
  /\ clock \in Nat /\ lostAt \in 0..clock
  /\ cache.rec \in Nat /\ cache.stale \in BOOLEAN /\ cache.list \in Int /\ cache.list >= -1
  /\ cache.cp \in -1..Len(feed)
  /\ Range(outbox) \subseteq Intents
  /\ \A t \in Tabs : sy[t].pc \in {"idle", "feed", "get", "head", "list"}
  /\ dr.pc \in {"idle", "sent"}

(* CacheCovered: every change at or below the checkpoint is reflected. A  *)
(* non-stale cached x is at least the revision of the last change at or   *)
(* below it (feed[cp]), and no record or list survives a tombstone at or  *)
(* below it unless stale (a read that raced the tombstone; refetched on   *)
(* read).                                                                  *)
CacheCovered ==
  /\ (cache.cp = -1 => cache.rec = 0)
  /\ cache.cp > 0 =>
    LET ch == feed[cache.cp] IN
    /\ cache.rec > 0 /\ ~cache.stale =>
         ch.op = "upsert" /\ cache.rec >= ch.rev
    /\ cache.list # 0 => ch.op # "delete"
    /\ cache.list > 0 => cache.list >= ch.rev

(* Once every tab knows the session is gone (paused or signed out) and no *)
(* sign-out is between its count and its drop, the caches are empty, and  *)
(* they stay empty: replies still in flight land nowhere.                 *)
CachesStayEmpty ==
  (\A t \in Tabs : paused[t] \/ ~user[t]) /\ so.pc = "idle" => cache = EmptyCache

(* No accepted intent is lost silently: an intent leaves the outbox only  *)
(* when the drain settles it or the user discarded it at sign-out.        *)
NoSilentLoss == dropped \subseteq discarded

(* The checkpoint cursor moves forward only, apart from a reset to none.  *)
CheckpointMonotone ==
  [][cache'.cp = -1 \/ cache.cp = -1 \/ cache'.cp >= cache.cp]_cache

-----------------------------------------------------------------------------
(* Witnesses for the replay (localCache.replay.test.ts): TLC reports the  *)
(* shortest path to a state violating NotW_X, and the replay drives the   *)
(* real engine along it.                                                  *)

AllIn == \A u \in Tabs : user[u]

W_ExpiredFeed == act[1] = "FeedLand" /\ act[3] = "err" /\ cache = EmptyCache
W_Invalidated == act[1] = "FeedLand" /\ cache.list = -1 /\ cache.stale
W_RefetchFresh == act[1] = "GetLand" /\ act[3] = "fresh" /\ cache.rec > 1
W_CasRaced == act[1] = "FeedLand" /\ act[3] = "raced" /\ cache.cp > 0 /\ AllIn
W_MismatchResync == act[1] = "ListLand" /\ act[3] = "fresh/mismatch" /\ cache.rec > 0
W_ListRaced == act[1] = "ListLand" /\ act[3] = "stale/boot" /\ cache.cp > 0 /\ AllIn
W_HearWipes == act[1] = "Hear" /\ act[3] = "wiped" /\ lostAt > 0
W_DrainDropped == act[1] = "DrainLand" /\ act[3] = "dropped" /\ lostAt > 0
W_DrainStale == act[1] = "DrainLand" /\ act[3] = "stale" /\ cache.cp > 0
W_DrainUnanchored == act[1] = "DrainLand" /\ act[3] = "unanchored" /\ cache.cp = -1 /\ cache.rec = 0
W_ListAfterSignOut == act[1] = "ListLand" /\ act[3] = "dropped/boot" /\ \E u \in Tabs : ~user[u]
W_Drain401 == act[1] = "DrainLand" /\ act[3] = "401" /\ outbox # <<>>
W_SignOutDiscard == act[1] = "SignOutDrop" /\ dropped # {}
W_EnqueueAfterSignOut == act[1] = "Enqueue" /\ \E u \in Tabs : ~user[u]
W_HearSignedOut == act[1] = "Hear" /\ \A u \in Tabs : ~user[u]

NotW_ExpiredFeed == ~W_ExpiredFeed
NotW_Invalidated == ~W_Invalidated
NotW_RefetchFresh == ~W_RefetchFresh
NotW_CasRaced == ~W_CasRaced
NotW_MismatchResync == ~W_MismatchResync
NotW_ListRaced == ~W_ListRaced
NotW_HearWipes == ~W_HearWipes
NotW_DrainDropped == ~W_DrainDropped
NotW_DrainStale == ~W_DrainStale
NotW_DrainUnanchored == ~W_DrainUnanchored
NotW_ListAfterSignOut == ~W_ListAfterSignOut
NotW_Drain401 == ~W_Drain401
NotW_SignOutDiscard == ~W_SignOutDiscard
NotW_EnqueueAfterSignOut == ~W_EnqueueAfterSignOut
NotW_HearSignedOut == ~W_HearSignedOut
=============================================================================
