--------------------------- MODULE MobileOtaGate ---------------------------
EXTENDS Naturals, FiniteSets

CONSTANTS
  MaxCommits,
  SkipBackendGate,
  IgnoreSourceFloor,
  AcceptStaleNotify,
  UnpinnedNotify

VARIABLES
  commitKind,
  mainHead,
  deployed,
  deployState,
  reserved,
  published,
  pendingNotify

vars == <<commitKind, mainHead, deployed, deployState, reserved, published, pendingNotify>>

CommitIds == 1..MaxCommits
Kinds == {"mobile", "backend", "web"}

\* True iff any commit strictly between lo and hi (inclusive of hi) is backend-relevant.
BackendDiff(lo, hi) ==
  IF lo = hi THEN FALSE
  ELSE IF lo < hi THEN \E k \in (lo + 1)..hi : commitKind[k] = "backend"
  ELSE \E k \in (hi + 1)..lo : commitKind[k] = "backend"

TypeOK ==
  /\ commitKind \in [CommitIds -> Kinds]
  /\ mainHead \in CommitIds
  /\ deployed \in CommitIds
  /\ deployState \in {"idle", "in_progress"}
  /\ reserved \in 0..MaxCommits
  /\ published \in 0..MaxCommits
  /\ pendingNotify \subseteq CommitIds
  /\ deployed <= mainHead
  /\ published <= reserved

Init ==
  /\ commitKind \in [CommitIds -> Kinds]
  /\ mainHead = 1
  /\ deployed = 1
  /\ deployState = "idle"
  /\ reserved = 0
  /\ published = 0
  /\ pendingNotify = {}

PushToMain ==
  /\ mainHead < MaxCommits
  /\ mainHead' = mainHead + 1
  /\ UNCHANGED <<commitKind, deployed, deployState, reserved, published, pendingNotify>>

StartProdDeploy ==
  /\ deployState = "idle"
  /\ deployed < mainHead
  /\ deployState' = "in_progress"
  /\ UNCHANGED <<commitKind, mainHead, deployed, reserved, published, pendingNotify>>

FinishProdDeploy ==
  /\ deployState = "in_progress"
  /\ \E target \in (deployed + 1)..mainHead :
       /\ deployed' = target
       /\ deployState' = "idle"
       /\ pendingNotify' = pendingNotify \cup {target}
  /\ UNCHANGED <<commitKind, mainHead, reserved, published>>

ProdRollback ==
  /\ deployState = "idle"
  /\ deployed > 1
  /\ \E target \in 1..(deployed - 1) :
       /\ deployed' = target
       /\ UNCHANGED <<commitKind, mainHead, deployState, reserved, published, pendingNotify>>

MobilePushTrigger ==
  /\ deployState = "idle"
  /\ \E target \in 1..mainHead :
       /\ deployed <= target
       /\ (SkipBackendGate \/ ~BackendDiff(deployed, target))
       /\ (IgnoreSourceFloor \/ reserved <= target)
       /\ target /= published
       /\ reserved' = target
       /\ published' = target
  /\ UNCHANGED <<commitKind, mainHead, deployed, deployState, pendingNotify>>

MobileRolloutNotification ==
  /\ deployState = "idle"
  /\ \E notifySha \in pendingNotify :
       /\ (AcceptStaleNotify \/ notifySha = deployed)
       /\ LET base == IF AcceptStaleNotify THEN notifySha ELSE deployed
              cand ==
                IF UnpinnedNotify \/ ~BackendDiff(base, mainHead)
                THEN mainHead
                ELSE base
          IN
            /\ (IgnoreSourceFloor \/ reserved <= cand)
            /\ cand /= published
            /\ reserved' = cand
            /\ published' = cand
            /\ pendingNotify' = pendingNotify \ {notifySha}
  /\ UNCHANGED <<commitKind, mainHead, deployed, deployState>>

Next ==
  \/ PushToMain
  \/ StartProdDeploy
  \/ FinishProdDeploy
  \/ ProdRollback
  \/ MobilePushTrigger
  \/ MobileRolloutNotification

Spec == Init /\ [][Next]_vars

\* Action property: every newly published OTA is at or ahead of the serving backend
\* with zero undeployed backend-relevant commits between deployed and published'.
PublishNeverExceedsServingBackend ==
  [][published' /= published => (deployed <= published' /\ ~BackendDiff(deployed, published'))]_vars

\* Action property: source floor and published OTA never move backwards.
MonotonicSourceFloor ==
  [][reserved' >= reserved /\ published' >= published]_vars

=============================================================================
