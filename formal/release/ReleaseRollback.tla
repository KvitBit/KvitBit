---- MODULE ReleaseRollback ----
EXTENDS Integers, Sequences

CONSTANTS MaxReleases, MaxCrashes, Mutant
VARIABLE s

Manifest(revision, schema) == [revision |-> revision, schema |-> schema, replayable |-> TRUE]
\* A history release sealed by a graph the current code cannot replay (pre-split).
Legacy == [revision |-> 0, schema |-> 0, replayable |-> FALSE]
Initial == Manifest(1, 0)
Services(manifest) ==
    [traffic |-> manifest, runners |-> manifest, mail |-> manifest, alchemy |-> manifest]

Init ==
    s = [phase |-> "idle", step |-> "done", alive |-> FALSE,
         generation |-> 0, observed |-> 0, releases |-> 0, crashes |-> 0,
         lkg |-> Initial, candidate |-> Initial, services |-> Services(Initial), staged |-> Initial,
         history |-> <<Legacy>>, exclusions |-> {}, rollbackRequest |-> "none",
         schema |-> 0, schemaFloor |-> 0, rollbackFloor |-> 0,
         contractionPrerequisite |-> 0, snapshot |-> -1, smoked |-> FALSE, postSmoked |-> FALSE]

Observe ==
    /\ s.observed # s.generation
    /\ s' = [s EXCEPT !.observed = s.generation]

Start ==
    /\ s.phase = "idle"
    /\ s.releases < MaxReleases
    /\ s.observed = s.generation \/ Mutant = "no-cas-lock"
    /\ \E migration \in {"none", "expand", "contract"}:
        \E prerequisite \in (IF migration = "contract" THEN 1..s.lkg.revision ELSE {0}):
          s' = [s EXCEPT !.phase = "rolling_out", !.alive = TRUE,
              !.generation = s.observed + 1, !.releases = @ + 1,
              !.candidate = Manifest(s.releases + 2, s.schema + (IF migration = "none" THEN 0 ELSE 1)),
              !.rollbackRequest = "none", !.contractionPrerequisite = prerequisite,
              !.rollbackFloor = IF Mutant # "delay-rollback-floor" /\ prerequisite > s.rollbackFloor
                                 THEN prerequisite ELSE @,
              !.step = IF migration = "none" THEN "stage" ELSE
                        IF Mutant = "no-snapshot-before-migrate" /\ migration = "expand" THEN "migrate"
                        ELSE "snapshot",
              !.snapshot = -1, !.smoked = FALSE, !.postSmoked = FALSE]

AboveRollbackFloor(entry) == entry.revision >= s.rollbackFloor

DefaultHistory ==
    SelectSeq(s.history, LAMBDA entry: entry.revision \notin s.exclusions)

Restorable(entry) == AboveRollbackFloor(entry) /\ entry.replayable

EligibleHistory ==
    SelectSeq(DefaultHistory, LAMBDA entry: Restorable(entry))

Selectable(entry) ==
    /\ AboveRollbackFloor(entry) \/ Mutant = "ignore-rollback-floor"
    /\ entry.replayable \/ Mutant = "rollback-to-unreplayable"

SelectableHistory ==
    SelectSeq(DefaultHistory, LAMBDA entry: Selectable(entry))

ManualRollback ==
    /\ s.phase = "idle"
    /\ s.releases < MaxReleases
    /\ s.observed = s.generation
    /\ \E request \in {"default", "explicit"}, i \in DOMAIN s.history:
        /\ Selectable(s.history[i])
        /\ request = "default" /\ Mutant # "ignore-default-rollback-order" =>
            IF SelectableHistory = <<>> THEN FALSE ELSE s.history[i] = Head(SelectableHistory)
        /\ s' = [s EXCEPT !.phase = "rolling_back", !.step = "restore",
                  !.candidate = s.history[i], !.rollbackRequest = request,
                  !.postSmoked = FALSE, !.alive = TRUE,
                  !.generation = @ + 1, !.releases = @ + 1]

Snapshot ==
    /\ s.step = "snapshot"
    /\ s' = [s EXCEPT !.step = "migrate", !.snapshot = s.schema]

MigratedFloor ==
    IF s.contractionPrerequisite > s.schemaFloor THEN s.contractionPrerequisite ELSE s.schemaFloor

Migrate ==
    /\ s.step = "migrate"
    /\ s' = [s EXCEPT !.step = "stage", !.schema = s.candidate.schema,
              !.schemaFloor = MigratedFloor]

Stage ==
    /\ s.step = "stage"
    /\ s' = [s EXCEPT !.step = IF Mutant = "promote-before-smoke" THEN "promote" ELSE "smoke",
              !.services.traffic = IF Mutant = "promote-before-smoke" THEN s.candidate ELSE @,
              !.services.runners = IF Mutant = "skip-runner-converge" THEN @ ELSE s.candidate,
              !.services.mail = s.candidate, !.services.alchemy = s.candidate,
              !.rollbackFloor = IF Mutant = "delay-rollback-floor" THEN MigratedFloor ELSE @,
              !.staged = s.candidate]

Smoke ==
    /\ s.step = "smoke"
    /\ s.staged = s.candidate
    /\ s' = [s EXCEPT !.smoked = TRUE, !.step = "promote"]

Promote ==
    /\ s.step = "promote"
    /\ s.staged = s.candidate
    /\ s' = [s EXCEPT !.phase = "promoted",
              !.step = IF Mutant = "skip-post-smoke" THEN "commit" ELSE "post-smoke",
              !.services.traffic = s.candidate]

PostSmoke ==
    /\ s.step = "post-smoke"
    /\ s' = [s EXCEPT !.step = "commit", !.postSmoked = TRUE]

