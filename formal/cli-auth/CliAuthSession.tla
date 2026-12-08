--------------------------- MODULE CliAuthSession ---------------------------
(***************************************************************************)
(* The CLI secret-URL sign-in session (apps/server/src/http/groups/        *)
(* cliAuth.ts): one auth.verification row and its apikey, driven by Start, *)
(* competing Approve/Deny decisions and competing polls, each split at its *)
(* row lock (READ COMMITTED, select ... for update), plus the environment: *)
(* deletion of the expired row at any time (the start purge or Better     *)
(* Auth's own verification cleanup), the start reclaim of expired         *)
(* disabled keys, and key deletion by member removal.                      *)
(* Bug = "none" models the code as written:                                *)
(*  - decide and poll read the clock after their last lock, so a call that *)
(*    waited on a lock never acts past expires_at; transactionWithRetry    *)
(*    re-runs the body and so re-reads the clock;                          *)
(*  - Approve inserts the key disabled; only the poll that consumes the    *)
(*    Approved row enables it (update ... where enabled = false), so a key *)
(*    is usable only once a poll has handed it out.                        *)
(* Each other Bug value re-introduces a defect (see the mutant configs).   *)
(***************************************************************************)
EXTENDS Naturals

CONSTANTS TTL, MaxTime, Approves, Denies, Polls, Unauthorized, Bug

ASSUME Bug \in {"none", "clock_before_lock", "poll_clock_before_lock", "no_lock",
                "poll_keeps_row", "approve_any_status", "unauthorized_approve",
                "key_enabled_at_approve", "reclaim_any_key"}
ASSUME Unauthorized \subseteq Approves

Decides == Approves \cup Denies
Procs == Decides \cup Polls
NoOwner == "none"

\* row: the CLI auth.verification row. key: its auth.apikey row (absent, disabled, enabled);
\* the key's expires_at equals the row's until a poll enables it and clears it.
\* revoked: the key was deleted from outside the flow (member removal).
\* minted/mints/denies/deliveries/badApprove are history for the invariants.
\* approvedAt/deliveredAt: the true clock when the last Approve/Approved poll held its lock.
\* snap[p]: a clock read when the request entered the handler, before its transaction.
VARIABLES now, started, expAt, row, key, revoked, minted, mints, denies, deliveries,
          badApprove, approvedAt, deliveredAt, lock, snap, pc, verdict, client

vars == <<now, started, expAt, row, key, revoked, minted, mints, denies, deliveries,
          badApprove, approvedAt, deliveredAt, lock, snap, pc, verdict, client>>

Live(t) == t < expAt
Stored == \E p \in Polls : client[p] = "saved"
DecideClock(d) == IF Bug = "clock_before_lock" THEN snap[d] ELSE now
PollClock(p) == IF Bug \in {"clock_before_lock", "poll_clock_before_lock"} THEN snap[p] ELSE now
LockFree == lock = NoOwner \/ Bug = "no_lock"

Init ==
  /\ now = 0
  /\ started = FALSE
  /\ expAt = 0
  /\ row = "absent"
  /\ key = "absent"
  /\ revoked = FALSE
  /\ minted = FALSE
  /\ mints = 0
  /\ denies = 0
  /\ deliveries = 0
  /\ badApprove = FALSE
  /\ approvedAt = 0
  /\ deliveredAt = 0
  /\ lock = NoOwner
  /\ snap = [p \in Procs |-> 0]
  /\ pc = [p \in Procs |-> "idle"]
  /\ verdict = [p \in Procs |-> "none"]
  /\ client = [p \in Polls |-> "none"]

Tick ==
  /\ now < MaxTime
  /\ now' = now + 1
  /\ UNCHANGED <<started, expAt, row, key, revoked, minted, mints, denies, deliveries,
                 badApprove, approvedAt, deliveredAt, lock, snap, pc, verdict, client>>

\* startHandler: expiresAt = now + TTL, insert a Pending row.
Start ==
  /\ ~started
  /\ started' = TRUE
  /\ expAt' = now + TTL
  /\ row' = "pending"
  /\ UNCHANGED <<now, key, revoked, minted, mints, denies, deliveries, badApprove,
                 approvedAt, deliveredAt, lock, snap, pc, verdict, client>>

\* An expired row is deleted with no regard for its state: by a later Start's purge
\* (for update skip locked) or by Better Auth's verification cleanup, which deletes any
\* expired auth.verification row (a plain delete, so it waits for the lock holder).
Sweep ==
  /\ started
  /\ row # "absent"
  /\ now >= expAt
  /\ lock = NoOwner
  /\ row' = "absent"
  /\ UNCHANGED <<now, started, expAt, key, revoked, minted, mints, denies, deliveries,
                 badApprove, approvedAt, deliveredAt, lock, snap, pc, verdict, client>>

\* A later Start's reclaim: delete disabled keys whose expires_at has passed (skip locked).
Reclaim ==
  /\ IF Bug = "reclaim_any_key" THEN key # "absent" ELSE key = "disabled"
  /\ now >= expAt
  /\ key' = "absent"
  /\ UNCHANGED <<now, started, expAt, row, revoked, minted, mints, denies, deliveries,
                 badApprove, approvedAt, deliveredAt, lock, snap, pc, verdict, client>>

\* Member removal deletes the keys that member created (revokeCredentials).
Revoke ==
  /\ key # "absent"
  /\ key' = "absent"
  /\ revoked' = TRUE
  /\ UNCHANGED <<now, started, expAt, row, minted, mints, denies, deliveries, badApprove,
                 approvedAt, deliveredAt, lock, snap, pc, verdict, client>>

\* The request reaches the handler. Only the stale-clock mutants read the clock here.
Snap(p) ==
  /\ started
  /\ pc[p] = "idle"
  /\ snap' = IF Bug \in {"clock_before_lock", "poll_clock_before_lock"}
             THEN [snap EXCEPT ![p] = now] ELSE snap
  /\ pc' = [pc EXCEPT ![p] = "snapped"]
  /\ UNCHANGED <<now, started, expAt, row, key, revoked, minted, mints, denies, deliveries,
                 badApprove, approvedAt, deliveredAt, lock, verdict, client>>

\* applyDecision up to its last check: lockPendingRow (row lock, Pending), the workspace
\* lock on Approve, liveNow (clock after the lock, expiry), then enter + apiKey.manage.
DecideLock(d) ==
  /\ d \in Decides
  /\ pc[d] = "snapped"
  /\ LockFree
  /\ LET t == DecideClock(d)
         isApprove == d \in Approves
         statusOk == IF isApprove /\ Bug = "approve_any_status"
                     THEN row # "absent"
                     ELSE row = "pending"
         v == IF ~statusOk \/ ~Live(t) THEN "NotFound"
              ELSE IF ~isApprove THEN "Denied"
              ELSE IF d \in Unauthorized /\ Bug # "unauthorized_approve" THEN "Forbidden"
              ELSE "Approved"
     IN
     /\ verdict' = [verdict EXCEPT ![d] = v]
     /\ lock' = IF Bug = "no_lock" THEN lock ELSE d
     /\ approvedAt' = IF v = "Approved" THEN now ELSE approvedAt
  /\ pc' = [pc EXCEPT ![d] = "locked"]
  /\ UNCHANGED <<now, started, expAt, row, key, revoked, minted, mints, denies, deliveries,
                 badApprove, deliveredAt, snap, client>>

\* Deny: update the row to Denied. Approve: insertCliApiKey (disabled, expires_at = the
\* row's), seal, update the row to Approved. NotFound/Forbidden roll back. COMMIT unlocks.
DecideCommit(d) ==
  /\ d \in Decides
  /\ pc[d] = "locked"
  /\ LET v == verdict[d] IN
     /\ row' = IF v = "Approved" THEN "approved"
               ELSE IF v = "Denied" THEN "denied"
               ELSE row
     /\ key' = IF v # "Approved" THEN key
               ELSE IF Bug = "key_enabled_at_approve" THEN "enabled"
               ELSE "disabled"
     /\ minted' = IF v = "Approved" THEN TRUE ELSE minted
     /\ mints' = IF v = "Approved" THEN mints + 1 ELSE mints
     /\ denies' = IF v = "Denied" THEN denies + 1 ELSE denies
     /\ badApprove' = IF v = "Approved" /\ d \in Unauthorized THEN TRUE ELSE badApprove
  /\ lock' = IF lock = d THEN NoOwner ELSE lock
  /\ pc' = [pc EXCEPT ![d] = "done"]
  /\ UNCHANGED <<now, started, expAt, revoked, deliveries, approvedAt, deliveredAt, snap,
                 verdict, client>>

\* consumePollRow: select ... for update, then the clock, then the verdict on the state
\* read under the lock.
PollLock(p) ==
  /\ p \in Polls
  /\ pc[p] = "snapped"
  /\ LockFree
  /\ LET t == PollClock(p)
         v == IF row = "absent" \/ ~Live(t) THEN "Expired"
              ELSE IF row = "pending" THEN "Pending"
              ELSE IF row = "denied" THEN "Denied"
              ELSE "Approved"
     IN
     /\ verdict' = [verdict EXCEPT ![p] = v]
     /\ lock' = IF Bug = "no_lock" THEN lock ELSE p
     /\ deliveredAt' = IF v = "Approved" THEN now ELSE deliveredAt
  /\ pc' = [pc EXCEPT ![p] = "locked"]
  /\ UNCHANGED <<now, started, expAt, row, key, revoked, minted, mints, denies, deliveries,
                 badApprove, approvedAt, snap, client>>

\* Every verdict but Pending deletes the row. Approved unseals, then enables the key
\* (update auth.apikey set enabled = true, expires_at = null where id = keyId and
\* enabled = false returning id); no row back (the key is gone) turns it into Expired.
\* key_enabled_at_approve is the pre-fix poll: no enable step, it always hands the key out.
\* poll_keeps_row keeps the row and drops the enabled = false guard.
PollCommit(p) ==
  /\ p \in Polls
  /\ pc[p] = "locked"
  /\ LET v == verdict[p]
         enables == CASE Bug = "key_enabled_at_approve" -> TRUE
                      [] Bug = "poll_keeps_row" -> key # "absent"
                      [] OTHER -> key = "disabled"
         hands == v = "Approved" /\ enables
         keepRow == v = "Approved" /\ Bug = "poll_keeps_row"
     IN
     /\ row' = IF v = "Pending" \/ keepRow THEN row ELSE "absent"
     /\ key' = IF hands /\ key # "absent" THEN "enabled" ELSE key
     /\ deliveries' = IF hands THEN deliveries + 1 ELSE deliveries
     /\ verdict' = IF v = "Approved" /\ ~hands THEN [verdict EXCEPT ![p] = "Expired"]
                   ELSE verdict
  /\ lock' = IF lock = p THEN NoOwner ELSE lock
  /\ pc' = [pc EXCEPT ![p] = "done"]
  /\ UNCHANGED <<now, started, expAt, revoked, minted, mints, denies, badApprove,
                 approvedAt, deliveredAt, snap, client>>

\* The CLI (login.ts pollOnce, saveCredentials) gets the Approved reply, or the reply is
\* lost after COMMIT. A lost reply was still handed out as far as the server can know.
Receive(p) ==
  /\ p \in Polls
  /\ pc[p] = "done"
  /\ verdict[p] = "Approved"
  /\ client[p] = "none"
  /\ client' = [client EXCEPT ![p] = "saved"]
  /\ UNCHANGED <<now, started, expAt, row, key, revoked, minted, mints, denies, deliveries,
                 badApprove, approvedAt, deliveredAt, lock, snap, pc, verdict>>

Lose(p) ==
  /\ p \in Polls
  /\ pc[p] = "done"
  /\ verdict[p] = "Approved"
  /\ client[p] = "none"
  /\ client' = [client EXCEPT ![p] = "lost"]
  /\ UNCHANGED <<now, started, expAt, row, key, revoked, minted, mints, denies, deliveries,
                 badApprove, approvedAt, deliveredAt, lock, snap, pc, verdict>>

Done ==
  /\ \A p \in Procs : pc[p] = "done"
  /\ UNCHANGED vars

Next ==
  \/ Tick
  \/ Start
  \/ Sweep
  \/ Reclaim
  \/ Revoke
  \/ \E p \in Procs : Snap(p)
  \/ \E d \in Decides : DecideLock(d) \/ DecideCommit(d)
  \/ \E p \in Polls : PollLock(p) \/ PollCommit(p) \/ Receive(p) \/ Lose(p)
  \/ Done

Spec == Init /\ [][Next]_vars

-----------------------------------------------------------------------------
TypeOK ==
  /\ now \in 0..MaxTime
  /\ started \in BOOLEAN
  /\ expAt \in 0..(MaxTime + TTL)
  /\ row \in {"absent", "pending", "denied", "approved"}
  /\ key \in {"absent", "disabled", "enabled"}
  /\ revoked \in BOOLEAN
  /\ minted \in BOOLEAN
  /\ mints \in Nat
  /\ denies \in Nat
  /\ deliveries \in Nat
  /\ badApprove \in BOOLEAN
  /\ approvedAt \in 0..MaxTime
  /\ snap \in [Procs -> 0..MaxTime]
  /\ lock \in Procs \cup {NoOwner}
  /\ pc \in [Procs -> {"idle", "snapped", "locked", "done"}]
  /\ verdict \in [Procs -> {"none", "NotFound", "Forbidden", "Denied", "Approved", "Pending",
                            "Expired"}]
  /\ client \in [Polls -> {"none", "saved", "lost"}]
  /\ deliveredAt \in 0..MaxTime

AtMostOneDelivery == deliveries <= 1
AtMostOneKey == mints <= 1
NoKeyAfterDeny == ~(denies > 0 /\ mints > 0)
ApproveOnlyAuthorized == ~badApprove
NoApproveAfterExpiry == mints > 0 => approvedAt < expAt
NoDeliveryAfterExpiry == deliveries > 0 => deliveredAt < expAt
\* A live Approved row still has its key unless member removal deleted it.
ApprovedHasKey == (row = "approved" /\ Live(now)) => (key # "absent" \/ revoked)
DeliveredHasKey == deliveries > 0 => minted
\* Only a poll's hand-out makes a key usable (a lost reply counts as handed out).
NoLiveUndeliveredKey == key = "enabled" => deliveries > 0
\* Cleanup never deletes a key a poll handed out; only member removal does.
DeliveredKeyLive == deliveries > 0 => (key = "enabled" \/ revoked)

\* Reachability probe, not in the manifest: run with CliAuthSession_probe_happy.cfg and
\* expect a violation (the happy path is reachable).
NoHappyPath == ~(deliveries > 0 /\ Stored)

=============================================================================
