---------------------------- MODULE LocalOutbox ----------------------------
(***************************************************************************)
(* The local-first outbox of ADR-0014 ("Outbox intents", invariant 3)      *)
(* against a server with request keys (rule C3) and If-Match revisions     *)
(* (rule C2), across browser tabs that share one IndexedDB outbox and one  *)
(* Web Lock. Product code: packages/ui-port/src/local/outbox.ts (the pure  *)
(* reducer) driven by engine/drain.ts, engine/writes.ts and                *)
(* engine/intents.ts.                                                      *)
(*                                                                         *)
(* Granularity follows the code: every outbox transaction is one step      *)
(* (enqueue, the lock holder's recover+expire, pick+begin, settle, discard,*)
(* resolve), and every network call is a request that the server serves   *)
(* and the tab settles in later, separate steps. A crash kills a tab with  *)
(* its in-flight request still on the wire; a lost reply is the 30 s       *)
(* timeout, after which the request may still reach the server.            *)
(*                                                                         *)
(* The user writes a fixed script of N = 4 intents in creation order:     *)
(*   1: create Contact (aggregate "n", a placeholder until the reply)      *)
(*   2: update that Contact (behind the create: pending target)            *)
(*   3: update the existing Contact "e" (server revision 1)                *)
(*   4: update "e" again (chained behind 3)                                *)
(* Time moves in ticks of 11 h: the 22 h replay window is 2 ticks, and the *)
(* server's 24 h key retention ends between ticks 2 and 3 (KeyTTL = 3).    *)
(* A tick happens only with no request on the wire (30 s timeout).         *)
(*                                                                         *)
(* Bug selects one seeded mutant ("none" for the product).                *)
(***************************************************************************)
EXTENDS Integers, FiniteSets, TLC

CONSTANTS Tabs, Bug, MaxTime, MaxFaults, MaxCrashes, MaxUserOps

N == 4
Intents == 1..N
Window == 2
KeyTTL == 3
Recs == {"e", "n1", "n2"}
NewRecs == <<"n1", "n2">>
Aggs == {"e", "n"}
NoTab == "none"

Kind(i) == IF i = 1 THEN "create" ELSE "update"
Agg(i) == IF i \in {1, 2} THEN "n" ELSE "e"

\* Rows still in the outbox (ADR-0014: undrained).
Undrained == {"Queued", "InFlight", "Backoff", "Stale", "Blocked", "Unconfirmed"}

VARIABLES
  locks,        \* whether the browser has Web Locks (fixed per run)
  now,          \* the client clock, in ticks
  nextW,        \* the next scripted write
  ob,           \* the shared outbox: one row per scripted intent
  holders,      \* tabs inside the scope's Web Lock
  alive,        \* tabs not crashed
  cur,          \* the intent a holder has on the wire (0: none)
  msgs,         \* requests on the wire and their replies
  srv,          \* server revisions (0: no such record)
  keys,         \* server request-key claims
  created,      \* records created per create intent since the user last resent it
  applied,      \* applications per update intent since the user last resent it
  cacheRev,     \* confirmed revisions in the client cache
  returned,     \* revisions the server ever returned to the client, per record
  createdId,    \* the server id the client learned for intent 1
  flags,        \* history flags the invariants read
  faults, crashes, userOps,
  act           \* the step that produced this state (replay label)

vars == <<locks, now, nextW, ob, holders, alive, cur, msgs, srv, keys, created, applied,
          cacheRev, returned, createdId, flags, faults, crashes, userOps, act>>

NoReply == [code |-> "none", id |-> "none", rev |-> 0]

Row0 == [st |-> "absent", why |-> "", gen |-> 0, exp |-> 0, tgt |-> "none",
         first |-> -1, setFirst |-> FALSE, at |-> -1, att |-> 0]

Init ==
  /\ locks \in BOOLEAN
  /\ now = 0
  /\ nextW = 1
  /\ ob = [i \in Intents |-> Row0]
  /\ holders = {}
  /\ alive = [t \in Tabs |-> TRUE]
  /\ cur = [t \in Tabs |-> 0]
  /\ msgs = {}
  /\ srv = [r \in Recs |-> IF r = "e" THEN 1 ELSE 0]
  /\ keys = {}
  /\ created = [i \in Intents |-> 0]
  /\ applied = [i \in Intents |-> 0]
  /\ cacheRev = [r \in Recs |-> IF r = "e" THEN 1 ELSE 0]
  /\ returned = [r \in Recs |-> IF r = "e" THEN {1} ELSE {}]
  /\ createdId = "none"
  /\ flags = [fifo |-> FALSE, invented |-> FALSE, pending |-> FALSE,
              pastWindow |-> FALSE, guard |-> FALSE]
  /\ faults = 0
  /\ crashes = 0
  /\ userOps = 0
  /\ act = <<"Init">>

----------------------------------------------------------------------------
(* The reducer (outbox.ts).                                                *)

Present(o, i) == o[i].st \in Undrained

\* The aggregate the head rule sees. Mutant no_create_gate files an edit of a pending
\* create under its own key instead of the create's placeholder.
HeadAgg(i) == IF Bug = "no_create_gate" /\ i = 2 THEN "n2" ELSE Agg(i)

\* `heads`: only the oldest undrained intent of an aggregate may drain.
IsHead(o, i) ==
  /\ Present(o, i)
  /\ \/ Bug = "heads_ignore_aggregate"
     \/ \A j \in Intents : (j < i /\ HeadAgg(j) = HeadAgg(i)) => ~Present(o, j)

ReplayExpired(o, i) ==
  /\ Bug # "no_replay_cutoff"
  /\ Kind(i) = "create"
  /\ o[i].first # -1
  /\ (now < o[i].first \/ now - o[i].first >= Window)

\* `sendable`: due, inside the replay window, with a server target and a revision.
Sendable(o, i) ==
  /\ \/ o[i].st = "Queued"
     \/ o[i].st = "Backoff" /\ now > o[i].at
  /\ ~ReplayExpired(o, i)
  /\ \/ Bug = "no_create_gate"
     \/ /\ o[i].tgt # "pending"
        /\ Kind(i) = "create" \/ o[i].exp # 0

\* `expire`: creates past the replay window move to Unconfirmed.
Expire(o) ==
  [i \in Intents |->
     IF Present(o, i) /\ o[i].st \notin {"InFlight", "Unconfirmed"} /\ ReplayExpired(o, i)
       THEN [o[i] EXCEPT !.st = "Unconfirmed"]
       ELSE o[i]]

\* `recover`: a new lock holder resends what a dead holder left in flight.
Recover(o) ==
  [i \in Intents |-> IF o[i].st = "InFlight" THEN [o[i] EXCEPT !.st = "Queued"] ELSE o[i]]

\* `begin`: firstSentAt is set once, before the first send.
Begin(o, i) ==
  [o EXCEPT ![i].att = @ + 1,
            ![i].first = IF @ = -1 THEN now ELSE @,
            ![i].setFirst = o[i].first = -1,
            ![i].st = "InFlight",
            ![i].gen = IF Bug = "fresh_key_on_retry" /\ o[i].att > 0 THEN @ + 1 ELSE @]

\* `staleFollowers`: intents behind a resolved or discarded head turn Stale.
StaleFollowers(o, i) ==
  [j \in Intents |->
     IF Present(o, j) /\ Agg(j) = Agg(i) /\ j > i /\ o[j].st # "InFlight"
       THEN [o[j] EXCEPT !.st = "Stale", !.why = "head"]
       ELSE o[j]]

\* `confirm`: the intent leaves; followers of a create learn its server id; the next
\* intent on the aggregate takes the confirmed revision if it has none (chaining).
Confirm(o, i, rep) ==
  LET gone == [o EXCEPT ![i].st = "Done"]
      moved == [j \in Intents |->
                  IF Kind(i) = "create" /\ gone[j].tgt = "pending" /\ Bug # "confirm_skips_retarget"
                    THEN [gone[j] EXCEPT !.tgt = rep.id] ELSE gone[j]]
      onAgg == {j \in Intents : Present(moved, j) /\ Agg(j) = Agg(i)}
  IN IF onAgg = {} THEN moved
     ELSE LET h == CHOOSE j \in onAgg : \A k \in onAgg : j <= k
          IN IF Kind(h) = "update" /\ moved[h].exp = 0
               THEN [moved EXCEPT ![h].exp = rep.rev]
               ELSE moved

----------------------------------------------------------------------------
(* Server (rules C2, C3).                                                  *)

LiveClaim(i, gen) == {c \in keys : c.i = i /\ c.gen = gen /\ now - c.at < KeyTTL}

FreeRecs == {k \in 1..2 : srv[NewRecs[k]] = 0}

----------------------------------------------------------------------------
(* Tabs: writes (writes.ts), the drainer (drain.ts).                       *)

Chained(i) == \E j \in Intents : j < i /\ Agg(j) = Agg(i) /\ Present(ob, j)

TargetOf(i) ==
  IF Kind(i) = "create" THEN "none"
  ELSE IF i = 2 THEN (IF Present(ob, 1) THEN "pending" ELSE createdId)
  ELSE "e"

Invented(i) == IF TargetOf(i) = "pending" THEN 1 ELSE cacheRev[TargetOf(i)] + 1

ExpectedOf(i) ==
  IF Kind(i) = "create" THEN 0
  ELSE IF Chained(i) THEN (IF Bug = "invent_chained_revision" THEN Invented(i) ELSE 0)
  ELSE cacheRev[TargetOf(i)]

\* LocalStore.write: queued with Web Locks, sent directly (no row) without them.
Write(t) ==
  /\ alive[t]
  /\ nextW <= N
  /\ LET i == nextW IN
       /\ nextW' = nextW + 1
       /\ IF ~locks /\ Bug # "queue_without_locks"
            THEN ob' = [ob EXCEPT ![i].st = "direct"]
          ELSE IF TargetOf(i) = "none" /\ Kind(i) = "update"
            THEN ob' = [ob EXCEPT ![i].st = "refused"]   \* admit: Orphan -> PendingSync
          ELSE ob' = [ob EXCEPT ![i] = [Row0 EXCEPT !.st = "Queued", !.tgt = TargetOf(i),
                                                    !.exp = ExpectedOf(i)]]
       /\ flags' = [flags EXCEPT !.invented = @ \/
               (ob'[i].st = "Queued" /\ Chained(i) /\ ob'[i].exp # 0)]
       /\ act' = <<"Write", t, i>>
  /\ UNCHANGED <<locks, now, holders, alive, cur, msgs, srv, keys, created, applied,
                 cacheRev, returned, createdId, faults, crashes, userOps>>

\* drainScope: take the Web Lock, then recover + expire in one transaction.
Acquire(t) ==
  /\ locks
  /\ alive[t]
  /\ t \notin holders
  /\ holders = {} \/ Bug = "drain_without_lock"
  /\ \E i \in Intents : Present(ob, i)
  /\ holders' = holders \cup {t}
  /\ ob' = Expire(Recover(ob))
  /\ act' = <<"Acquire", t>>
  /\ UNCHANGED <<locks, now, nextW, alive, cur, msgs, srv, keys, created, applied,
                 cacheRev, returned, createdId, flags, faults, crashes, userOps>>

\* pick: expire, choose the oldest sendable head, begin it and send; none ends the drain.
Pick(t) ==
  /\ t \in holders
  /\ alive[t]
  /\ cur[t] = 0
  /\ LET o == Expire(ob)
         ready == {i \in Intents : IsHead(o, i) /\ Sendable(o, i)}
     IN IF ready = {}
          THEN /\ ob' = o
               /\ holders' = holders \ {t}
               /\ act' = <<"Pick", t, 0>>
               /\ UNCHANGED <<cur, msgs, flags>>
          ELSE LET i == CHOOSE j \in ready : \A k \in ready : j <= k
                   sent == Begin(o, i)
               IN /\ ob' = sent
                  /\ cur' = [cur EXCEPT ![t] = i]
                  /\ msgs' = msgs \cup {[i |-> i, gen |-> sent[i].gen, exp |-> sent[i].exp,
                                         tgt |-> sent[i].tgt, tab |-> t, att |-> sent[i].att,
                                         st |-> "sent", rep |-> NoReply]}
                  /\ flags' = [flags EXCEPT
                       !.fifo = @ \/ \E j \in Intents : j < i /\ Agg(j) = Agg(i) /\ Present(o, j),
                       !.pending = @ \/ o[i].tgt = "pending",
                       !.invented = @ \/ (Kind(i) = "update" /\ o[i].tgt # "pending"
                                          /\ o[i].exp \notin returned[o[i].tgt]),
                       !.pastWindow = @ \/ (Kind(i) = "create" /\ o[i].first # -1
                                            /\ (now < o[i].first \/ now - o[i].first >= Window))]
                  /\ act' = <<"Pick", t, i>>
                  /\ UNCHANGED holders
  /\ UNCHANGED <<locks, now, nextW, alive, srv, keys, created, applied, cacheRev,
                 returned, createdId, faults, crashes, userOps>>

