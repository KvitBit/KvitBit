---------------------------- MODULE LocalSession ----------------------------
(***************************************************************************)
(* The session boundary of the local-first store (ADR-0014 "Sign-out" and *)
(* "Retention"): who the origin's databases belong to across sign-ins,    *)
(* sign-outs, lost sessions and shared-device (ephemeral) sessions, and   *)
(* how long an outbox outlives a lost session.                            *)
(*                                                                         *)
(* Code (packages/ui-port/src/local):                                     *)
(*   engine/revoke.ts  sessionLost: pause, wipeCaches, stampLost (once),  *)
(*                     sweepExpired (clamp a stamp ahead of the clock,    *)
(*                     drop past retention, under the admission lock),    *)
(*                     noticeSession and markBoundary (nextEpoch).        *)
(*   engine/session.ts activate (adopt with markBoundary; sweep, notice   *)
(*                     "activated", retire other users' databases, resume*)
(*                     or, ephemeral, wipe the own cache, drainAll),      *)
(*                     onSessionNotice (under the activation permit,      *)
(*                     freshNotice against sessionAt), onActivated (same  *)
(*                     user: resumeUser, or wipeUserCaches if shared),    *)
(*                     signOut (notice "signedOut"), onSignedOut, pause.  *)
(*   engine/layer.ts   onNotice, tick (a paused tab only sweeps).         *)
(*   engine/context.ts storedUser (none when ephemeral), workspaceScope,  *)
(*                     userScopes.                                        *)
(*   engine/drain.ts   mayDrain before the first transaction.             *)
(*   engine/writes.ts  write: Unauthorized without a user; ephemeral      *)
(*                     sends direct; a paused tab stamps what it queues.  *)
(*   engine/intents.ts guard: an online write without a user fails.       *)
(*   outbox.ts         retentionExpired, resumeAfterSignIn.               *)
(*                                                                         *)
(* Granularity. Each engine entry point is one atomic step: activate's   *)
(* adopt, its cleanup (with the drain it forks), sessionLost, each notice *)
(* handler, signOut,                                                       *)
(* one drainAll, one periodic tick, one write, one read, one online call. *)
(* Every drop and clamp a sweep makes holds the database's admission lock,*)
(* so no enqueue lands between its read and its drop (the                 *)
(* sweep_without_lock mutant splits them). LocalCache.tla covers the      *)
(* finer interleavings of sign-out's count and drop, the cache commits    *)
(* and in-flight replies; LocalOutbox.tla covers the outbox rules.        *)
(* Not modelled: a fiber whose user changes midway (drainHeld's second    *)
(* mayDrain, a wipe listing a database another fiber then drops), the     *)
(* Account database, other Workspaces and collections.                    *)
(*                                                                         *)
(* Time is counted in days on two clocks: `now` is the device clock the   *)
(* engine reads (it may be set back, MaxBacks times), `real` the elapsed  *)
(* time (a ghost). Retention ends at max(newest createdAt + 7, min(lostAt,*)
(* now) + 3) days (168 h and 72 h). Each user owns one Workspace database *)
(* (cache flag, outbox, lostAt stamp). Writes create contacts: each       *)
(* intent is its own aggregate, so a drain sends every queued intent. The *)
(* origin has one session cookie (a user or none), set by a sign-in and   *)
(* cleared by a sign-out or the server ending the session. Notices are    *)
(* delivered in order per tab (BroadcastChannel); a tab is current when it*)
(* has handled every notice posted to it. A notice handler holds the      *)
(* tab's activation permit, so none runs between adopt and the cleanup.   *)
(* write and guard only wait for an activation in flight (settled) and    *)
(* run after releasing the permit; each is one step here, disabled during *)
(* an activation, so an activation starting inside one is not modelled.   *)
(*                                                                         *)
(* Session notices carry `ep`, an epoch of the origin's session counter   *)
(* (nextEpoch: a localStorage counter bumped under one Web Lock), and each*)
(* tab keeps `sessionAt` (sat): its own adopt and sign-out set it to a    *)
(* fresh epoch (a loss marks no boundary), a notice with ep >= sat sets it*)
(* to ep, and one with ep < sat is ignored. Epochs follow event order and *)
(* never tie; a fresh epoch is one more than the largest still held.      *)
(***************************************************************************)
EXTENDS Naturals, Integers, Sequences, FiniteSets, TLC

CONSTANTS
  Tabs,         \* the tabs of the origin
  Users,        \* the users who sign in on this device
  None,         \* no user (a model value, or "none" in the witness config)
  MaxWrites,    \* intents the tabs queue (ids 1..MaxWrites)
  MaxWriteDay,  \* the last elapsed day on which a tab queues an intent
  MaxDay,       \* the last day of either clock
  MaxSignIns,   \* sign-ins (activate)
  MaxLosses,    \* sessions the server ends (cookie expiry)
  MaxSignOuts,  \* sign-outs
  MaxBacks,     \* device clock set-backs
  Bug           \* "none" in the base; a mutant config names the broken step

RL == 3   \* RETAIN_AFTER_LOSS_MS, 72 h
RN == 7   \* RETAIN_AFTER_NEWEST_MS, 168 h
Ids == 1..MaxWrites

Symmetry == Permutations(Tabs) \cup Permutations(Users)

VARIABLES
  sse,       \* stream scheduler in the push slice
  now,      \* device clock (days)
  real,     \* ghost: elapsed days
  cookie,   \* the origin's session cookie: a user or None
  db,       \* user -> [ex, cache (non-empty), out (intent ids), lost (-1 none)]
  wr,       \* intent -> [u, at (createdAt, device day), rt (ghost: real day),
            \*  sn (ghost: earliest clock reading since queued), st, fate]
  seen,     \* ghost: user -> the earliest of the stamp's and later sweeps' clock readings
  rloss,    \* ghost: user -> the real day of the stamp
  user,     \* tab -> engine.user
  eph,      \* tab -> engine.ephemeral
  paused,   \* tab -> engine.paused
  inbox,    \* tab -> session notices [k, w, e, ep] not yet handled, in order
  sat,      \* tab -> engine.sessionAt, an epoch (0 before any)
  res,      \* user -> monotonic epoch of the user's last stored activation (0 none)
  ended,    \* ghost: users signed out since their last sign-in
  sw,       \* sweep_without_lock only: a sweep between its read and drop
  flags,    \* ghost: violations seen at a step
  cnt,      \* bounded events so far
  acting,   \* tab -> [on, w, e]: an activate between adopt and its cleanup
  hist,     \* ghost history for the witnesses (outside the VIEW; see HistNext)
  act       \* history: <<step, tab, detail, detail>>; a stale Hear adds own/other

vars == <<now, real, cookie, db, wr, seen, rloss, user, eph, paused, inbox, sat, res, ended,
          sw, flags, cnt, acting, hist, act>>
Idle == [on |-> FALSE, w |-> None, e |-> FALSE]

Gone == [ex |-> FALSE, cache |-> FALSE, out |-> {}, lost |-> -1]
NoWrite == [u |-> None, at |-> 0, rt |-> 0, sn |-> 0, st |-> "none", fate |-> "none"]
Max(a, b) == IF a >= b THEN a ELSE b
Min(a, b) == IF a <= b THEN a ELSE b
SetMax(S) == CHOOSE x \in S : \A y \in S : y <= x

StoredUser(t) == IF eph[t] THEN None ELSE user[t]
(* Tab t handled every notice, and no other tab's activation (whose     *)
(* notices go out at its cleanup) is in flight.                           *)
Current(t) == inbox[t] = <<>> /\ \A x \in Tabs \ {t} : ~acting[x].on
Post(t, n) == [x \in Tabs |-> IF x = t THEN inbox[x] ELSE Append(inbox[x], n)]

(* Session epochs (see the header). Held are the epochs a later           *)
(* comparison can still read; only their order matters.                  *)
Held == {sat[t] : t \in Tabs} \cup {res[u] : u \in Users}
        \cup UNION {{inbox[t][j].ep : j \in 1..Len(inbox[t])} : t \in Tabs}
(* The j-th epoch a step takes (j = 0, 1 for two in one step). *)
Epoch(j) == SetMax(Held) + 1 + j
NoEpoch == 0
Notice(k, w, e, ep) == [k |-> k, w |-> w, e |-> e, ep |-> ep]

-----------------------------------------------------------------------------
(* The origin's storage and its ghosts as one record, so composite steps  *)
(* (sessionLost, activate) read as function composition.                  *)

St == [db |-> db, wr |-> wr, seen |-> seen, rloss |-> rloss, flags |-> flags]
SetStore(s) ==
  /\ db' = s.db /\ wr' = s.wr /\ seen' = s.seen /\ rloss' = s.rloss /\ flags' = s.flags

Stamped(s, u) == s.db[u].ex /\ s.db[u].lost # -1
Newest(s, u) == IF s.db[u].out = {} THEN -100 ELSE SetMax({s.wr[i].at : i \in s.db[u].out})
RNewest(s, u) == IF s.db[u].out = {} THEN -100 ELSE SetMax({s.wr[i].rt : i \in s.db[u].out})

(* OutboxReducer.retentionExpired(rows, lostAt, now), on clamped values. *)
RetentionExpired(s, u) == now >= Max(Newest(s, u) + RN, s.db[u].lost + RL)

Fate(s, I, f) == [i \in Ids |-> IF i \in I THEN [s.wr[i] EXCEPT !.fate = f] ELSE s.wr[i]]

(* persistence.drop of the databases of U: they and every intent in them *)
(* leave (fate f).                                                        *)
DropUsers(s, U, f) ==
  [s EXCEPT !.db = [u \in Users |-> IF u \in U THEN Gone ELSE s.db[u]],
            !.wr = Fate(s, UNION {s.db[u].out : u \in U}, f),
            !.seen = [u \in Users |-> IF u \in U THEN -1 ELSE s.seen[u]],
            !.rloss = [u \in Users |-> IF u \in U THEN -1 ELSE s.rloss[u]]]

(* A sweep's drop. It is early when, in elapsed time, neither 3 days      *)
(* passed since the loss nor 7 since the newest intent was queued.        *)
Early(s, u) == real < Max(RNewest(s, u) + RN, s.rloss[u] + RL)
ExpireUsers(s, U) ==
  LET d == DropUsers(s, U, "expired") IN
  IF \E u \in U : Early(s, u) THEN [d EXCEPT !.flags = @ \cup {"early"}] ELSE d

(* sweepScope's clock reading on the stamped databases of K: a stamp or  *)
(* an intent's createdAt ahead of the clock (set back) is clamped to now. *)
Clamp(s, K) ==
  LET I == UNION {s.db[u].out : u \in K} IN
  [s EXCEPT !.db = [u \in Users |->
                     IF u \in K /\ Bug # "no_clamp"
                       THEN [s.db[u] EXCEPT !.lost = Min(@, now)] ELSE s.db[u]],
            !.seen = [u \in Users |-> IF u \in K THEN Min(s.seen[u], now) ELSE s.seen[u]],
            !.wr = [i \in Ids |->
                     IF i \in I
                       THEN [s.wr[i] EXCEPT !.at = IF Bug = "no_clamp_created" THEN @ ELSE Min(@, now),
                                            !.sn = Min(@, now)]
                       ELSE s.wr[i]]]

ExpiredIn(s) == {u \in Users : Stamped(s, u) /\ RetentionExpired(s, u)}

(* sweepExpired over every database on the origin: clamp what stays,     *)
(* then drop what outlived its retention.                                 *)
Sweep(s) ==
  LET c == Clamp(s, {u \in Users : Stamped(s, u)}) IN ExpireUsers(c, ExpiredIn(c))

(* wipeCaches: every cache on the origin. *)
Wipe(s) == [s EXCEPT !.db = [u \in Users |-> [s.db[u] EXCEPT !.cache = FALSE]]]

(* stampLost on the databases of U: lostAt := lostAt ?? now; a later loss *)
(* never moves it.                                                        *)
StampUsers(s, U) ==
  [s EXCEPT
     !.db = [u \in Users |->
              IF ~s.db[u].ex \/ u \notin U THEN s.db[u]
              ELSE IF s.db[u].lost = -1 \/ Bug = "restamp"
                THEN [s.db[u] EXCEPT !.lost = now] ELSE s.db[u]],
     !.seen = [u \in Users |->
                CASE ~s.db[u].ex \/ u \notin U -> s.seen[u]
                  [] s.db[u].lost = -1 -> now
                  [] OTHER -> s.seen[u]],
     !.rloss = [u \in Users |->
                 IF u \in U /\ s.db[u].ex /\ s.db[u].lost = -1 THEN real ELSE s.rloss[u]]]

(* sessionLost's storage work: wipe, stamp, sweep. *)
LostStore(s) ==
  IF Bug = "lost_no_sweep" THEN StampUsers(Wipe(s), Users) ELSE Sweep(StampUsers(Wipe(s), Users))

(* activate's retire: every other user's database, outbox included. The  *)
(* retire_keeps_outbox mutant restores the earlier rule: wipe the cache  *)
(* and keep a non-empty outbox.                                           *)
Retire(s, w) ==
  LET O == {v \in Users \ {w} : s.db[v].ex}
      Keep == IF Bug = "retire_keeps_outbox" THEN {v \in O : s.db[v].out # {}} ELSE {}
      k == [s EXCEPT !.db = [v \in Users |->
                              IF v \in Keep THEN [s.db[v] EXCEPT !.cache = FALSE] ELSE s.db[v]]]
  IN DropUsers(k, O \ Keep, "retired")

(* activate's own databases: ephemeral wipes the cache only; otherwise   *)
(* resume unstamps and requeues what a 401 paused.                        *)
Own(s, w, e) ==
  CASE ~s.db[w].ex -> s
    [] e -> IF Bug = "ephemeral_keeps_cache" THEN s ELSE [s EXCEPT !.db[w].cache = FALSE]
    [] Bug = "resume_keeps_stamp" ->
         [s EXCEPT !.wr = [i \in Ids |-> IF i \in s.db[w].out /\ s.wr[i].st = "signin"
                                           THEN [s.wr[i] EXCEPT !.st = "q"] ELSE s.wr[i]]]
    [] OTHER ->
         [s EXCEPT !.db[w].lost = -1, !.seen[w] = -1, !.rloss[w] = -1,
                   !.wr = [i \in Ids |-> IF i \in s.db[w].out /\ s.wr[i].st = "signin"
                                           THEN [s.wr[i] EXCEPT !.st = "q"] ELSE s.wr[i]]]

-----------------------------------------------------------------------------
(* The drain (drainAll -> drainScope -> drainHeld): every queued intent of *)
(* the tab's stored user, while mayDrain holds.                            *)

Queued(s, u) == {i \in s.db[u].out : s.wr[i].st = "q"}
CanDrain(s, u) == u # None /\ s.db[u].ex /\ Queued(s, u) # {}

(* 2xx confirms each write. Only Read bootstraps the checkpoint here. A   *)
(* drain can update a warm cache but cannot populate an unanchored one.   *)
Drained(s, u) ==
  LET Q == Queued(s, u) IN
  [s EXCEPT !.db[u].out = @ \ Q, !.wr = Fate(s, Q, "drained")]

(* 401 on the oldest: NeedsSignIn, and the drain halts. *)
Unauth(s, u) ==
  LET h == CHOOSE i \in Queued(s, u) : \A j \in Queued(s, u) : i <= j IN
  [s EXCEPT !.wr[h].st = "signin"]

(* Another user's cookie: the server refuses each (403, Blocked). A       *)
(* request from a current tab under another user's cookie is a violation.*)
Refused(s, u, cur) ==
  LET Q == Queued(s, u) IN
  [s EXCEPT !.wr = [i \in Ids |-> IF i \in Q THEN [s.wr[i] EXCEPT !.st = "blocked"] ELSE s.wr[i]],
            !.flags = IF cur THEN @ \cup {"xwire"} ELSE @]

(* Shared-device sign-in clears res. Without a visible stored account,   *)
(* the server still refuses a stale tab under another user's cookie.     *)
PeerStored(u) == \E w \in Users \ {u} : res[w] # NoEpoch
DrainCode(u) == CASE PeerStored(u) -> "held"
                  [] OTHER -> CASE cookie = u -> "ok" [] cookie = None -> "401" [] OTHER -> "403"

(* Tab t drains its stored user u's database; ib is its inbox and sa its *)
(* sessionAt before the drain. A 401 runs sessionLost, whose notice takes *)
(* the step's j-th epoch (lost_marks_boundary also makes it the tab's     *)
(* sessionAt, as before the fix).                                          *)
DrainOn(s, t, u, ib, sa, j) ==
  CASE PeerStored(u) ->
         /\ SetStore(s)
         /\ paused' = [paused EXCEPT ![t] = FALSE]
         /\ inbox' = ib
         /\ sat' = [sat EXCEPT ![t] = sa]
    [] ~PeerStored(u) /\ cookie = u ->
         /\ SetStore(Drained(s, u))
         /\ paused' = [paused EXCEPT ![t] = FALSE]
         /\ inbox' = ib
         /\ sat' = [sat EXCEPT ![t] = sa]
    [] ~PeerStored(u) /\ cookie = None ->
         /\ SetStore(LostStore(Unauth(s, u)))
         /\ paused' = [paused EXCEPT ![t] = TRUE]
         /\ inbox' = [x \in Tabs |-> IF x = t THEN ib[x]
                                     ELSE Append(ib[x], Notice("session", u, FALSE, Epoch(j)))]
         /\ sat' = [sat EXCEPT ![t] = IF Bug = "lost_marks_boundary" THEN Epoch(j) ELSE sa]
    [] OTHER ->
         /\ SetStore(Refused(s, u, ib[t] = <<>> /\ \A x \in Tabs \ {t} : ~acting[x].on))
         /\ paused' = [paused EXCEPT ![t] = FALSE]
         /\ inbox' = ib
         /\ sat' = [sat EXCEPT ![t] = sa]

DrainBy(t, u, ib, sa) == DrainOn(St, t, u, ib, sa, 0)

-----------------------------------------------------------------------------
Init ==
  /\ now = 0 /\ real = 0
  /\ cookie = None
  /\ db = [u \in Users |-> Gone]
  /\ wr = [i \in Ids |-> NoWrite]
  /\ seen = [u \in Users |-> -1]
  /\ rloss = [u \in Users |-> -1]
  /\ user = [t \in Tabs |-> None]
  /\ eph = [t \in Tabs |-> FALSE]
  /\ paused = [t \in Tabs |-> FALSE]
  /\ inbox = [t \in Tabs |-> <<>>]
  /\ sat = [t \in Tabs |-> NoEpoch]
  /\ res = [u \in Users |-> NoEpoch]
  /\ ended = {}
  /\ sw = [pc |-> "idle", us |-> {}]
  /\ flags = {}
  /\ cnt = [signIns |-> 0, losses |-> 0, signOuts |-> 0, backs |-> 0, writes |-> 0]
  /\ acting = [t \in Tabs |-> Idle]
  /\ hist = [heldAgain |-> FALSE, forgot |-> {}, flip |-> FALSE, unstamp |-> FALSE, lostOver |-> {}, waited |-> {}]
  /\ act = <<"Init", "none", "", "">>

(* The shell signs w in on tab t (the cookie is w's) and activate starts *)
(* holding the activation permit: adopt pauses the tab, marks its session *)
(* boundary and takes w (forgetting another user). The notice_without_    *)
(* permit mutant lets notices reach the tab before the cleanup. The       *)
(* sign-in screen shows only while signed out or paused, and two tabs'    *)
(* sign-ins do not overlap within one activation's cleanup.               *)
SignIn(t, w, e) ==
  /\ cnt.signIns < MaxSignIns /\ sw.pc = "idle"
  /\ user[t] = None \/ paused[t]
  /\ \A x \in Tabs : ~acting[x].on
  /\ cookie' = w
  /\ user' = [user EXCEPT ![t] = w]
  /\ eph' = [eph EXCEPT ![t] = e]
  /\ paused' = [paused EXCEPT ![t] = TRUE]
  /\ sat' = [sat EXCEPT ![t] = Epoch(0)]
  /\ res' = IF e THEN [u \in Users |-> NoEpoch]
            ELSE [u \in Users |-> IF u = w THEN Max(res[u], Epoch(0)) ELSE NoEpoch]
  /\ ended' = ended \ {w}
  /\ cnt' = [cnt EXCEPT !.signIns = @ + 1]
  /\ acting' = [acting EXCEPT ![t] = [on |-> TRUE, w |-> w, e |-> e]]
  /\ act' = <<"SignIn", t, w, IF e THEN "ephemeral" ELSE "stored">>
  /\ UNCHANGED <<now, real, db, wr, seen, rloss, inbox, sw, flags>>

(* activate's cleanup on tab t, for the w and e it started with: sweep;   *)
(* notice "activated" with the ephemeral flag; retire the other users'   *)
(* databases; the own databases; unpause; drainAll (of the tab's stored   *)
(* user) unless e. Only under notice_without_permit can a notice heard    *)
(* since adopt have changed the tab's user or flag.                        *)
Activate(t) ==
  /\ acting[t].on /\ sw.pc = "idle"
  /\ LET w == acting[t].w
         e == acting[t].e
         s1 == IF Bug = "activate_no_sweep" THEN St ELSE Sweep(St)
         s2 == Retire(s1, w)
         s3 == Own(s2, w, e)
         on == Notice("activated", w, e, Epoch(0))
         ib == [x \in Tabs |-> IF x = t THEN inbox[x] ELSE Append(inbox[x], on)]
         resumed == Stamped(s2, w) \/ \E i \in s2.db[w].out : s2.wr[i].st = "signin"
         mode == CASE e /\ s2.db[w].cache -> "ephemeral-wiped"
                   [] e -> "ephemeral"
                   [] resumed -> "resumed"
                   [] OTHER -> "stored"
     IN /\ IF ~e /\ user[t] = w /\ ~eph[t] /\ CanDrain(s3, w)
             THEN DrainOn(s3, t, w, ib, sat[t], 1)
             ELSE /\ SetStore(s3)
                  /\ paused' = [paused EXCEPT ![t] = FALSE]
                  /\ inbox' = ib
                  /\ UNCHANGED sat
        /\ res' = IF ~e /\ user[t] = w /\ ~eph[t] /\ CanDrain(s3, w) /\ DrainCode(w) = "401"
                  THEN [u \in Users |-> NoEpoch]
                  ELSE [u \in Users |-> IF u = w THEN res[u] ELSE NoEpoch]
        /\ act' = <<"Activated", t, w, mode>>
  /\ acting' = [acting EXCEPT ![t] = Idle]
  /\ UNCHANGED <<now, real, cookie, user, eph, ended, sw, cnt>>

(* The server ends the session (expiry, revocation). *)
LoseCookie ==
  /\ cookie # None /\ cnt.losses < MaxLosses
  /\ cookie' = None
  /\ cnt' = [cnt EXCEPT !.losses = @ + 1]
  /\ act' = <<"LoseCookie", "server", "", "">>
  /\ UNCHANGED <<now, real, db, wr, seen, rloss, user, eph, paused, inbox, sat, res, ended, sw, flags>>

(* sessionLost on tab t: pause, wipe, stamp, sweep, notice "session". A   *)
(* loss marks no boundary: a sign-out posted before it must still apply.  *)
LostBy(t) ==
  /\ SetStore(LostStore(St))
  /\ paused' = [paused EXCEPT ![t] = TRUE]
  /\ sat' = IF Bug = "lost_marks_boundary" THEN [sat EXCEPT ![t] = Epoch(0)] ELSE sat
  /\ res' = [u \in Users |-> NoEpoch]
  /\ inbox' = IF user[t] # None THEN Post(t, Notice("session", user[t], FALSE, Epoch(0)))
              ELSE inbox

(* The shell reports no session (anonymous boot included). *)
SessionLost(t) ==
  /\ cookie = None /\ ~paused[t] /\ sw.pc = "idle"
  /\ LostBy(t)
  /\ act' = <<"SessionLost", t, "", "">>
  /\ UNCHANGED <<now, real, cookie, user, eph, ended, sw, cnt>>

Unstamped(u) == u # None /\ db[u].ex /\ db[u].lost = -1

(* signOut(mode): drop the stored user's databases (keepUnsynced refuses *)
(* while any intent waits), mark the boundary; an ephemeral session      *)
(* stamps the user's earlier databases instead. Pause, forget the user,   *)
(* notice "signedOut". The shell then clears the cookie. act records      *)
(* "ephemeral-stamped" when that stamp is new.                            *)
SignOut(t, mode) ==
  /\ user[t] # None /\ cnt.signOuts < MaxSignOuts /\ sw.pc = "idle"
  /\ LET su == StoredUser(t)
         scope == IF su # None /\ db[su].ex THEN {su} ELSE {}
     IN /\ mode = "discard" \/ \A x \in scope : db[x].out = {}
        /\ SetStore(IF su = None THEN IF Bug = "ephemeral_signout_no_stamp" THEN St
                                      ELSE StampUsers(St, {user[t]})
                    ELSE DropUsers(St, scope, "discarded"))
  /\ cookie' = None
  /\ user' = [user EXCEPT ![t] = None]
  /\ eph' = [eph EXCEPT ![t] = FALSE]
  /\ paused' = [paused EXCEPT ![t] = TRUE]
  /\ sat' = [sat EXCEPT ![t] = Epoch(0)]
  /\ res' = [u \in Users |-> NoEpoch]
  /\ inbox' = Post(t, Notice("signedOut", user[t], FALSE, Epoch(1)))
  /\ ended' = ended \cup {user[t]}
  /\ cnt' = [cnt EXCEPT !.signOuts = @ + 1]
  /\ act' = <<"SignOut", t, mode,
                CASE StoredUser(t) # None -> "stored"
                  [] Unstamped(user[t]) /\ Bug # "ephemeral_signout_no_stamp" -> "ephemeral-stamped"
                  [] OTHER -> "ephemeral">>
  /\ UNCHANGED <<now, real, sw>>

(* A notice that forgets user u: "forgot-stamped" when it stamps a        *)
(* database of u that had no stamp (one a stale tab queued into).         *)
Forgot(u, stamps) == IF stamps /\ Unstamped(u) THEN "forgot-stamped" ELSE "forgot"

(* onSessionNotice for the oldest session notice, under the tab's         *)
(* activation permit. freshNotice ignores a notice whose epoch is below   *)
(* the tab's sessionAt (ignore_notice_epoch applies it anyway); otherwise *)
(* sessionAt takes the notice's epoch and applyNotice runs.               *)
Hear(t) ==
  /\ inbox[t] # <<>>
  /\ LET n == Head(inbox[t])
         ib == [inbox EXCEPT ![t] = Tail(inbox[t])]
         u == user[t]
         su == IF n.e THEN None ELSE u
         cur == u = None \/ n.ep >= res[u]
         heard == [sat EXCEPT ![t] = n.ep]
         \* onActivated for its own user u: a shared session wipes u's caches
         \* (wipeUserCaches), a stored one resumes u's databases (resumeUser)
         s0 == CASE u = None \/ u # n.w -> St
                 [] n.e -> IF Bug = "ephemeral_notice_no_wipe" THEN St
                           ELSE [St EXCEPT !.db[u].cache = FALSE]
                 [] OTHER -> IF Bug = "activated_no_resume" THEN St ELSE Own(St, u, FALSE)
     IN
     IF n.ep < sat[t] /\ Bug # "ignore_notice_epoch"
     THEN /\ inbox' = ib
          /\ act' = <<"Hear", t, "stale", n.k, IF n.w = u THEN "own" ELSE "other">>
          /\ UNCHANGED <<user, eph, paused, sat, res, db, wr, seen, rloss, flags>>
     ELSE
     CASE n.k = "session" \/ (n.k = "signedOut" /\ Bug = "signedout_as_session") ->
            \* pause: pause, wipe every cache, stamp the user's databases (one
            \* this tab queued into before it heard the loss)
            /\ paused' = [paused EXCEPT ![t] = TRUE]
            /\ SetStore(IF ~cur THEN St
                        ELSE IF u = None \/ Bug = "pause_no_stamp" THEN Wipe(St)
                        ELSE StampUsers(Wipe(St), {u}))
            /\ inbox' = ib
            /\ sat' = heard
            /\ act' = <<"Hear", t,
                        IF cur /\ Unstamped(u) /\ Bug # "pause_no_stamp" THEN "paused-stamped" ELSE "paused",
                        n.k>>
            /\ UNCHANGED <<user, eph, res>>
       [] n.k = "signedOut" ->
            \* onSignedOut: pause, forget the user, wipe, stamp the user's
            \* databases (one this tab queued into since must expire)
            /\ paused' = [paused EXCEPT ![t] = TRUE]
            /\ user' = [user EXCEPT ![t] = None]
            /\ eph' = [eph EXCEPT ![t] = FALSE]
            /\ SetStore(CASE ~cur -> St
                          [] u = None \/ Bug = "signedout_no_stamp" -> Wipe(St)
                          [] Bug = "signedout_drops" ->
                               DropUsers(Wipe(St), {x \in {u} : db[x].ex}, "dropped")
                          [] OTHER -> StampUsers(Wipe(St), {u}))
            /\ inbox' = ib
            /\ sat' = heard
            /\ act' = <<"Hear", t, Forgot(u, cur /\ Bug \notin {"signedout_no_stamp", "signedout_drops"}),
                        n.k>>
            /\ UNCHANGED res
       [] u = None ->
            /\ SetStore(CASE n.e /\ n.ep >= res[n.w] /\ Bug # "ephemeral_notice_no_wipe" ->
                               [St EXCEPT !.db[n.w].cache = FALSE]
                          [] ~n.e /\ n.ep >= res[n.w] /\ res[n.w] > 0 /\ Bug # "activated_no_resume" ->
                               Own(St, n.w, FALSE)
                          [] OTHER -> St)
            /\ inbox' = ib
            /\ sat' = heard
            /\ act' = <<"Hear", t, "ignored", n.k>>
            /\ UNCHANGED <<user, eph, paused, res>>
       [] u = n.w ->
            \* onActivated, same user: adopt the ephemeral flag, wipe the
            \* user's caches (shared) or resume its databases, unpause, drain
            \* unless shared; ignore if no longer live/current
            IF (n.e /\ n.ep < res[u]) \/ (~n.e /\ (res[u] = 0 \/ n.ep < res[u]))
            THEN /\ inbox' = ib
                 /\ sat' = heard
                 /\ act' = <<"Hear", t, "ignored", n.k>>
                 /\ UNCHANGED <<user, eph, paused, res, db, wr, seen, rloss, flags>>
            ELSE /\ eph' = [eph EXCEPT ![t] = n.e]
                 /\ IF CanDrain(s0, su)
                      THEN /\ DrainOn(s0, t, su, ib, n.ep, 0)
                           /\ res' = IF DrainCode(su) = "401" THEN [x \in Users |-> NoEpoch] ELSE res
                      ELSE /\ SetStore(s0)
                           /\ paused' = [paused EXCEPT ![t] = FALSE]
                           /\ inbox' = ib
                           /\ sat' = heard
                           /\ UNCHANGED res
                 /\ act' = <<"Hear", t,
                             CASE CanDrain(s0, su) -> "resumed-" \o DrainCode(su)
                               [] db[u].cache /\ ~s0.db[u].cache -> "resumed-wiped"
                               [] Stamped(St, u) /\ ~Stamped(s0, u) -> "resumed-unstamped"
                               [] OTHER -> "resumed",
                             n.k>>
                 /\ UNCHANGED user
       [] Bug = "activated_keeps_user" ->
            /\ paused' = [paused EXCEPT ![t] = TRUE]
            /\ inbox' = ib
            /\ sat' = heard
            /\ act' = <<"Hear", t, "forgot", n.k>>
            /\ UNCHANGED <<user, eph, res, db, wr, seen, rloss, flags>>
       [] OTHER ->
            \* onActivated, another user: pause, forget the user and stamp its
            \* databases (a stamp, not a drop: one this tab queued into since
            \* the activating tab dropped it must still expire)
            /\ paused' = [paused EXCEPT ![t] = TRUE]
            /\ user' = [user EXCEPT ![t] = None]
            /\ eph' = [eph EXCEPT ![t] = FALSE]
            /\ SetStore(IF ~cur \/ Bug = "activated_no_stamp" THEN St ELSE StampUsers(St, {u}))
            /\ inbox' = ib
            /\ sat' = heard
            /\ act' = <<"Hear", t, Forgot(u, cur /\ Bug # "activated_no_stamp"), n.k>>
            /\ UNCHANGED res
  /\ UNCHANGED <<now, real, cookie, ended, sw, cnt>>

(* A request leaving tab t on behalf of `owner` under another user's      *)
(* cookie, from a tab that handled every notice or that a notice paused   *)
(* (the pause is what stops it before it hears the next notice).          *)
CrossWire(t, owner) == cookie \in Users /\ cookie # owner /\ (Current(t) \/ paused[t])

(* write: no user, or a direct send while paused -> Unauthorized; no     *)
(* stored user (ephemeral) -> sendDirect (a 401 runs sessionLost); else   *)
(* enqueueIntent into the user's database (created if missing), which a  *)
(* paused tab stamps in the same admission (lostAt ?? now).               *)
Write(t) ==
  /\ sw.pc = "idle" \/ Bug = "sweep_without_lock"
  /\ CASE user[t] = None /\ Bug # "write_without_user" ->
            /\ act' = <<"Write", t, "unauthorized", "">>
            /\ UNCHANGED <<db, wr, seen, rloss, flags, paused, inbox, sat, res, cnt>>
       [] user[t] # None /\ StoredUser(t) = None /\ paused[t] /\ Bug # "paused_direct_sends" ->
            /\ act' = <<"Write", t, "unauthorized", "">>
            /\ UNCHANGED <<db, wr, seen, rloss, flags, paused, inbox, sat, res, cnt>>
       [] StoredUser(t) = None /\ cookie = None ->
            /\ LostBy(t)
            /\ act' = <<"Write", t, "direct", "401">>
            /\ UNCHANGED <<cnt>>
       [] StoredUser(t) = None ->
            /\ flags' = IF CrossWire(t, user[t]) THEN flags \cup {"xwire"} ELSE flags
            /\ act' = <<"Write", t, "direct", IF cookie = user[t] THEN "ok" ELSE "403">>
            /\ UNCHANGED <<db, wr, seen, rloss, paused, inbox, sat, res, cnt>>
       [] OTHER ->
            LET u == user[t]
                i == cnt.writes + 1
                q == [St EXCEPT !.db[u].ex = TRUE, !.db[u].out = @ \cup {i},
                                !.wr[i] = [u |-> u, at |-> now, rt |-> real, sn |-> now, st |-> "q",
                                           fate |-> "live"],
                                !.flags = IF u \in ended /\ Current(t) THEN @ \cup {"xstore"} ELSE @]
                stamps == paused[t] /\ Bug # "paused_queue_no_stamp"
            IN
            /\ cnt.writes < MaxWrites /\ real <= MaxWriteDay
            /\ SetStore(IF stamps THEN StampUsers(q, {u}) ELSE q)
            /\ cnt' = [cnt EXCEPT !.writes = @ + 1]
            /\ act' = <<"Write", t, "queued", IF stamps /\ ~(db[u].ex /\ db[u].lost # -1)
                                                THEN "stamped" ELSE "">>
            /\ UNCHANGED <<paused, inbox, sat, res>>
  /\ UNCHANGED <<now, real, cookie, user, eph, ended, sw>>

(* An online-only (non-read) call: guard refuses it without a user or    *)
(* while paused.                                                          *)
OnlineWrite(t) ==
  /\ IF (user[t] = None /\ Bug # "write_without_user") \/ (user[t] # None /\ paused[t])
       THEN /\ act' = <<"OnlineWrite", t, "unauthorized", "">>
            /\ UNCHANGED flags
       ELSE /\ flags' = IF CrossWire(t, user[t]) THEN flags \cup {"xwire"} ELSE flags
            /\ act' = <<"OnlineWrite", t, "sent", "">>
  /\ UNCHANGED <<now, real, cookie, db, wr, seen, rloss, user, eph, paused, inbox, sat, res, ended,
                 sw, cnt>>

(* Bootstrap and read the user's record through workspaceScope (the      *)
(* stored user, not paused) when the server answers (the cookie is the     *)
(* user's); otherwise straight from the server or failed.                  *)
Read(t) ==
  /\ user[t] # None
  /\ LET u == user[t]
         su == IF Bug = "ephemeral_caches" THEN user[t] ELSE StoredUser(t)
         stores == su # None /\ ~paused[t] /\ cookie = u
     IN
     /\ IF stores
          THEN /\ db' = [db EXCEPT ![u].ex = TRUE, ![u].cache = TRUE]
               /\ flags' = flags \cup (IF StoredUser(t) = None THEN {"estore"} ELSE {})
                                 \cup (IF u \in ended /\ Current(t) THEN {"xstore"} ELSE {})
          ELSE UNCHANGED <<db, flags>>
     /\ act' = <<"Read", t, IF stores THEN "cached" ELSE "direct", "">>
  /\ UNCHANGED <<now, real, cookie, wr, seen, rloss, user, eph, paused, inbox, sat, res, ended, sw, cnt>>

(* drainAll on a later pass (tick, a persistence event). *)
DrainSend(t) ==
  /\ ~paused[t] /\ CanDrain(St, StoredUser(t))
  /\ DrainBy(t, StoredUser(t), inbox, sat[t])
  /\ res' = IF DrainCode(StoredUser(t)) = "401" THEN [u \in Users |-> NoEpoch] ELSE res
  /\ act' = <<"DrainSend", t, DrainCode(StoredUser(t)), "">>
  /\ UNCHANGED <<now, real, cookie, user, eph, ended, sw, cnt>>

(* The periodic tick of a paused or user-less tab: sweepExpired. *)
TabTick(t) ==
  /\ paused[t] \/ user[t] = None
  /\ sw.pc = "idle"
  /\ \E u \in Users : Stamped(St, u)
  /\ IF Bug = "sweep_without_lock"
       THEN LET D == ExpiredIn(St) IN
            /\ SetStore(Clamp(St, {u \in Users : Stamped(St, u)} \ D))
            /\ sw' = IF D = {} THEN sw ELSE [pc |-> "drop", us |-> D]
       ELSE /\ SetStore(Sweep(St))
            /\ UNCHANGED sw
  /\ act' = <<"TabTick", t,
              IF \E u \in Users : Stamped(St, u) /\ \E i \in db[u].out : wr[i].at > now
                THEN "clamped" ELSE "", "">>
  /\ UNCHANGED <<now, real, cookie, user, eph, paused, inbox, sat, res, ended, cnt>>

(* sweep_without_lock only: the drop of what the sweep read as expired.  *)
SweepDrop ==
  /\ sw.pc = "drop"
  /\ SetStore(ExpireUsers(St, {u \in sw.us : db[u].ex}))
  /\ sw' = [pc |-> "idle", us |-> {}]
  /\ act' = <<"SweepDrop", "sweep", "", "">>
  /\ UNCHANGED <<now, real, cookie, user, eph, paused, inbox, sat, res, ended, cnt>>

Tick ==
  /\ real < MaxDay
  /\ now' = now + 1 /\ real' = real + 1
  /\ act' = <<"Tick", "clock", "", "">>
  /\ UNCHANGED <<cookie, db, wr, seen, rloss, user, eph, paused, inbox, sat, res, ended, sw, flags, cnt>>

(* The device clock is set back to day d. *)
ClockBack(d) ==
  /\ cnt.backs < MaxBacks /\ d < now
  /\ now' = d
  /\ cnt' = [cnt EXCEPT !.backs = @ + 1]
  /\ act' = <<"ClockBack", "clock", d, "">>
  /\ UNCHANGED <<real, cookie, db, wr, seen, rloss, user, eph, paused, inbox, sat, res, ended, sw, flags>>

(* Witnesses only, each since the tab's last sign-in: forgot, the tabs a  *)
(* notice made forget their user; lostOver, those whose own loss came     *)
(* while a signedOut notice waited for them; waited, those whose          *)
(* activation ended with a notice posted after its adopt still waiting.   *)
(* flip and unstamp: the last notice heard changed the shared-device flag *)
(* of a kept user, or lifted a loss stamp.                                 *)
Lost(a) ==
  \/ a[1] = "SessionLost"
  \/ a[1] \in {"DrainSend", "Hear"} /\ a[3] \in {"401", "resumed-401"}
  \/ a[1] = "Write" /\ a[4] = "401"
HistNext ==
  LET t == act'[2]
      heard == act'[1] = "Hear"
      since(S) == IF act'[1] = "SignIn" THEN S \ {t} ELSE S
  IN hist' =
       [heldAgain |-> cookie = None /\ act = <<"DrainSend", t, "held", "">>
                         /\ act' = <<"DrainSend", t, "held", "">>,
        forgot |-> IF heard /\ user[t] # None /\ user'[t] = None THEN hist.forgot \cup {t}
                   ELSE since(hist.forgot),
        flip |-> IF heard THEN user[t] # None /\ user'[t] = user[t] /\ eph'[t] # eph[t]
                 ELSE hist.flip,
        unstamp |-> heard /\ \E v \in Users : Stamped(St, v) /\ db'[v].ex /\ db'[v].lost = -1,
        lostOver |-> IF Lost(act') /\ t \in Tabs /\ \E j \in 1..Len(inbox[t]) : inbox[t][j].k = "signedOut"
                     THEN hist.lostOver \cup {t} ELSE since(hist.lostOver),
        waited |-> IF act'[1] = "Activated" /\ \E j \in 1..Len(inbox[t]) : inbox[t][j].ep > sat[t]
                   THEN hist.waited \cup {t} ELSE since(hist.waited)]

(* No write, guard or notice runs on a tab during its own activation (see *)
(* the header); notice_without_permit lets notices in.                    *)
Next ==
  /\ \/ \E t \in Tabs :
          \/ ~acting[t].on /\ \E w \in Users, e \in BOOLEAN : SignIn(t, w, e)
          \/ Activate(t)
          \/ (~acting[t].on \/ Bug = "notice_without_permit") /\ Hear(t) /\ UNCHANGED acting
          \/ ~acting[t].on /\ (Write(t) \/ OnlineWrite(t)) /\ UNCHANGED acting
          \/ ~acting[t].on /\ \E mode \in {"keep", "discard"} : SignOut(t, mode)
               /\ UNCHANGED acting
          \/ (SessionLost(t) \/ Read(t) \/ DrainSend(t) \/ TabTick(t)) /\ UNCHANGED acting
     \/ (LoseCookie \/ SweepDrop \/ Tick) /\ UNCHANGED acting
     \/ \E d \in 0..MaxDay : ClockBack(d) /\ UNCHANGED acting
  /\ HistNext

(* In the stream slice one tab holds a request across real session steps.
   A generation change invalidates even a reply for the same stored user.
   A lost cookie is observed by the stream as Unauthorized. *)
StreamState(enabled) ==
  [enabled |-> enabled, owner |-> None, tab |-> None, invalid |-> FALSE, bad |-> FALSE]

OpenStream(t) ==
  /\ sse.owner = None /\ ~paused[t] /\ StoredUser(t) # None /\ user[t] = cookie
  /\ Read(t)
  /\ sse' = [sse EXCEPT !.owner = user[t], !.tab = t]

StreamReply(t) ==
  /\ sse.tab = t
  /\ LET u == sse.owner
         valid == ~sse.invalid /\ ~paused[t] /\ StoredUser(t) = u /\ cookie = u
         commit == valid \/ (Bug = "sse_survives_signout" /\ u \in ended)
     IN /\ db' = IF commit THEN [db EXCEPT ![u].ex = TRUE, ![u].cache = TRUE] ELSE db
        /\ sse' = [StreamState(TRUE) EXCEPT !.bad = commit /\ (~valid \/ ~db[u].ex)]
        /\ act' = <<"StreamReply", t, IF commit THEN "commit" ELSE "drop", "">>
  /\ UNCHANGED <<now, real, cookie, wr, seen, rloss, user, eph, paused, inbox, sat, res,
                 ended, sw, flags, cnt>>

StreamNext ==
  /\ \E t \in Tabs :
       /\ sse.tab = None \/ sse.tab = t
       /\ \/ (OpenStream(t) \/ StreamReply(t)) /\ UNCHANGED acting
          \/ /\ \/ ~acting[t].on /\ \E w \in Users, e \in BOOLEAN : SignIn(t, w, e)
                \/ Activate(t)
                \/ ~acting[t].on /\ (SignOut(t, "discard") \/ SessionLost(t) \/ LoseCookie)
                   /\ UNCHANGED acting
             /\ sse' = [sse EXCEPT !.invalid = sse.owner # None /\ (@ \/ paused'[t])]
  /\ HistNext

PushInit == Init /\ sse = StreamState(TRUE)
PlainInit == Init /\ sse = StreamState(FALSE)
Step == IF sse.enabled THEN StreamNext \/ UNCHANGED <<vars, sse>> ELSE Next /\ UNCHANGED sse
Spec == PlainInit /\ [][Step]_<<vars, sse>>
CombinedSpec == (PlainInit \/ PushInit) /\ [][Step]_<<vars, sse>>
PushSpec == PushInit /\ [][Step]_<<vars, sse>>
PushWitnessSpec == PushSpec
NoSseCommitAfterSessionEnd == ~sse.bad
NotW_PushUnauthorized == ~(sse.owner # None /\ act[1] = "SessionLost")


-----------------------------------------------------------------------------
TypeOK ==
  /\ now \in 0..MaxDay /\ real \in 0..MaxDay /\ now <= real
  /\ cookie \in Users \cup {None}
  /\ \A u \in Users : db[u].out \subseteq Ids /\ (~db[u].ex => db[u] = Gone)
  /\ \A i \in Ids : wr[i].st \in {"none", "q", "signin", "blocked"} /\ wr[i].at <= now + MaxDay
  /\ \A t \in Tabs : \A j \in 1..Len(inbox[t]) :
       inbox[t][j].k \in {"session", "signedOut", "activated"} /\ inbox[t][j].e \in BOOLEAN
       /\ inbox[t][j].ep \in Nat \ {0}
  /\ \A t \in Tabs : sat[t] \in Nat
  /\ \A u \in Users : res[u] \in Nat
  /\ \A t \in Tabs : user[t] \in Users \cup {None} /\ (eph[t] => user[t] # None)
  /\ \A t \in Tabs : acting[t].on \in BOOLEAN /\ (acting[t].on => acting[t].w \in Users)

(* An accepted intent leaves its outbox only by a drain, a discarding    *)
(* sign-out, a sweep past retention or another user's sign-in.            *)
NoSilentLoss ==
  /\ \A i \in Ids : wr[i].fate \in {"none", "live", "drained", "discarded", "expired", "retired"}
  /\ \A i \in Ids : wr[i].fate = "live" => db[wr[i].u].ex /\ i \in db[wr[i].u].out
  /\ \A u \in Users : \A i \in db[u].out : wr[i].fate = "live" /\ wr[i].u = u

(* No sweep drops an intent before its retention ended in elapsed time:  *)
(* 3 days since the loss and 7 since the newest intent was queued.        *)
RetentionFloor == "early" \notin flags

(* In a stamped database neither the loss time nor an intent's createdAt *)
(* is later than the first stamp's clock reading or any sweep's since: a  *)
(* later loss or a clock set back never extends the retention.            *)
LossNotExtended ==
  \A u \in Users : Stamped(St, u) =>
    /\ db[u].lost <= seen[u]
    /\ \A i \in db[u].out : wr[i].at <= wr[i].sn

(* Right after each sweep site (sessionLost, a 401 on a drain or a direct*)
(* write, activate, a paused tab's tick) no stamped database is past its  *)
(* retention.                                                              *)
SweepSite ==
  \/ act[1] \in {"SessionLost", "Activated", "TabTick"}
  \/ act[1] = "DrainSend" /\ act[3] = "401"
  \/ act[1] = "Write" /\ act[4] = "401"
  \/ act[1] = "Hear" /\ act[3] = "resumed-401"
RetentionEnforced ==
  SweepSite => \A u \in Users : ~(Stamped(St, u) /\ RetentionExpired(St, u))

(* Once every tab handled every notice, each database belongs to a user  *)
(* an unpaused (or activating) tab holds, or carries a loss stamp so that *)
(* a sweep drops it. A paused holder does not count: it may never resume.*)
Holds(t, v) == user[t] = v /\ (~paused[t] \/ acting[t].on)
NoOrphanDatabase ==
  (\A t \in Tabs : Current(t)) =>
    \A v \in Users : db[v].ex => (\E t \in Tabs : Holds(t, v)) \/ Stamped(St, v)

(* The original, weaker form: any tab holding the user counts, paused or *)
(* not. A break that leaves a database with no holder at all fails it.   *)
NoUnheldDatabase ==
  (\A t \in Tabs : Current(t)) =>
    \A v \in Users : db[v].ex => (\E t \in Tabs : user[t] = v) \/ Stamped(St, v)

(* Right after an activation for w that still holds w under w's cookie,  *)
(* w's database carries no loss stamp and no intent waits for sign-in.   *)
ResumeReadies ==
  act[1] = "Activated" /\ act[4] \in {"stored", "resumed"} /\ cookie = act[3]
    /\ user[act[2]] = act[3] /\ db[act[3]].ex
    => /\ ~Stamped(St, act[3])
       /\ \A i \in db[act[3]].out : wr[i].st # "signin"

(* Right after a shared-device activation, the user's cache is empty. *)
EphemeralWipesOwnCache ==
  act[1] = "Activated" /\ act[4] \in {"ephemeral", "ephemeral-wiped"} => ~db[act[3]].cache

(* Once every tab handled every notice, no user a shared-device session  *)
(* holds has a cache on the origin.                                       *)
EphemeralLeavesNoCache ==
  (\A t \in Tabs : Current(t)) =>
    \A u \in Users : (\E t \in Tabs : user[t] = u /\ eph[t] /\ ~acting[t].on) => ~db[u].cache

(* Once every tab handled every notice, the cookie's user is held by an  *)
(* unpaused tab: no notice older than a sign-in paused or forgot the      *)
(* session it started.                                                     *)
SessionHeld ==
  (\A t \in Tabs : Current(t)) /\ cookie \in Users =>
    \E t \in Tabs : user[t] = cookie /\ ~paused[t]

(* Once every tab handled every notice, no database of a user an         *)
(* unpaused stored-mode tab holds under that user's cookie carries a loss *)
(* stamp: no notice about an earlier loss stamps the session that         *)
(* replaced it. Such a stamp would start that live outbox's retention,    *)
(* and stamp-once would keep it through the next real loss.               *)
LiveSessionUnstamped ==
  (\A t \in Tabs : Current(t)) =>
    \A t \in Tabs : StoredUser(t) \in Users /\ ~paused[t] /\ cookie = user[t]
                    => ~Stamped(St, user[t])

(* A sign-in leaves no other user's database on the origin. *)
SignInRetiresOthers ==
  act[1] = "Activated" => \A v \in Users \ {act[3]} : ~db[v].ex

(* A tab that handled every notice holds no user other than the cookie's:*)
(* its next send would go out under another account.                     *)
UserMatchesCookie ==
  \A t \in Tabs : Current(t) /\ user[t] # None /\ cookie \in Users => user[t] = cookie

(* No write leaves a tab that handled every notice, or a paused tab,     *)
(* under the cookie of a user other than the tab's.                       *)
NoCrossUserWrite == "xwire" \notin flags

(* No tab that handled every notice writes the database of a user who    *)
(* signed out.                                                            *)
NoStoreAfterSignOut == "xstore" \notin flags

(* A tab without a stored user (signed out, forgotten, ephemeral) writes *)
(* no cache or outbox row.                                                *)
EphemeralStoresNothing == "estore" \notin flags

(* The VIEW leaves out the history (no step reads it) but keeps the value *)
(* of each invariant that reads `act`: a state that violates one never    *)
(* shares a view with a state reached by another step, so TLC checks it.  *)
(* Where they hold, the extra components are constant and add no state.   *)
(* Epochs enter the VIEW by rank among the held ones: two states whose    *)
(* held epochs are in the same order behave alike.                         *)
StepChecks == <<RetentionEnforced, ResumeReadies, EphemeralWipesOwnCache, SignInRetiresOthers>>
Rank(r) == Cardinality({h \in Held : h < r})
RankedInbox == [t \in Tabs |-> [j \in 1..Len(inbox[t]) |-> [inbox[t][j] EXCEPT !.ep = Rank(@)]]]
View == <<sse, now, real, cookie, db, wr, seen, rloss, user, eph, paused, RankedInbox,
          [t \in Tabs |-> Rank(sat[t])], [u \in Users |-> Rank(res[u])], ended, sw, flags, cnt, acting, StepChecks>>

-----------------------------------------------------------------------------
(* Witnesses for the replay (localSession.replay.test.ts): TLC reports the*)
(* shortest path to a state violating NotW_X.                             *)

LiveIn(u) == {i \in Ids : wr[i].fate = "live" /\ wr[i].u = u}

W_StampOnce == act[1] = "SessionLost" /\ \E u \in Users : Stamped(St, u) /\ db[u].lost < now
W_ClampBack == act[1] = "TabTick" /\ act[3] = "clamped"
W_Expired == act[1] = "TabTick" /\ \E i \in Ids : wr[i].fate = "expired"
W_RetireOutbox == act[1] = "Activated" /\ \E i \in Ids : wr[i].fate = "retired"
W_Resume == act[1] = "Activated" /\ act[4] = "resumed" /\ \E i \in Ids : wr[i].fate = "drained"
W_Drain401 == act[1] = "DrainSend" /\ act[3] = "401"
W_ActivatedForgets == act[1] = "Hear" /\ act[3] = "forgot" /\ act[4] = "activated"
W_SignedOutForgets == act[1] = "Hear" /\ act[3] = "forgot" /\ act[4] = "signedOut"
W_SignedOutStamps == act[1] = "Hear" /\ act[3] = "forgot-stamped" /\ act[4] = "signedOut"
W_ActivatedStamps == act[1] = "Hear" /\ act[3] = "forgot-stamped" /\ act[4] = "activated"
W_ForgotRefused ==
  act[1] = "OnlineWrite" /\ act[3] = "unauthorized" /\ act[2] \in hist.forgot /\ cookie \in Users
W_WriteRefused ==
  act[1] = "Write" /\ act[3] = "unauthorized" /\ act[2] \in hist.forgot /\ cookie \in Users
(* A sign-out posted during the tab's activation waits for it, then      *)
(* forgets the user and stamps the database the cleanup just resumed.    *)
W_HeardAfterActivation ==
  act[1] = "Hear" /\ act[3] = "forgot-stamped" /\ act[4] = "signedOut" /\ act[2] \in hist.waited
W_EphemeralWipesCache == act[1] = "Activated" /\ act[4] = "ephemeral-wiped"
W_EphemeralDirect == act[1] = "Write" /\ act[3] = "direct" /\ \E t \in Tabs : eph[t] /\ cookie = user[t]
W_EphemeralKeepsStamp ==
  act[1] = "Activated" /\ act[4] \in {"ephemeral", "ephemeral-wiped"} /\ Stamped(St, act[3])
  /\ db[act[3]].out # {}
W_EphemeralSignOut == act[1] = "SignOut" /\ act[4] = "ephemeral-stamped" /\ \E u \in Users : Stamped(St, u) /\ db[u].out # {}
W_ResumedDrain == act[1] = "Hear" /\ act[3] = "resumed-ok"
W_HeldAgain == hist.heldAgain
W_StaleHeld == act[1] = "DrainSend" /\ act[3] = "held"
W_StaleRefused == act[1] = "DrainSend" /\ act[3] = "403"
W_LostSweeps == act[1] = "SessionLost" /\ \E i \in Ids : wr[i].fate = "expired"
W_PausedDirectRefused == act[1] = "Write" /\ act[3] = "unauthorized" /\ user[act[2]] # None
W_AdoptsFlag == act[1] = "Hear" /\ act[4] = "activated" /\ hist.flip

(* A notice posted before the tab's own sign-in is ignored: the tab keeps *)
(* its user and stays unpaused.                                            *)
StaleKept(k) ==
  act[1] = "Hear" /\ act[3] = "stale" /\ act[4] = k /\ user[act[2]] # None /\ ~paused[act[2]]
W_StaleSession == StaleKept("session")
W_StaleSignedOut == StaleKept("signedOut")
W_StaleActivated == StaleKept("activated") /\ act[5] = "other" /\ cookie = user[act[2]]
(* A sign-out posted before the tab's own loss still forgets the user.   *)
W_SignedOutAfterLoss ==
  act[1] = "Hear" /\ act[4] = "signedOut" /\ act[2] \in hist.lostOver /\ act[2] \in hist.forgot
W_PauseStamps == act[1] = "Hear" /\ act[3] = "paused-stamped"
W_PausedQueueStamps == act[1] = "Write" /\ act[3] = "queued" /\ act[4] = "stamped"
W_EphemeralNoticeWipes == act[1] = "Hear" /\ act[3] = "resumed-wiped"
W_HeardResumes == act[1] = "Hear" /\ act[4] = "activated" /\ hist.unstamp

NotW_StampOnce == ~W_StampOnce
NotW_ClampBack == ~W_ClampBack
NotW_Expired == ~W_Expired
NotW_RetireOutbox == ~W_RetireOutbox
NotW_Resume == ~W_Resume
NotW_Drain401 == ~W_Drain401
NotW_ActivatedForgets == ~W_ActivatedForgets
NotW_SignedOutForgets == ~W_SignedOutForgets
NotW_SignedOutStamps == ~W_SignedOutStamps
NotW_ActivatedStamps == ~W_ActivatedStamps
NotW_ForgotRefused == ~W_ForgotRefused
NotW_WriteRefused == ~W_WriteRefused
NotW_HeardAfterActivation == ~W_HeardAfterActivation
NotW_EphemeralWipesCache == ~W_EphemeralWipesCache
NotW_EphemeralDirect == ~W_EphemeralDirect
NotW_EphemeralKeepsStamp == ~W_EphemeralKeepsStamp
NotW_EphemeralSignOut == ~W_EphemeralSignOut
NotW_ResumedDrain == ~W_ResumedDrain
NotW_HeldAgain == ~W_HeldAgain
NotW_StaleHeld == ~W_StaleHeld
NotW_StaleRefused == ~W_StaleRefused
NotW_LostSweeps == ~W_LostSweeps
NotW_PausedDirectRefused == ~W_PausedDirectRefused
NotW_AdoptsFlag == ~W_AdoptsFlag
NotW_StaleSession == ~W_StaleSession
NotW_StaleSignedOut == ~W_StaleSignedOut
NotW_StaleActivated == ~W_StaleActivated
NotW_SignedOutAfterLoss == ~W_SignedOutAfterLoss
NotW_PauseStamps == ~W_PauseStamps
NotW_PausedQueueStamps == ~W_PausedQueueStamps
NotW_EphemeralNoticeWipes == ~W_EphemeralNoticeWipes
NotW_HeardResumes == ~W_HeardResumes
=============================================================================
