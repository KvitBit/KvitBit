--------------------------- MODULE BankMovements ---------------------------
(***************************************************************************)
(* Bank Mail Feed & Bank Movement reconciliation lifecycle (ADR-0015),     *)
(* covering packages/core/src/modules/bankMovements/{feeds,ingest,service, *)
(* seams}.ts and packages/core/src/modules/payments/service.ts.            *)
(*                                                                         *)
(* Models:                                                                 *)
(*  - Feed token rotation (monotonic tokenEpoch) and Bank Account archival *)
(*    (disabling the feed permanently for that account).                   *)
(*  - Inbound email ingestion with fingerprint deduplication               *)
(*    (bank_movements unique index on (workspace, bank_account, fp)).      *)
(*  - Partial / split allocation to Documents (direction "in") or          *)
(*    Expenses (direction "out"), remaining-amount guard, ignore,          *)
(*    ignoreRemainder, and reopen.                                         *)
(*  - Linked payment removal via Payments.remove under S4 lock order       *)
(*    (movement locked before target), respecting P3 (Proforma with live   *)
(*    Payment Tax Document blocks removal and keeps movement matched).     *)
(*                                                                         *)
(* `Mutant` selects a broken variant for the mutant configs; the base and  *)
(* wide configs set it to "none".                                          *)
(***************************************************************************)
EXTENDS Naturals, FiniteSets

CONSTANTS
  Docs,        \* Document targets (direction "in"); "doc1" is a Proforma (P3 on payment)
  Exps,        \* Expense targets (direction "out")
  InFps,       \* Incoming movement fingerprints
  OutFps,      \* Outgoing movement fingerprints
  Amt,         \* Amount per movement (abstract positive integer units, e.g. 2)
  MaxEpoch,    \* Maximum tokenEpoch explored (e.g. 2 or 3)
  Mutant       \* "none" in base/wide; mutant configs name one injected defect

Targets == Docs \cup Exps
FPs == InFps \cup OutFps
Directions == {"in", "out"}
Statuses == {"none", "unmatched", "partially_matched", "matched", "ignored"}

DirOf(fp) == IF fp \in InFps THEN "in" ELSE "out"
TargetDir(t) == IF t \in Docs THEN "in" ELSE "out"

RECURSIVE SumOver(_, _)
SumOver(S, f) ==
  IF S = {} THEN 0
  ELSE LET x == CHOOSE y \in S : TRUE
       IN f[x] + SumOver(S \ {x}, f)

VARIABLES
  feedEnabled,       \* BOOLEAN: whether the Bank Mail Feed is active
  feedEpoch,         \* 1..MaxEpoch: current active token epoch
  movExists,         \* [FPs -> BOOLEAN]
  movCount,          \* [FPs -> Nat]: rows inserted for each fingerprint
  movAllocated,      \* [FPs -> Nat]: recorded allocatedAmount on movement
  movIgnored,        \* [FPs -> Nat]: recorded ignoredAmount on movement
  movStatus,         \* [FPs -> Statuses]
  alloc,             \* [FPs -> [Targets -> Nat]]: live linked payment totals
  p3Blocked,         \* [Targets -> BOOLEAN]: TRUE when Proforma has live PTD (P3)
  removedWhileP3,    \* BOOLEAN: TRUE if a P3-blocked payment was removed
  tokenViolation     \* BOOLEAN: TRUE if a rotated or disabled token created a movement

vars == <<feedEnabled, feedEpoch, movExists, movCount, movAllocated,
          movIgnored, movStatus, alloc, p3Blocked, removedWhileP3, tokenViolation>>

SumAlloc(fp) == SumOver(Targets, alloc[fp])

Init ==
  /\ feedEnabled = TRUE
  /\ feedEpoch = 1
  /\ movExists = [fp \in FPs |-> FALSE]
  /\ movCount = [fp \in FPs |-> 0]
  /\ movAllocated = [fp \in FPs |-> 0]
  /\ movIgnored = [fp \in FPs |-> 0]
  /\ movStatus = [fp \in FPs |-> "none"]
  /\ alloc = [fp \in FPs |-> [t \in Targets |-> 0]]
  /\ p3Blocked = [t \in Targets |-> FALSE]
  /\ removedWhileP3 = FALSE
  /\ tokenViolation = FALSE

(* BankMovements.rotateFeed: increments tokenEpoch; old token hashes no longer match. *)
RotateFeed ==
  /\ feedEnabled
  /\ feedEpoch < MaxEpoch
  /\ feedEpoch' = feedEpoch + 1
  /\ UNCHANGED <<feedEnabled, movExists, movCount, movAllocated, movIgnored,
                 movStatus, alloc, p3Blocked, removedWhileP3, tokenViolation>>

(* Workspaces.removeBankAccount -> BankMailFeedRevoker.disableForBankAccount. *)
ArchiveBankAccount ==
  /\ feedEnabled
  /\ feedEnabled' = FALSE
  /\ UNCHANGED <<feedEpoch, movExists, movCount, movAllocated, movIgnored,
                 movStatus, alloc, p3Blocked, removedWhileP3, tokenViolation>>