\* The server answers a request. An orphan's answer reaches nobody.
Answer(m, rep) ==
  msgs' = IF m.tab = NoTab THEN msgs \ {m}
          ELSE (msgs \ {m}) \cup {[m EXCEPT !.st = "answered", !.rep = rep]}

ServeCreate(m) ==
  IF LiveClaim(m.i, m.gen) # {}
    THEN LET c == CHOOSE c \in LiveClaim(m.i, m.gen) : TRUE
         IN /\ Answer(m, [code |-> "ok", id |-> c.id, rev |-> 1])
            /\ UNCHANGED <<srv, keys, created>>
    ELSE /\ FreeRecs # {}
         /\ LET r == NewRecs[CHOOSE k \in FreeRecs : \A l \in FreeRecs : k <= l]
            IN /\ srv' = [srv EXCEPT ![r] = 1]
               /\ keys' = {c \in keys : ~(c.i = m.i /\ c.gen = m.gen)}
                            \cup {[i |-> m.i, gen |-> m.gen, at |-> now, id |-> r]}
               /\ created' = [created EXCEPT ![m.i] = @ + 1]
               /\ Answer(m, [code |-> "ok", id |-> r, rev |-> 1])

ServeUpdate(m) ==
  IF srv[m.tgt] = m.exp /\ m.exp > 0
    THEN /\ srv' = [srv EXCEPT ![m.tgt] = @ + 1]
         /\ applied' = [applied EXCEPT ![m.i] = @ + 1]
         /\ Answer(m, [code |-> "ok", id |-> m.tgt, rev |-> srv[m.tgt] + 1])
         /\ UNCHANGED <<keys, created>>
    ELSE /\ Answer(m, [code |-> "412", id |-> m.tgt, rev |-> srv[m.tgt]])
         /\ UNCHANGED <<srv, keys, created, applied>>

