----------------------------- MODULE AlertFanout -----------------------------
(***************************************************************************)
(* Member Alerts outbox (ADR-0009, core-ports J1-J3), at sync commit       *)
(* b623cd4.                                                                *)
(*                                                                         *)
(* Host transactions emit one logical alert (one dedupe key) into         *)
(* alert_events; AlertFanoutWorkflow fans it out to inbox rows and email   *)
(* or push delivery rows; NotificationDispatchWorkflow claims (J3 re-check)*)
(* and                                                                     *)
(* sends each delivery; OutboxReconcile restarts stale events and          *)
(* deliveries (J1a). Each workflow is keyed by its row id, so a start for  *)
(* a live execution attaches to it (one execution slot per row). Every     *)
(* action is one transaction or one external call of the real code.       *)
(*                                                                         *)
(* Paths are under packages/core/src/modules/notifications/:              *)
(*   emit.ts   insertEvent 55 (ON CONFLICT dedupe), afterCommit start 71   *)
(*   steps.ts  fanout 133 (status guard 143, restart queued 147-150),      *)
(*             insertNotification 95, insertDelivery 112, ineligible 157,  *)
(*             claim 187 (sending re-check 197), dispatch 221, giveUp 276, *)
(*             reconcileStaleAlerts 307                                    *)
(*   repo.ts   insertNotification 213 (unique (user_id, alert_event_id))   *)
(* apps/server/src/runtime/workflows.ts: claim, dispatch retried while    *)
(* NotificationRetry, then give-up.                                        *)
(*                                                                         *)
(* Push (ADR-0010): a key's delivery may target a push device. `device`   *)
(* is that device's non-revoked state, part of the J3 re-check            *)
(* (steps.ts deviceIneligible); a "token_invalid" provider outcome revokes *)
(* it and fails the row without retry (steps.ts sendPush, dispatch). Email *)
(* never reports it; allowing it on every key over-approximates.           *)
(*                                                                         *)
(* Quiet hours (ADR-0011): fan-out may write a delivery as "deferred"   *)
(* (steps.ts queuedDelivery, quietUntil); FanoutHook starts only queued   *)
(* rows, claim leaves a deferred row untouched, OutboxReconcile never     *)
(* reads it (repo.ts findStaleDeliveries), and releaseDeferred moves the  *)
(* due rows to queued in one transaction and starts their dispatch after  *)
(* commit. No clock: whether a fan-out lands in a quiet window is a free  *)
(* choice, and release may fire at any time: it stands for the release    *)
(* wake fan-out requests after commit (NotificationTimers.release at the  *)
(* window end) and for housekeeping's daily pass, which recovers a lost   *)
(* wake.                                                                  *)
(*                                                                         *)
(* The base config describes the code at b623cd4; each mutant config      *)
(* flips flags to show that a property can fail.                           *)
(***************************************************************************)
EXTENDS Naturals, FiniteSets

CONSTANTS
  Hosts,        \* host transactions emitting the same dedupe key; event id = host
  Users,        \* Members the topic targets at the start
  MaxCrashes,   \* process deaths (host before its hook, fan-out, dispatch)
  MaxDupes,     \* extra (duplicate or stale) workflow starts
  MaxSmtpFail,  \* provider failures (not accepted, unknown, rejected)
  MaxAttempts,  \* dispatch attempts per execution before give-up
  MaxChurn,     \* membership removals, role changes and user deletions
  \* guards of the real code (TRUE = present at b623cd4)
  EventDedupe,       \* repo.insertEvent ON CONFLICT (workspace_id, dedupe_key)
  StartAfterCommit,  \* emit.ts:71 store.afterCommit(jobs.startFanout)
  FanoutStatusGuard, \* steps.ts:143 only pending|fanning_out fans out
  UniqueUserEvent,   \* notifications(user_id, alert_event_id) unique
  ClaimRecheck,      \* steps.ts:157 J3 re-check of a queued row
  SendingRecheck,    \* steps.ts:197 a sending row is re-checked too
  AlertReconcile,    \* steps.ts:307 reconcileStaleAlerts (J1a)
  TokenRevoke,       \* steps.ts dispatch: token_invalid revokes the device, no retry
  QuietHours,         \* fan-out may defer rows (FALSE: no recipient has quiet hours)
  ClaimSkipsDeferred, \* steps.ts claim: a deferred row is returned untouched
  ReleaseStart        \* steps.ts releaseDeferred: afterCommit(jobs.startDispatch)

Keys == Hosts \X Users
Live == {"claim", "send", "record", "giveup"}
Terminal == {"sent", "failed", "skipped"}
\* outcome_unknown hides whether the provider took the message.
Outcomes == {"ok", "not_accepted", "unknown_sent", "unknown_lost", "rejected", "token_invalid"}

VARIABLES
  hpc,       \* hpc[h]: host transaction "idle" | "open" | "hook" | "done"
  ev,        \* ev[h]: alert_events row "none" | "tentative" | "pending" | "fanned_out"
  fstarted,  \* events an AlertFanoutWorkflow start was issued for (ghost)
  fpc,       \* fan-out execution of h: "none" | "run" | "hook" | "done" | "dead"
  inbox,     \* inbox[k]: notifications rows for (event, user)
  d,         \* d[k]: notification_deliveries.status, "none" before insert
  dpc,       \* dispatch execution of k: "none" | Live | "done" | "dead"
  dout,      \* outcome of k's in-flight provider call
  dtry,      \* failed dispatch attempts of k's live execution
  okClaim,   \* the last claim of k's execution found the recipient eligible (ghost)
  badCalls,  \* provider calls made after a claim that found the recipient ineligible
  mails,     \* messages the provider accepted for k (duplicates allowed)
  dead,      \* dead[u]: dispatch recorded u's push token as invalid (ghost)
  deadCalls, \* provider calls to a token already reported invalid
  member, targeted, exists,  \* live membership, targeted role, non-deleted user
  device,    \* the target push device is the user's and not revoked
  crashes, dupes, smtpFails, churn,
  rpc,       \* releaseDeferred run: "idle" | "hook" (committed, starts pending)
  rel,       \* keys the pending release hook starts
  deferred,  \* keys ever written as deferred (ghost)
  released   \* keys a committed release moved to queued (ghost)

hostVars == <<hpc, ev, fstarted>>
fanVars == <<fpc, inbox>>
delVars == <<d, dpc, dout, dtry, okClaim, badCalls, mails, dead, deadCalls>>
envVars == <<member, targeted, exists, device>>
budgets == <<crashes, dupes, smtpFails, churn>>
relVars == <<rpc, rel, deferred, released>>
vars == <<hostVars, fanVars, delVars, envVars, budgets, relVars>>

Eligible(u) == member[u] /\ targeted[u] /\ exists[u] /\ device[u]
Committed(h) == ev[h] \in {"pending", "fanned_out"}

TypeOK ==
  /\ hpc \in [Hosts -> {"idle", "open", "hook", "done"}]
  /\ ev \in [Hosts -> {"none", "tentative", "pending", "fanned_out"}]
  /\ fstarted \subseteq Hosts
  /\ fpc \in [Hosts -> {"none", "run", "hook", "done", "dead"}]
  /\ inbox \in [Keys -> Nat]
  /\ d \in [Keys -> {"none", "deferred", "queued", "sending"} \cup Terminal]
  /\ rpc \in {"idle", "hook"} /\ rel \subseteq Keys
  /\ deferred \subseteq Keys /\ released \subseteq Keys
  /\ dpc \in [Keys -> {"none", "done", "dead"} \cup Live]
  /\ dout \in [Keys -> {"none"} \cup Outcomes]
  /\ dtry \in [Keys -> Nat]
  /\ okClaim \in [Keys -> BOOLEAN]
  /\ badCalls \in Nat
  /\ mails \in [Keys -> Nat]
  /\ member \in [Users -> BOOLEAN] /\ targeted \in [Users -> BOOLEAN]
  /\ exists \in [Users -> BOOLEAN] /\ device \in [Users -> BOOLEAN]
  /\ dead \in [Users -> BOOLEAN] /\ deadCalls \in Nat

Init ==
  /\ hpc = [h \in Hosts |-> "idle"]
  /\ ev = [h \in Hosts |-> "none"]
  /\ fstarted = {}
  /\ fpc = [h \in Hosts |-> "none"]
  /\ inbox = [k \in Keys |-> 0]
  /\ d = [k \in Keys |-> "none"]
  /\ dpc = [k \in Keys |-> "none"]
  /\ dout = [k \in Keys |-> "none"]
  /\ dtry = [k \in Keys |-> 0]
  /\ okClaim = [k \in Keys |-> FALSE]
  /\ badCalls = 0
  /\ mails = [k \in Keys |-> 0]
  /\ member = [u \in Users |-> TRUE]
  /\ targeted = [u \in Users |-> TRUE]
  /\ exists = [u \in Users |-> TRUE]
  /\ device = [u \in Users |-> TRUE]
  /\ dead = [u \in Users |-> FALSE] /\ deadCalls = 0
  /\ crashes = 0 /\ dupes = 0 /\ smtpFails = 0 /\ churn = 0
  /\ rpc = "idle" /\ rel = {} /\ deferred = {} /\ released = {}

\* jobs.startFanout keyed by the event id: attaches to a live execution.
StartFanout(h) ==
  /\ fstarted' = fstarted \cup {h}
  /\ fpc' = [fpc EXCEPT ![h] = IF @ \in {"run", "hook"} THEN @ ELSE "run"]

\* jobs.startDispatch for every key in S, keyed by the delivery id.
StartDispatch(S) ==
  /\ dpc' = [k \in Keys |-> IF k \in S /\ dpc[k] \notin Live THEN "claim" ELSE dpc[k]]
  /\ dtry' = [k \in Keys |-> IF k \in S /\ dpc[k] \notin Live THEN 0 ELSE dtry[k]]

(***************************************************************************)
(* Host transaction calling Alerts.emit (emit.ts). Transactions are        *)
(* serialized (memory store; the unique index serializes Postgres).        *)
(***************************************************************************)
HostEmit(h) ==
  /\ hpc[h] = "idle" /\ \A k \in Hosts : hpc[k] # "open"
  /\ hpc' = [hpc EXCEPT ![h] = "open"]
  /\ LET insert == ~(EventDedupe /\ \E k \in Hosts : ev[k] # "none")
     IN /\ ev' = IF insert THEN [ev EXCEPT ![h] = "tentative"] ELSE ev
        \* Mutant: start inside the transaction instead of afterCommit.
        /\ IF insert /\ ~StartAfterCommit THEN StartFanout(h)
           ELSE UNCHANGED <<fstarted, fpc>>
  /\ UNCHANGED relVars /\ UNCHANGED <<inbox, delVars, envVars, budgets>>

HostCommit(h) ==
  /\ hpc[h] = "open"
  /\ hpc' = [hpc EXCEPT ![h] = "hook"]
  /\ ev' = [ev EXCEPT ![h] = IF @ = "tentative" THEN "pending" ELSE @]
  /\ UNCHANGED relVars /\ UNCHANGED <<fstarted, fanVars, delVars, envVars, budgets>>

\* The host's transaction rolls back: no event, and its afterCommit is dropped.
HostRollback(h) ==
  /\ hpc[h] = "open"
  /\ hpc' = [hpc EXCEPT ![h] = "done"]
  /\ ev' = [ev EXCEPT ![h] = "none"]
  /\ UNCHANGED relVars /\ UNCHANGED <<fstarted, fanVars, delVars, envVars, budgets>>

\* The afterCommit hook after the outermost commit.
HostHook(h) ==
  /\ hpc[h] = "hook"
  /\ hpc' = [hpc EXCEPT ![h] = "done"]
  /\ IF StartAfterCommit /\ ev[h] = "pending" THEN StartFanout(h)
     ELSE UNCHANGED <<fstarted, fpc>>
  /\ UNCHANGED relVars /\ UNCHANGED <<ev, inbox, delVars, envVars, budgets>>

\* The host process dies between commit and its hook: the start is lost.
HostCrash(h) ==
  /\ hpc[h] = "hook" /\ crashes < MaxCrashes
  /\ hpc' = [hpc EXCEPT ![h] = "done"] /\ crashes' = crashes + 1
  /\ UNCHANGED relVars /\ UNCHANGED <<ev, fstarted, fanVars, delVars, envVars, dupes, smtpFails, churn>>

(***************************************************************************)
(* AlertFanoutWorkflow (steps.ts:133): one transaction locks the event,    *)
(* fans out a pending one to the Members the topic targets now, and       *)
(* registers afterCommit starts for every queued delivery of the event.   *)
(***************************************************************************)
FanoutRun(h) ==
  /\ fpc[h] = "run"
  /\ IF ~Committed(h)
       \* lockEvent finds no committed row: the activity fails, nothing written.
       THEN /\ fpc' = [fpc EXCEPT ![h] = "done"]
            /\ UNCHANGED <<ev, inbox, d, deferred>>
       ELSE
         LET fan == ev[h] = "pending" \/ ~FanoutStatusGuard
             to == {u \in Users : fan /\ Eligible(u)}
             new == {k \in Keys : k[1] = h /\ k[2] \in to /\ d[k] = "none"}
         \* quiet: the fan-out time is inside the recipients' quiet window (a non-critical
         \* topic); the row is written deferred with deliverAfter = the window end.
         IN \E quiet \in IF QuietHours THEN BOOLEAN ELSE {FALSE} :
            /\ deferred' = IF quiet THEN deferred \cup new ELSE deferred
            /\ inbox' = [k \in Keys |->
                  IF k[1] = h /\ k[2] \in to /\ ~(UniqueUserEvent /\ inbox[k] > 0)
                  THEN inbox[k] + 1 ELSE inbox[k]]
            \* notification_deliveries(notification_id, channel) is unique.
            /\ d' = [k \in Keys |->
                  IF k \in new THEN (IF quiet THEN "deferred" ELSE "queued") ELSE d[k]]
            /\ ev' = [ev EXCEPT ![h] = "fanned_out"]
            /\ fpc' = [fpc EXCEPT ![h] = "hook"]
  /\ UNCHANGED <<rpc, rel, released>> /\ UNCHANGED <<hpc, fstarted, dpc, dout, dtry, okClaim, badCalls, mails, dead, deadCalls,
                 envVars, budgets>>

FanoutHook(h) ==
  /\ fpc[h] = "hook"
  /\ fpc' = [fpc EXCEPT ![h] = "done"]
  /\ StartDispatch({k \in Keys : k[1] = h /\ d[k] = "queued"})
  /\ UNCHANGED relVars /\ UNCHANGED <<hostVars, inbox, d, dout, okClaim, badCalls, mails, dead, deadCalls, envVars, budgets>>

FanoutCrash(h) ==
  /\ fpc[h] \in {"run", "hook"} /\ crashes < MaxCrashes
  /\ fpc' = [fpc EXCEPT ![h] = "dead"] /\ crashes' = crashes + 1
  /\ UNCHANGED relVars /\ UNCHANGED <<hostVars, inbox, delVars, envVars, dupes, smtpFails, churn>>

(***************************************************************************)
(* NotificationDispatchWorkflow: claim, dispatch (retried), give-up.       *)
(***************************************************************************)
Claim(k) ==
  /\ dpc[k] = "claim"
  /\ LET s == d[k]
         ok == Eligible(k[2])
         recheck == ClaimRecheck /\ (s = "queued" \/ SendingRecheck)
         untouched == s \in Terminal \/ (s = "deferred" /\ ClaimSkipsDeferred)
     IN IF untouched
          THEN /\ dpc' = [dpc EXCEPT ![k] = "done"]
               /\ UNCHANGED <<d, okClaim>>
        ELSE IF recheck /\ ~ok
          THEN /\ d' = [d EXCEPT ![k] = "skipped"]
               /\ dpc' = [dpc EXCEPT ![k] = "done"]
               /\ UNCHANGED okClaim
        ELSE /\ d' = [d EXCEPT ![k] = "sending"]
             /\ dpc' = [dpc EXCEPT ![k] = "send"]
             /\ okClaim' = [okClaim EXCEPT ![k] = ok]
  /\ UNCHANGED relVars /\ UNCHANGED <<hostVars, fanVars, dout, dtry, badCalls, mails, dead, deadCalls, envVars, budgets>>

\* dispatch reads the row outside a transaction and calls the provider.
Send(k, out) ==
  /\ dpc[k] = "send"
  /\ IF d[k] # "sending"
       THEN /\ dpc' = [dpc EXCEPT ![k] = "done"]
            /\ UNCHANGED <<dout, badCalls, mails, dead, deadCalls, smtpFails>>
       ELSE /\ out = "ok" \/ smtpFails < MaxSmtpFail
            /\ smtpFails' = IF out = "ok" THEN smtpFails ELSE smtpFails + 1
            /\ dout' = [dout EXCEPT ![k] = out]
            /\ dpc' = [dpc EXCEPT ![k] = "record"]
            /\ badCalls' = IF okClaim[k] THEN badCalls ELSE badCalls + 1
            /\ mails' = [mails EXCEPT ![k] = IF out \in {"ok", "unknown_sent"} THEN @ + 1 ELSE @]
            /\ deadCalls' = IF dead[k[2]] THEN deadCalls + 1 ELSE deadCalls
  /\ UNCHANGED relVars /\ UNCHANGED <<hostVars, fanVars, d, dtry, okClaim, dead, envVars, crashes, dupes, churn>>

\* The record transaction of dispatch, and the workflow's retry decision.
Record(k) ==
  /\ dpc[k] = "record"
  /\ LET out == dout[k]
         revoke == out = "token_invalid" /\ TokenRevoke
         retry == out \in {"not_accepted", "unknown_sent", "unknown_lost"}
                  \/ (out = "token_invalid" /\ ~TokenRevoke)
     IN /\ d' = [d EXCEPT ![k] =
              IF out = "ok" THEN "sent"
              ELSE IF (out = "rejected" \/ revoke) /\ @ = "sending" THEN "failed" ELSE @]
        \* The revoke shares the record transaction (PushDevicesRepo.revoke).
        /\ device' = IF revoke THEN [device EXCEPT ![k[2]] = FALSE] ELSE device
        /\ dead' = [dead EXCEPT ![k[2]] = @ \/ out = "token_invalid"]
        /\ IF retry /\ d[k] = "sending"
             THEN IF dtry[k] + 1 < MaxAttempts
                    THEN /\ dpc' = [dpc EXCEPT ![k] = "send"]
                         /\ dtry' = [dtry EXCEPT ![k] = @ + 1]
                    ELSE /\ dpc' = [dpc EXCEPT ![k] = "giveup"]
                         /\ UNCHANGED dtry
             ELSE /\ dpc' = [dpc EXCEPT ![k] = "done"]
                  /\ UNCHANGED dtry
        /\ dout' = [dout EXCEPT ![k] = "none"]
  /\ UNCHANGED relVars /\ UNCHANGED <<hostVars, fanVars, okClaim, badCalls, mails, deadCalls,
                 member, targeted, exists, budgets>>