Commit ==
    /\ s.step = "commit"
    /\ s' = [s EXCEPT !.phase = "idle", !.step = "done", !.alive = FALSE,
              !.history = IF s.candidate = s.lkg THEN @ ELSE
                  <<s.lkg>> \o SelectSeq(@, LAMBDA entry: entry # s.candidate),
              !.exclusions = (@ \ {s.candidate.revision}) \cup
                  (IF s.phase = "rolling_back" /\ s.candidate # s.lkg
                   THEN {s.lkg.revision} ELSE {}),
              !.lkg = s.candidate]

Fail ==
    /\ s.step \in {"snapshot", "migrate", "stage", "smoke", "promote", "post-smoke"}
    /\ \E partial \in BOOLEAN:
        /\ partial => s.step \in {"migrate", "stage", "promote"}
        /\ s' = [s EXCEPT !.phase = "rolling_back", !.step = "restore",
                  !.candidate = s.lkg, !.postSmoked = FALSE,
                  !.schema = IF partial /\ s.step = "migrate" THEN s.candidate.schema ELSE @,
                  !.schemaFloor = IF partial /\ s.step = "migrate" THEN MigratedFloor ELSE @,
                  !.services.runners = IF partial /\ s.step = "stage" THEN s.candidate ELSE @,
                  !.services.traffic = IF partial /\ s.step = "promote" THEN s.candidate ELSE @]

\* Activating an unreplayable release fails, so its restore never completes.
Restore ==
    /\ s.step = "restore"
    /\ s.candidate.replayable
    /\ s' = [s EXCEPT !.step = "restored",
              !.services = IF Mutant = "split-brain-rollback"
                           THEN [@ EXCEPT !.traffic = s.candidate] ELSE Services(s.candidate),
              !.staged = s.candidate,
              !.schema = IF Mutant = "restore-old-schema" THEN s.candidate.schema ELSE @]

FinishRollback ==
    /\ s.step = "restored"
    /\ s' = [s EXCEPT !.step = "commit", !.postSmoked = TRUE]

Progress ==
    /\ s.alive
    /\ Snapshot \/ Migrate \/ Stage \/ Smoke \/ Promote \/ PostSmoke
        \/ Commit \/ Fail \/ Restore \/ FinishRollback

Crash ==
    /\ s.alive
    /\ s.crashes < MaxCrashes
    /\ s' = [s EXCEPT !.alive = FALSE, !.crashes = @ + 1]

Heal ==
    /\ Mutant # "no-auto-heal"
    /\ ~s.alive
    /\ s.phase # "idle"
    /\ s.observed = s.generation \/ Mutant = "stale-heal"
    /\ s' = [s EXCEPT !.phase = "rolling_back", !.step = "restore",
              !.candidate = IF s.phase = "rolling_back" THEN @ ELSE s.lkg,
              !.postSmoked = FALSE, !.alive = TRUE,
              !.generation = IF s.phase = "rolling_back" THEN @ ELSE @ + 1]

Next == Observe \/ Start \/ ManualRollback \/ Progress \/ Crash \/ Heal

Spec == Init /\ [][Next]_s /\ WF_s(Observe) /\ WF_s(Heal) /\ WF_s(Progress)

NoIncompatibleTraffic ==
    /\ s.services.traffic.schema <= s.schema
    /\ s.services.traffic.revision >= s.schemaFloor

RollbackFloorProtectsSchema ==
    /\ s.schemaFloor <= s.rollbackFloor
    /\ AboveRollbackFloor(s.lkg)

RollbackFloorMonotonic == [][s.rollbackFloor' >= s.rollbackFloor]_s
PureAlchemyConsistencyAtRest == s.phase = "idle" => s.services = Services(s.lkg)
SchemaAdvanceHasSnapshot == s.schema' > s.schema => s.snapshot = s.schema
RollbackLeavesSchema ==
    s.phase = "rolling_back" => /\ s.schema' = s.schema
                                /\ s.schemaFloor' = s.schemaFloor
CandidateSmokedBeforePromote ==
    (s.phase = "promoted" \/
     (s.phase = "rolling_out" /\ s.services.traffic = s.candidate) \/
     (s.phase = "rolling_back" /\ s.services.traffic # s.lkg /\
      s.services.traffic # s.candidate)) => s.smoked
ManualRollbackSelectsHistoricalTarget ==
    s.phase = "rolling_back" /\ s.rollbackRequest # "none" =>
        IF s.rollbackRequest = "default"
        THEN IF EligibleHistory = <<>> THEN FALSE ELSE s.candidate = Head(EligibleHistory)
        ELSE /\ Restorable(s.candidate)
             /\ \E i \in DOMAIN s.history: s.candidate = s.history[i]
RunnerConvergedBeforePromote == s.phase = "promoted" => s.services.runners = s.candidate
RollbackTargetReplayable == s.phase = "rolling_back" => s.candidate.replayable

GenerationAdvances ==
    /\ (Start \/ ManualRollback \/ (Heal /\ s.phase # "rolling_back")) =>
        s.generation' = s.generation + 1
    /\ (Heal /\ s.phase = "rolling_back") => s.generation' = s.generation
LedgerMonotonicGeneration == [][GenerationAdvances]_s
SnapshotBeforeMigration == [][SchemaAdvanceHasSnapshot]_s
RollbackPreservesSchema == [][RollbackLeavesSchema]_s
RecoveryReadsCurrentGeneration == [][Heal => s.observed = s.generation]_s
LkgRequiresPostSmoke == [][s.lkg' # s.lkg => s.postSmoked]_s
EventuallySettled == (s.phase # "idle") ~> (s.phase = "idle")
====