Serve(m) ==
  /\ m \in msgs
  /\ m.st = "sent"
  /\ m.tgt \in Recs \/ Kind(m.i) = "create"
  /\ IF Kind(m.i) = "create"
       THEN ServeCreate(m) /\ UNCHANGED applied
       ELSE ServeUpdate(m)
  /\ act' = <<"Serve", m.i, m.att>>
  /\ UNCHANGED <<locks, now, nextW, ob, holders, alive, cur, cacheRev, returned, createdId, flags,
                 faults, crashes, userOps>>

\* A 4xx validation answer (422): nothing applied, the intent is Blocked. A create whose
\* key the server still holds is replayed instead (rule C3), so only fresh work fails.
Reject(m) ==
  /\ m \in msgs
  /\ m.st = "sent"
  /\ Kind(m.i) = "create" => LiveClaim(m.i, m.gen) = {}
  /\ faults < MaxFaults
  /\ faults' = faults + 1
  /\ Answer(m, [code |-> "422", id |-> "none", rev |-> 0])
  /\ act' = <<"Reject", m.i, m.att>>
  /\ UNCHANGED <<locks, now, nextW, ob, holders, alive, cur, srv, keys, created, applied,
                 cacheRev, returned, createdId, flags, crashes, userOps>>

\* `settle` for one reply, plus its cache effects (CacheWrite, FetchCurrent).
Settle(i, rep) ==
  CASE rep.code = "ok" ->
         /\ ob' = Confirm(ob, i, rep)
         /\ createdId' = IF Kind(i) = "create" THEN rep.id ELSE createdId
         /\ cacheRev' = [cacheRev EXCEPT ![rep.id] = IF @ > rep.rev THEN @ ELSE rep.rev]
         /\ returned' = [returned EXCEPT ![rep.id] = @ \cup {rep.rev}]
    [] rep.code = "412" ->
         /\ ob' = IF Bug = "auto_rebase_on_412"
                    THEN [ob EXCEPT ![i].st = "Queued", ![i].exp = srv[ob[i].tgt]]
                    ELSE [ob EXCEPT ![i].st = "Stale", ![i].why = "rev",
                                    ![i].first = IF ob[i].st = "InFlight" /\ ob[i].setFirst
                                                   THEN -1 ELSE @]
         /\ cacheRev' = [cacheRev EXCEPT ![ob[i].tgt] = IF @ > srv[ob[i].tgt] THEN @ ELSE srv[ob[i].tgt]]
         /\ returned' = [returned EXCEPT ![ob[i].tgt] = @ \cup {srv[ob[i].tgt]}]
         /\ UNCHANGED createdId
    [] rep.code = "422" ->
         \* `replayStart` (also on 412 above): a 4xx on the only send so far restarts the
         \* replay window. The code
         \* compares firstSentAt with this send's millisecond start; ticks are too coarse for
         \* that, so the row records whether this send set firstSentAt.
         /\ ob' = [ob EXCEPT ![i].st = "Blocked",
                             ![i].first = IF ob[i].st = "InFlight" /\ ob[i].setFirst THEN -1 ELSE @]
         /\ UNCHANGED <<cacheRev, returned, createdId>>

