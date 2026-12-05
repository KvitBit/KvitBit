---
name: verify-release-rollback
description: "Model-check the Alchemy multi-service release and rollback ledger with TLC. Use when changing release ownership, migration sequencing, smoke gates, promotion, or recovery."
---

# Verify release and rollback

ADR-0005 Tier 1 bounded TLC check of `formal/release/ReleaseRollback.tla`. The model covers release claims, schema expansion, provider failures, promotion and crash recovery within the bounds below.

## Run

From the repository root, use Java 17 and the `tla2tools.jar` version and SHA-256 in `formal/toolchain/toolchain.json`. Set `TLC_JAR` to the verified jar's absolute path.

```sh
cd formal/release
for cfg in ReleaseRollback*.cfg; do
  work=$(mktemp -d)
  java -XX:+UseParallelGC -Djava.io.tmpdir="$work" -cp "$TLC_JAR" tlc2.TLC \
    -workers 1 -fp 0 -lncheck final -cleanup -deadlock \
    -metadir "$work/states" -config "$cfg" ReleaseRollback.tla
  rm -r "$work"
done
```

Check each TLC result against the table below. The base and wide runs must exit successfully with zero errors. Every mutant must give its named violation and a counterexample. An evaluation or parsing error fails the check. Register the TLC entry with `deadlock: "allow"` so terminal idle states and the recovery mutant go to the property checker.

## Does my change touch this?

Run this check if the change affects the model or the release ledger's CAS claims, the Neon snapshot or migration gate, Alchemy staging or promotion, smoke checks, or rollback and recovery.

## What it promises

| Property | Promise |
|---|---|
| `NoIncompatibleTraffic` | Traffic serves a revision whose required schema has been applied. |
| `LedgerMonotonicGeneration` | Every authorization claim advances from the current generation. |
| `PureAlchemyConsistencyAtRest` | At idle, traffic, runners, mail ingress and Alchemy state agree with the LKG manifest. |
| `SnapshotBeforeMigration` | Each applied schema expansion has a snapshot of its preceding schema. |
| `RollbackPreservesSchema` | Rolling back leaves the current schema in place. |
| `CandidateSmokedBeforePromote` | The candidate passes its tagged smoke test before it receives traffic. |
| `RunnerConvergedBeforePromote` | Runners match the candidate when promotion succeeds. |
| `RecoveryReadsCurrentGeneration` | Recovery claims use the current observed ledger generation. |
| `LkgRequiresPostSmoke` | Every LKG change follows a successful post-shift smoke test. |
| `EventuallySettled` | A release or rollback that leaves idle eventually returns to idle. |

`Start` claims the ledger at the generation read by `Observe`. `Snapshot` and `Migrate` precede `Stage` for expansion releases. `Stage` stages the candidate without shifting traffic. `Smoke`, `Promote`, `PostSmoke` and `Commit` advance the healthy release. `Fail` also explores failures after a representative side effect took effect. `Crash` abandons the current owner. `Heal` claims the abandoned ledger and enters the same restore flow as `Fail` and `ManualRollback`. `Restore` applies pinned service state and `FinishRollback` records idle.

## Crash after promotion

A crash after the traffic shift leaves the old LKG pinned in the ledger. A subsequent run reads that generation, takes ownership, restores the old manifest, and returns to idle. The crash can also interrupt rollback between restore and the idle write. Recovery repeats the same pinned restore.

## Mutants (each must fail)

| Mutant config suffix | Break | Expected violation |
|---|---|---|
| `no-cas-lock` | Accept a stale generation on release claim. | `LedgerMonotonicGeneration` |
| `no-snapshot-before-migrate` | Skip the snapshot. | `SnapshotBeforeMigration` |
| `promote-before-smoke` | Skip candidate smoke before shifting traffic. | `CandidateSmokedBeforePromote` |
| `skip-runner-converge` | Leave runners on their prior manifest during staging. | `RunnerConvergedBeforePromote` |
| `split-brain-rollback` | Restore traffic alone and mark idle. | `PureAlchemyConsistencyAtRest` |
| `restore-old-schema` | Restore the schema recorded by the LKG manifest. | `RollbackPreservesSchema` |
| `stale-heal` | Accept an old ledger read during recovery. | `RecoveryReadsCurrentGeneration` |
| `skip-post-smoke` | Commit LKG immediately after shifting traffic. | `LkgRequiresPostSmoke` |
| `no-auto-heal` | Disable recovery after a crash. | `RecoveryReadsCurrentGeneration` | Recovery claims use the current observed ledger generation. |
| `LkgRequiresPostSmoke` | Every LKG change follows a successful post-shift smoke test. |
| `EventuallySettled` |

## Bounds and assumptions

- Base and mutants allow two release or manual rollback claims and one crash. Wide allows four claims and three crashes. Recovery claims do not spend a release slot.
- Schema transitions expand by one version and retain compatibility with pinned revisions throughout the modeled rollback window. Destructive contractions and data restoration are outside the model.
- The model abstracts the ledger as a serialized claim and a live owner. The competing read can retain an old generation across claims. It omits overlapping provider calls from revoked owners and provider-specific fencing behavior.
- Staging and restoring group successful provider convergence into model steps. The model explores partial failures at migration, staging and promotion, and crashes between modeled steps. A rollback that runs without interruption is assumed to converge.
- Weak fairness applies to observation, recovery and progress. Crashes can interrupt progress up to the configured bound. A subsequent recovery run is assumed to arrive.

## Replay harness and seams

The integration change registers this check and adds replay against the release orchestrator. Replay the CAS acquisition and stale-read rejection against the ledger port. Inject failure and interruption at the Neon, stage, promote, smoke, and rollback ports. Assert the resulting ledger, traffic manifest, runner and mail manifests, Alchemy state, and schema after recovery.

## When a check fails

Read TLC's counterexample from the initial state through the first failing transition. For liveness, include the cycle and determine which fair action is disabled. Compare the transition with the real release operation before changing the property. A mutant that passes indicates a coverage gap.

## Updating

Keep the model's action boundaries aligned with the release operations and review the bounds when adding a failure path. After changing a guard, rerun base, wide, and all mutants. When the check is registered, update the formal manifest and its digests through the repository runner.

## Coverage record

TLC exhausted 1,221 distinct states at base bounds and 25,601 at wide bounds with zero errors. The mutant matrix records the guards checked by counterexample. Integration replay will cover how the orchestrator implements those transitions at the provider boundaries.