(* BankMovements.ingestEmail: checks token epoch & enabled flag, then fingerprint uniqueness. *)
IngestEmail(fp, epoch) ==
  /\ epoch \in 1..feedEpoch
  /\ feedEnabled
  /\ \/ epoch = feedEpoch
     \/ Mutant = "accept_rotated_token" /\ epoch < feedEpoch
  /\ IF ~movExists[fp]
     THEN /\ movExists' = [movExists EXCEPT ![fp] = TRUE]
          /\ movCount' = [movCount EXCEPT ![fp] = @ + 1]
          /\ movStatus' = [movStatus EXCEPT ![fp] = "unmatched"]
          /\ tokenViolation' = (tokenViolation \/ epoch # feedEpoch)
          /\ UNCHANGED <<feedEnabled, feedEpoch, movAllocated, movIgnored,
                         alloc, p3Blocked, removedWhileP3>>
     ELSE /\ Mutant = "no_fingerprint_dedupe"
          /\ movCount[fp] < 2
          /\ movCount' = [movCount EXCEPT ![fp] = @ + 1]
          /\ tokenViolation' = (tokenViolation \/ epoch # feedEpoch)
          /\ UNCHANGED <<feedEnabled, feedEpoch, movExists, movAllocated, movIgnored,
                         movStatus, alloc, p3Blocked, removedWhileP3>>

(* BankMovements.allocate (also covers autoMatchMovement): allocates `amt` to target `t`. *)
Allocate(fp, t, amt) ==
  /\ movExists[fp]
  /\ movStatus[fp] \in {"unmatched", "partially_matched"}
  /\ amt \in 1..Amt
  /\ \/ TargetDir(t) = DirOf(fp)
     \/ Mutant = "wrong_direction_target"
  /\ \/ movAllocated[fp] + movIgnored[fp] + amt <= Amt
     \/ Mutant = "allow_over_allocation" /\ movAllocated[fp] + movIgnored[fp] + amt <= Amt + 1
  /\ LET nextAlloc == movAllocated[fp] + amt
         nextStatus == IF nextAlloc + movIgnored[fp] >= Amt
                       THEN "matched" ELSE "partially_matched"
     IN /\ alloc' = [alloc EXCEPT ![fp][t] = @ + amt]
        /\ movAllocated' = [movAllocated EXCEPT ![fp] = nextAlloc]
        /\ movStatus' = [movStatus EXCEPT ![fp] = nextStatus]
        /\ p3Blocked' = IF t = "doc1" THEN [p3Blocked EXCEPT ![t] = TRUE] ELSE p3Blocked
        /\ UNCHANGED <<feedEnabled, feedEpoch, movExists, movCount, movIgnored,
                       removedWhileP3, tokenViolation>>

(* BankMovements.ignore: only allowed when unmatched and allocatedAmount = 0. *)
Ignore(fp) ==
  /\ movExists[fp]
  /\ \/ movStatus[fp] = "unmatched" /\ movAllocated[fp] = 0
     \/ Mutant = "ignore_allocated_movement" /\ movStatus[fp] \in {"partially_matched", "matched"}
  /\ movStatus' = [movStatus EXCEPT ![fp] = "ignored"]
  /\ movIgnored' = [movIgnored EXCEPT ![fp] = Amt - movAllocated[fp]]
  /\ UNCHANGED <<feedEnabled, feedEpoch, movExists, movCount, movAllocated,
                 alloc, p3Blocked, removedWhileP3, tokenViolation>>

(* BankMovements.ignoreRemainder: closes the remaining unallocated balance of a partial movement. *)
IgnoreRemainder(fp) ==
  /\ movExists[fp]
  /\ movStatus[fp] = "partially_matched"
  /\ movAllocated[fp] > 0
  /\ movAllocated[fp] + movIgnored[fp] < Amt
  /\ movIgnored' = [movIgnored EXCEPT ![fp] = Amt - movAllocated[fp]]
  /\ movStatus' = [movStatus EXCEPT ![fp] = "matched"]
  /\ UNCHANGED <<feedEnabled, feedEpoch, movExists, movCount, movAllocated,
                 alloc, p3Blocked, removedWhileP3, tokenViolation>>

(* BankMovements.reopen: clears ignoredAmount on an ignored or remainder-closed movement. *)
Reopen(fp) ==
  /\ movExists[fp]
  /\ \/ movStatus[fp] = "ignored"
     \/ movStatus[fp] = "matched" /\ movIgnored[fp] > 0
  /\ movIgnored' = [movIgnored EXCEPT ![fp] = 0]
  /\ movStatus' = [movStatus EXCEPT ![fp] =
                     IF movAllocated[fp] = 0 THEN "unmatched" ELSE "partially_matched"]
  /\ UNCHANGED <<feedEnabled, feedEpoch, movExists, movCount, movAllocated,
                 alloc, p3Blocked, removedWhileP3, tokenViolation>>