Deliver(t) ==
  /\ alive[t]
  /\ cur[t] # 0
  /\ \E m \in msgs :
       /\ m.tab = t /\ m.st = "answered"
       /\ msgs' = msgs \ {m}
       /\ Settle(cur[t], m.rep)
       /\ act' = <<"Deliver", t, cur[t], m.rep.code>>
  /\ cur' = [cur EXCEPT ![t] = 0]
  /\ UNCHANGED <<locks, now, nextW, holders, alive, srv, keys, created, applied,
                 flags, faults, crashes, userOps>>

\* The 30 s timeout: Backoff, the drain halts and releases the lock. The request may
\* still reach the server (it stays on the wire as an orphan).
LoseReply(t) ==
  /\ alive[t]
  /\ cur[t] # 0
  /\ faults < MaxFaults
  /\ \E m \in msgs :
       /\ m.tab = t
       /\ msgs' = IF m.st = "sent" THEN (msgs \ {m}) \cup {[m EXCEPT !.tab = NoTab]}
                  ELSE msgs \ {m}
  /\ ob' = [ob EXCEPT ![cur[t]].st = "Backoff", ![cur[t]].at = now]
  /\ cur' = [cur EXCEPT ![t] = 0]
  /\ holders' = holders \ {t}
  /\ faults' = faults + 1
  /\ act' = <<"LoseReply", t, cur[t]>>
  /\ UNCHANGED <<locks, now, nextW, alive, srv, keys, created, applied, cacheRev,
                 returned, createdId, flags, crashes, userOps>>