GiveUp(k) ==
  /\ dpc[k] = "giveup"
  /\ d' = [d EXCEPT ![k] = IF @ = "sending" THEN "failed" ELSE @]
  /\ dpc' = [dpc EXCEPT ![k] = "done"]
  /\ UNCHANGED relVars /\ UNCHANGED <<hostVars, fanVars, dout, dtry, okClaim, badCalls, mails, dead, deadCalls, envVars, budgets>>

DispatchCrash(k) ==
  /\ dpc[k] \in Live /\ crashes < MaxCrashes
  /\ dpc' = [dpc EXCEPT ![k] = "dead"] /\ dout' = [dout EXCEPT ![k] = "none"]
  /\ crashes' = crashes + 1
  /\ UNCHANGED relVars /\ UNCHANGED <<hostVars, fanVars, d, dtry, okClaim, badCalls, mails, dead, deadCalls, envVars,
                 dupes, smtpFails, churn>>

(***************************************************************************)
(* OutboxReconcile (reconcileStaleAlerts, J1a). No clock: staleness only   *)
(* delays it, so it may fire once the row's execution is not live.         *)
(***************************************************************************)
ReconcileEvent(h) ==
  /\ AlertReconcile /\ ev[h] = "pending" /\ fpc[h] \notin {"run", "hook"}
  /\ StartFanout(h)
  /\ UNCHANGED relVars /\ UNCHANGED <<hpc, ev, inbox, delVars, envVars, budgets>>

ReconcileDelivery(k) ==
  /\ AlertReconcile /\ d[k] \in {"queued", "sending"} /\ dpc[k] \notin Live
  /\ StartDispatch({k})
  /\ UNCHANGED relVars /\ UNCHANGED <<hostVars, fanVars, d, dout, okClaim, badCalls, mails, dead, deadCalls, envVars, budgets>>

\* A duplicate or stale start (a retried activity, a late reconcile pass).
DupFanout(h) ==
  /\ dupes < MaxDupes /\ Committed(h) /\ fpc[h] \notin {"run", "hook"}
  /\ StartFanout(h) /\ dupes' = dupes + 1
  /\ UNCHANGED relVars /\ UNCHANGED <<hpc, ev, inbox, delVars, envVars, crashes, smtpFails, churn>>

DupDispatch(k) ==
  /\ dupes < MaxDupes /\ d[k] # "none" /\ dpc[k] \notin Live
  /\ StartDispatch({k}) /\ dupes' = dupes + 1
  /\ UNCHANGED relVars /\ UNCHANGED <<hostVars, fanVars, d, dout, okClaim, badCalls, mails, dead, deadCalls, envVars,
                 crashes, smtpFails, churn>>

\* Membership removal, a role the topic does not target, account deletion,
\* the user revoking the push device.
Churn(u) ==
  /\ churn < MaxChurn /\ Eligible(u) /\ churn' = churn + 1
  /\ \/ member' = [member EXCEPT ![u] = FALSE] /\ UNCHANGED <<targeted, exists, device>>
     \/ targeted' = [targeted EXCEPT ![u] = FALSE] /\ UNCHANGED <<member, exists, device>>
     \/ exists' = [exists EXCEPT ![u] = FALSE] /\ UNCHANGED <<member, targeted, device>>
     \/ device' = [device EXCEPT ![u] = FALSE] /\ UNCHANGED <<member, targeted, exists>>
  /\ UNCHANGED relVars /\ UNCHANGED <<hostVars, fanVars, delVars, crashes, dupes, smtpFails>>

(***************************************************************************)
(* releaseDeferred (steps.ts; the release wake or daily housekeeping):    *)
(* one transaction locks each due deferred row, re-checks it is still     *)
(* deferred, writes queued, and registers afterCommit(startDispatch). No  *)
(* clock: every deferred row counts as due once a release runs.           *)
(***************************************************************************)
Release ==
  /\ rpc = "idle"
  /\ LET due == {k \in Keys : d[k] = "deferred"}
     IN /\ due # {}
        /\ d' = [k \in Keys |-> IF k \in due THEN "queued" ELSE d[k]]
        /\ released' = released \cup due
        /\ rel' = IF ReleaseStart THEN due ELSE {}
        /\ rpc' = "hook"
  /\ UNCHANGED <<hostVars, fanVars, dpc, dout, dtry, okClaim, badCalls, mails, dead, deadCalls,
                 envVars, budgets, deferred>>

ReleaseHook ==
  /\ rpc = "hook"
  /\ StartDispatch(rel)
  /\ rpc' = "idle" /\ rel' = {}
  /\ UNCHANGED <<hostVars, fanVars, d, dout, okClaim, badCalls, mails, dead, deadCalls,
                 envVars, budgets, deferred, released>>

\* The sweep process dies between commit and its hook: the starts are lost.
ReleaseCrash ==
  /\ rpc = "hook" /\ crashes < MaxCrashes
  /\ rpc' = "idle" /\ rel' = {} /\ crashes' = crashes + 1
  /\ UNCHANGED <<hostVars, fanVars, delVars, envVars, dupes, smtpFails, churn,
                 deferred, released>>

\* Nothing runs: lets a stuck state stutter, so a lost alert shows as a
\* liveness violation rather than a deadlock.
Quiet ==
  /\ \A h \in Hosts : hpc[h] \in {"idle", "done"} /\ fpc[h] \notin {"run", "hook"}
  /\ \A k \in Keys : dpc[k] \notin Live
  /\ rpc = "idle"
  /\ UNCHANGED vars

FanoutStep(h) == FanoutRun(h) \/ FanoutHook(h)
DispatchStep(k) == Claim(k) \/ Record(k) \/ GiveUp(k) \/ \E out \in Outcomes : Send(k, out)

Next ==
  \/ \E h \in Hosts :
       \/ HostEmit(h) \/ HostCommit(h) \/ HostRollback(h) \/ HostHook(h) \/ HostCrash(h)
       \/ FanoutStep(h) \/ FanoutCrash(h) \/ ReconcileEvent(h) \/ DupFanout(h)
  \/ \E k \in Keys :
       DispatchStep(k) \/ DispatchCrash(k) \/ ReconcileDelivery(k) \/ DupDispatch(k)
  \/ \E u \in Users : Churn(u)
  \/ Release \/ ReleaseHook \/ ReleaseCrash
  \/ Quiet

\* Fairness per component that runs on its own in production: each open
\* host transaction ends, each hook, each workflow execution, and the
\* OutboxReconcile cron. Emits, crashes, duplicates, provider failures and
\* churn get none (and are bounded).
Fairness ==
  /\ \A h \in Hosts :
       /\ WF_vars(HostCommit(h) \/ HostRollback(h)) /\ WF_vars(HostHook(h))
       /\ WF_vars(FanoutStep(h)) /\ WF_vars(ReconcileEvent(h))
  /\ \A k \in Keys : WF_vars(DispatchStep(k)) /\ WF_vars(ReconcileDelivery(k))
  /\ WF_vars(Release) /\ WF_vars(ReleaseHook)

Spec == Init /\ [][Next]_vars /\ Fairness

-----------------------------------------------------------------------------
(* Safety *)

\* One alert_events row per (workspace, dedupe key).
OneEventPerDedupeKey == Cardinality({h \in Hosts : ev[h] # "none"}) <= 1

\* At most one inbox row per user per event, under retried and duplicate fan-out.
OneInboxRowPerUserDedupe == \A k \in Keys : inbox[k] <= 1

\* A fan-out start is only ever issued for a committed event that stays committed.
StartedOnlyCommitted == \A h \in fstarted : Committed(h)

\* Every provider call follows, in its execution, a claim (J3 re-check) that
\* found the recipient a live Member in a targeted role with an existing
\* account. Churn between that claim and the call is not checked (see manifest).
NoDeliveryToIneligible == badCalls = 0

\* A delivery is marked sent only after the provider accepted it.
SentImpliesAccepted == \A k \in Keys : d[k] = "sent" => mails[k] >= 1

\* Once dispatch has recorded a token as invalid, it gets no further push
\* (ADR-0010). A crash between the provider's answer and that record may
\* repeat the call (at-least-once, like email); the provider refuses it again.
NoCallToDeadToken == deadCalls = 0

\* A deferred row gets no claim, no provider call and no send before a
\* committed release moved it to queued (ADR-0011 quiet hours).
DeferredNotSentEarly ==
  \A k \in deferred \ released : d[k] = "deferred" /\ mails[k] = 0 /\ dpc[k] \notin {"send", "record"}

(* Liveness, under Fairness and the budgets *)

\* Every committed event is fanned out, and every queued email delivery
\* reaches a terminal status (sent, failed after the provider, or skipped).
NoLostAlert ==
  /\ \A h \in Hosts : (ev[h] = "pending") ~> (ev[h] = "fanned_out")
  /\ \A k \in Keys : (d[k] \in {"queued", "sending"}) ~> (d[k] \in Terminal)

\* Every deferred row is released, and every released row reaches a terminal status.
DeferredDelivered ==
  /\ \A k \in Keys : (d[k] = "deferred") ~> (k \in released)
  /\ \A k \in Keys : (k \in released) ~> (d[k] \in Terminal)

==============================================================================