(* Payments.remove -> BankMovementPayments.onPaymentRemoved (S4 lock order, P3 guard). *)
RemovePayment(fp, t) ==
  /\ movExists[fp]
  /\ alloc[fp][t] > 0
  /\ \/ ~p3Blocked[t]
     \/ Mutant = "reopen_despite_p3_block"
  /\ LET removed == alloc[fp][t]
         nextAlloc == IF movAllocated[fp] > removed THEN movAllocated[fp] - removed ELSE 0
         nextStatus == IF nextAlloc > 0 THEN "partially_matched" ELSE "unmatched"
     IN /\ alloc' = [alloc EXCEPT ![fp][t] = 0]
        /\ removedWhileP3' = (removedWhileP3 \/ p3Blocked[t])
        /\ IF Mutant = "remove_skips_reopen"
           THEN UNCHANGED <<movAllocated, movIgnored, movStatus>>
           ELSE /\ movAllocated' = [movAllocated EXCEPT ![fp] = nextAlloc]
                /\ movIgnored' = [movIgnored EXCEPT ![fp] = 0]
                /\ movStatus' = [movStatus EXCEPT ![fp] = nextStatus]
        /\ UNCHANGED <<feedEnabled, feedEpoch, movExists, movCount, p3Blocked, tokenViolation>>

(* Terminal idling when feed is archived and no further movement actions are enabled. *)
Quiesce ==
  /\ ~feedEnabled
  /\ \A fp \in FPs :
       ~movExists[fp]
       \/ (movStatus[fp] = "matched" /\ movIgnored[fp] = 0
           /\ \A t \in Targets : alloc[fp][t] > 0 => p3Blocked[t])
  /\ UNCHANGED vars

Next ==
  \/ RotateFeed
  \/ ArchiveBankAccount
  \/ \E fp \in FPs, epoch \in 1..MaxEpoch : IngestEmail(fp, epoch)
  \/ \E fp \in FPs, t \in Targets, amt \in 1..Amt : Allocate(fp, t, amt)
  \/ \E fp \in FPs : Ignore(fp)
  \/ \E fp \in FPs : IgnoreRemainder(fp)
  \/ \E fp \in FPs : Reopen(fp)
  \/ \E fp \in FPs, t \in Targets : RemovePayment(fp, t)
  \/ Quiesce

Spec == Init /\ [][Next]_vars

-------------------------------------------------------------------------------
(* Invariants and temporal properties *)

TypeOK ==
  /\ feedEnabled \in BOOLEAN
  /\ feedEpoch \in 1..MaxEpoch
  /\ movExists \in [FPs -> BOOLEAN]
  /\ movCount \in [FPs -> 0..2]
  /\ movAllocated \in [FPs -> 0..(Amt + 1)]
  /\ movIgnored \in [FPs -> 0..Amt]
  /\ movStatus \in [FPs -> Statuses]
  /\ alloc \in [FPs -> [Targets -> 0..(Amt + 1)]]
  /\ p3Blocked \in [Targets -> BOOLEAN]
  /\ removedWhileP3 \in BOOLEAN
  /\ tokenViolation \in BOOLEAN

FingerprintUnique ==
  \A fp \in FPs : movCount[fp] <= 1

NoOverAllocation ==
  \A fp \in FPs : movExists[fp] => movAllocated[fp] + movIgnored[fp] <= Amt

AllocationLedgerMatchesPayments ==
  \A fp \in FPs : movExists[fp] => movAllocated[fp] = SumAlloc(fp)

IgnoredNeverAllocated ==
  \A fp \in FPs : movStatus[fp] = "ignored" => movAllocated[fp] = 0

DirectionMatchesTarget ==
  \A fp \in FPs, t \in Targets : alloc[fp][t] > 0 => TargetDir(t) = DirOf(fp)

P3BlockRespected ==
  ~removedWhileP3

RotatedTokenRejected ==
  ~tokenViolation

StatusMatchesTotals ==
  \A fp \in FPs :
    /\ (~movExists[fp] => movStatus[fp] = "none" /\ movAllocated[fp] = 0 /\ movIgnored[fp] = 0)
    /\ (movStatus[fp] = "unmatched" => movAllocated[fp] = 0 /\ movIgnored[fp] = 0)
    /\ (movStatus[fp] = "partially_matched" =>
          movAllocated[fp] > 0 /\ movAllocated[fp] + movIgnored[fp] < Amt)
    /\ (movStatus[fp] = "matched" =>
          movAllocated[fp] > 0 /\ movAllocated[fp] + movIgnored[fp] = Amt)
    /\ (movStatus[fp] = "ignored" => movAllocated[fp] = 0 /\ movIgnored[fp] = Amt)

FeedArchiveMonotone ==
  [][ (~feedEnabled => ~feedEnabled') /\ (feedEpoch' >= feedEpoch) ]_vars
===============================================================================