\* An orphaned request never reaches the server.
DropOrphan(m) ==
  /\ m \in msgs
  /\ m.tab = NoTab
  /\ msgs' = msgs \ {m}
  /\ act' = <<"DropOrphan", m.i, m.att>>
  /\ UNCHANGED <<locks, now, nextW, ob, holders, alive, cur, srv, keys, created, applied,
                 cacheRev, returned, createdId, flags, faults, crashes, userOps>>

\* The tab dies (closed or killed): Web Locks releases its lock; its requests stay on the
\* wire. A reopened tab is a fresh tab, which the other tab already stands for.
Crash(t) ==
  /\ alive[t]
  /\ crashes < MaxCrashes
  /\ alive' = [alive EXCEPT ![t] = FALSE]
  /\ holders' = holders \ {t}
  /\ cur' = [cur EXCEPT ![t] = 0]
  /\ msgs' = {IF m.tab = t THEN [m EXCEPT !.tab = NoTab] ELSE m : m \in {x \in msgs : ~(x.tab = t /\ x.st = "answered")}}
  /\ crashes' = crashes + 1
  /\ act' = <<"Crash", t>>
  /\ UNCHANGED <<locks, now, nextW, ob, srv, keys, created, applied, cacheRev,
                 returned, createdId, flags, faults, userOps>>

----------------------------------------------------------------------------
(* The user and the world.                                                 *)

UserStep == userOps < MaxUserOps /\ userOps' = userOps + 1

\* LocalStore.discard: an in-flight intent cannot be recalled.
Discard(i) ==
  /\ UserStep
  /\ Present(ob, i)
  /\ ob[i].st # "InFlight"
  /\ ob' = [StaleFollowers(ob, i) EXCEPT ![i].st = "Discarded"]
  /\ act' = <<"Discard", i>>
  /\ UNCHANGED <<locks, now, nextW, holders, alive, cur, msgs, srv, keys, created, applied,
                 cacheRev, returned, createdId, flags, faults, crashes>>

\* LocalStore.resolve: the user resends with the shown revision (0: keep the intent's).
\* A resend is the user's decision, so its effect counters restart. An edit of a create
\* that left without a server id (`orphaned`) is not resent.
Resolve(i, rev) ==
  /\ UserStep
  /\ ob[i].st \in {"Stale", "Blocked", "Unconfirmed"}
  /\ ~(ob[i].tgt = "pending" /\ ~Present(ob, 1)) \/ Bug = "resolve_requeues_orphans"
  /\ ~(ob[i].st = "Stale" /\ ob[i].why = "rev" /\ rev = 0)
  /\ rev # 0 => ob[i].tgt \in Recs
  /\ LET reviewed == ob[i].st = "Stale" /\ ob[i].tgt \in Recs
         fresh == reviewed \/ ob[i].st = "Unconfirmed"
     IN /\ reviewed => (IsHead(ob, i) /\ rev # 0)
        /\ ob' = [StaleFollowers(ob, i) EXCEPT
                 ![i].att = IF reviewed THEN 0 ELSE @,
                 ![i].st = "Queued", ![i].why = "",
                 ![i].exp = IF rev # 0 THEN rev ELSE @,
                 ![i].gen = IF fresh THEN @ + 1 ELSE @,
                 ![i].first = IF fresh THEN -1 ELSE @]
  /\ created' = [created EXCEPT ![i] = 0]
  /\ applied' = [applied EXCEPT ![i] = 0]
  /\ act' = <<"Resolve", i, rev>>
  /\ UNCHANGED <<locks, now, nextW, holders, alive, cur, msgs, srv, keys, cacheRev,
                 returned, createdId, flags, faults, crashes>>

ResolveChoices(i) ==
  {0} \cup (IF ob[i].tgt \in Recs /\ Kind(i) = "update" THEN {cacheRev[ob[i].tgt]} ELSE {})

\* An online-only operation (issue, send, ...) on an aggregate: the guard refuses it with
\* PendingSync while the aggregate has an undrained intent (intents.ts `guard`).
Refuses(a) ==
  \E i \in Intents :
    /\ Agg(i) = a /\ Present(ob, i)
    /\ Bug = "guard_queued_only" => ob[i].st \in {"Queued", "InFlight"}

OnlineOp(a) ==
  /\ UserStep
  /\ a = "e" \/ createdId # "none"
  /\ IF Refuses(a)
       THEN /\ act' = <<"Online", a, "refused">>
            /\ UNCHANGED <<srv, cacheRev, returned, flags>>
       ELSE LET r == IF a = "e" THEN "e" ELSE createdId
            IN /\ srv' = [srv EXCEPT ![r] = @ + 1]
               /\ cacheRev' = [cacheRev EXCEPT ![r] = srv[r] + 1]
               /\ returned' = [returned EXCEPT ![r] = @ \cup {srv[r] + 1}]
               /\ flags' = [flags EXCEPT !.guard = @ \/ \E i \in Intents : Agg(i) = a /\ Present(ob, i)]
               /\ act' = <<"Online", a, "done">>
  /\ UNCHANGED <<locks, now, nextW, ob, holders, alive, cur, msgs, keys, created, applied,
                 createdId, faults, crashes>>

\* Another device edits "e".
Foreign ==
  /\ faults < MaxFaults
  /\ faults' = faults + 1
  /\ srv' = [srv EXCEPT !["e"] = @ + 1]
  /\ act' = <<"Foreign">>
  /\ UNCHANGED <<locks, now, nextW, ob, holders, alive, cur, msgs, keys, created, applied,
                 cacheRev, returned, createdId, flags, crashes, userOps>>

\* 11 h pass. Not mid-send (the 30 s timeout) and not mid-drain: a drain only waits on a send,
\* so a lock holder reads the clock and runs its transaction within milliseconds. A tab
\* suspended between `clock.now` and the send is the stated assumption the 2 h margin covers.
Tick ==
  /\ now < MaxTime
  /\ msgs = {}
  /\ holders = {}
  /\ now' = now + 1
  /\ act' = <<"Tick">>
  /\ UNCHANGED <<locks, nextW, ob, holders, alive, cur, msgs, srv, keys, created, applied,
                 cacheRev, returned, createdId, flags, faults, crashes, userOps>>

\* The device clock is set back by one tick.
ClockBack ==
  /\ faults < MaxFaults
  /\ now > 0
  /\ msgs = {}
  /\ holders = {}
  /\ faults' = faults + 1
  /\ now' = now - 1
  /\ act' = <<"ClockBack">>
  /\ UNCHANGED <<locks, nextW, ob, holders, alive, cur, msgs, srv, keys, created, applied,
                 cacheRev, returned, createdId, flags, crashes, userOps>>

\* Runs end when the script is written and nothing else is enabled; that is no deadlock.
Done == nextW > N /\ UNCHANGED vars

Next ==
  \/ \E t \in Tabs : Write(t) \/ Acquire(t) \/ Pick(t) \/ Deliver(t) \/ LoseReply(t)
                     \/ Crash(t)
  \/ \E m \in msgs : Serve(m) \/ Reject(m) \/ DropOrphan(m)
  \/ \E i \in Intents : Discard(i) \/ \E rev \in ResolveChoices(i) : Resolve(i, rev)
  \/ \E a \in Aggs : OnlineOp(a)
  \/ Foreign \/ Tick \/ ClockBack
  \/ Done

Spec == Init /\ [][Next]_vars

\* States are compared without the replay label, which only names the last step.
View == <<locks, now, nextW, ob, holders, alive, cur, msgs, srv, keys, created, applied,
          cacheRev, returned, createdId, flags, faults, crashes, userOps>>

TabSymmetry == Permutations(Tabs)

----------------------------------------------------------------------------
(* Properties.                                                             *)

TypeOK ==
  /\ now \in 0..MaxTime
  /\ nextW \in 1..(N + 1)
  /\ holders \subseteq Tabs
  /\ \A i \in Intents : ob[i].st \in Undrained \cup {"absent", "Done", "Discarded", "direct", "refused"}
  /\ \A t \in Tabs : cur[t] \in 0..N

\* Invariant 3: at most one drainer per scope.
MutualExclusion == Cardinality(holders) <= 1

\* Per-aggregate FIFO: an intent leaves only when no older one on its aggregate is undrained.
FifoPerAggregate == ~flags.fifo

\* Create before edit: no update leaves before its create returned a server id.
CreateBeforeEdit == ~flags.pending

\* An edit whose create left the outbox without a server id (discarded) never sits queued
\* or blocked as if it could drain: it waits in Stale for the user to discard it.
OrphanEditsNeedUser ==
  \A i \in Intents :
    (Present(ob, i) /\ ob[i].tgt = "pending" /\ ~Present(ob, 1)) => ob[i].st = "Stale"

\* Every If-Match the client sends is a revision the server returned.
\* A follower cannot predict its predecessor's revision, even if a later review
\* would replace the prediction before Pick could observe it.
NoInventedRevision == ~flags.invented

\* Retries reuse the request key: one create intent makes at most one record.
CreateAtMostOnce == \A i \in Intents : created[i] <= 1

\* The 22 h cutoff: no create is resent automatically past its replay window.
NoResendPastWindow == ~flags.pastWindow

\* If-Match: a lost reply never applies an update twice (a retry gets 412 -> Stale).
UpdateAtMostOnce == \A i \in Intents : applied[i] <= 1

\* PendingSync: no online-only operation runs while its aggregate has undrained intents.
PendingSyncGuard == ~flags.guard

\* Without Web Locks nothing is persisted.
NoQueueWithoutLocks == ~locks => \A i \in Intents : ob[i].st \in {"absent", "direct"}

\* The cache never takes a lower revision.
CacheMonotone == [][\A r \in Recs : cacheRev'[r] >= cacheRev[r]]_vars

----------------------------------------------------------------------------
(* Replay witnesses: the replay asks TLC for the shortest path to each.    *)

W_ChainedCreate == ob[2].st = "Done" /\ ob[1].st = "Done"
W_Reviewed == ob[3].gen = 1 /\ ob[3].st = "Queued" /\ ob[3].exp = 2
W_LostUpdateStale == ob[3].st = "Stale" /\ ob[3].why = "rev" /\ applied[3] = 1
W_CrashResend == crashes = 1 /\ ob[1].st = "Done" /\ ob[1].att = 2
W_Unconfirmed == ob[1].st = "Unconfirmed"
W_UnconfirmedResent == ob[1].st = "Done" /\ ob[1].gen = 1
W_GuardRefused == act = <<"Online", "e", "refused">>
\* The guard refuses for a Stale edit too, with nothing on "e" queued, in flight or backing off.
W_GuardStale ==
  /\ act = <<"Online", "e", "refused">>
  /\ \A i \in {3, 4} : ob[i].st \in {"absent", "Done", "Stale", "Blocked", "Unconfirmed"}
W_FollowerStale == ob[4].st = "Stale" /\ ob[4].why = "head"
W_BlockedCreateWindow == ob[1].st = "Blocked" /\ ob[1].first = -1 /\ ob[1].att = 1
W_ForeignStale == ob[3].st = "Stale" /\ ob[3].why = "rev" /\ applied[3] = 0
W_NoLocks == ~locks /\ nextW = 4

NotW_ChainedCreate == ~W_ChainedCreate
NotW_Reviewed == ~W_Reviewed
NotW_LostUpdateStale == ~W_LostUpdateStale
NotW_CrashResend == ~W_CrashResend
NotW_Unconfirmed == ~W_Unconfirmed
NotW_UnconfirmedResent == ~W_UnconfirmedResent
NotW_GuardRefused == ~W_GuardRefused
NotW_GuardStale == ~W_GuardStale
NotW_FollowerStale == ~W_FollowerStale
NotW_BlockedCreateWindow == ~W_BlockedCreateWindow
NotW_ForeignStale == ~W_ForeignStale
NotW_NoLocks == ~W_NoLocks
=============================================================================
