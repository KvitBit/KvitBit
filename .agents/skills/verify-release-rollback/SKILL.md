---
name: verify-release-rollback
description: "Model-check the Alchemy multi-service release and rollback ledger with TLC. Use when changing release ownership, migration sequencing, smoke gates, promotion, or recovery."
---

# Verify release and rollback

ADR-0005 Tier 1 bounded TLC check of `formal/release/ReleaseRollback.tla`. The model covers release claims, schema expansion and contraction, provider failures, promotion and crash recovery within the bounds below.

## Run

From the repository root, run the pinned Bun version in `package.json` and Java 17.

```sh
bun run verify:formal:release
bun run verify:formal --wide --only release.model
```

The runner verifies the pinned TLC jar digest. Base and wide must finish with zero errors, and each mutant must produce its expected violation. The manifest permits deadlocks so terminal idle states and the recovery mutant reach the property checker.

## Does my change touch this?

Run this check if the change affects the model or the release ledger's CAS claims, the Neon snapshot or migration gate, Alchemy staging or promotion, smoke checks, or rollback and recovery.

## What it promises

| Property | Promise |
|---|---|
| `NoIncompatibleTraffic` | Traffic serves a revision compatible with the applied expansions and contractions. |
| `ManualRollbackSelectsHistoricalTarget` | Default requests use the first eligible historical entry. Explicit requests can select any replayable historical entry at or above the rollback floor. |
| `RollbackTargetReplayable` | A rollback only targets a release whose graph the current code can replay. |
| `RollbackFloorProtectsSchema` | The persisted floor covers all applied contractions and the LKG meets the floor. |
| `RollbackFloorMonotonic` | The persisted floor only advances, including across failures and crashes. |
| `LedgerMonotonicGeneration` | Every authorization claim advances from the current generation. |
| `PureAlchemyConsistencyAtRest` | At idle, traffic, runners, mail ingress and Alchemy state agree with the LKG manifest. |
| `SnapshotBeforeMigration` | Each applied migration has a snapshot of its preceding schema. |
| `RollbackPreservesSchema` | Rolling back leaves the current schema in place. |
| `CandidateSmokedBeforePromote` | The candidate passes its tagged smoke test before it receives traffic. |
| `RunnerConvergedBeforePromote` | Runners match the candidate when promotion succeeds. |
| `RecoveryReadsCurrentGeneration` | Recovery claims use the current observed ledger generation. |
| `LkgRequiresPostSmoke` | Every LKG change follows a successful post-shift smoke test. |
| `EventuallySettled` | A release or rollback that leaves idle eventually returns to idle. |

`Start` claims the ledger at the generation read by `Observe` and persists the rollback floor before a contraction can apply. `Snapshot` and `Migrate` precede `Stage` for releases with pending migrations. `Stage` stages the candidate without shifting traffic. `Smoke`, `Promote`, `PostSmoke` and `Commit` advance the healthy release. `Fail` also explores failures after a representative side effect took effect. `Crash` abandons the current owner. `Heal` claims the abandoned ledger and enters the same restore flow as `Fail` and `ManualRollback`. `Restore` applies the persisted rollback target. `FinishRollback` models active smoke, then `Commit` records idle and updates the LKG and history.

## Crash after promotion

A crash after the traffic shift leaves the old LKG pinned in the ledger. A subsequent run reads that generation, takes ownership, restores the old manifest, and returns to idle. The crash can also interrupt rollback between restore and the idle write. Recovery repeats the persisted restore target under the existing rollback claim. Idle manual rollback accepts a historical release ID or defaults to the first eligible historical entry. A successful manual rollback excludes the displaced LKG from default selection until it becomes active again.

## Unreplayable history

History starts with `Legacy`, a release above the rollback floor that the current graph cannot replay, like the production releases sealed before the foundation/workload stack split. Activating it fails, so `Restore` never completes for it. Selection asks `AlchemyPort.restorable` before claiming the ledger: a default request passes over `Legacy`, and an explicit request for it fails without a claim. Restoring only its server would leave runners, mail ingress and Alchemy state on another release, which `PureAlchemyConsistencyAtRest` forbids.

## Mutants (each must fail)

| Mutant config suffix | Break | Expected violation |
|---|---|---|
| `no-cas-lock` | Accept a stale generation on release claim. | `LedgerMonotonicGeneration` |
| `no-snapshot-before-migrate` | Skip the snapshot. | `SnapshotBeforeMigration` |
| `promote-before-smoke` | Skip candidate smoke before shifting traffic. | `CandidateSmokedBeforePromote` |
| `skip-runner-converge` | Leave runners on their prior manifest during staging. | `RunnerConvergedBeforePromote` |
| `split-brain-rollback` | Restore traffic alone and mark idle. | `PureAlchemyConsistencyAtRest` |
| `rollback-to-unreplayable` | Let a manual rollback select the unreplayable history entry. | `RollbackTargetReplayable` |
| `restore-old-schema` | Restore the schema recorded by the LKG manifest. | `RollbackPreservesSchema` |
| `stale-heal` | Accept an old ledger read during recovery. | `RecoveryReadsCurrentGeneration` |
| `skip-post-smoke` | Commit LKG immediately after shifting traffic. | `LkgRequiresPostSmoke` |
| `delay-rollback-floor` | Apply a contraction before recording the floor. | `RollbackFloorProtectsSchema` |
| `ignore-rollback-floor` | Let either rollback selector use history below the persisted floor. | `ManualRollbackSelectsHistoricalTarget` |
| `ignore-default-rollback-order` | Allow a default request to select any historical entry. | `ManualRollbackSelectsHistoricalTarget` |
| `no-auto-heal` | Disable recovery after a crash. | `EventuallySettled` |

## Bounds and assumptions

- Base and both rollback-selection mutants allow three release or manual rollback claims and one crash, so they can exercise the floor and choose between historical entries. The other mutants allow two claims and one crash. Wide allows four claims and three crashes. Recovery claims do not spend a release slot.
- Each migration advances the schema version. An expansion retains compatibility with older revisions. A contraction can exclude older revisions while keeping the pinned LKG compatible. A linear revision order represents ancestry. The prerequisite is treated as authorized at claim time. Promotion timestamps, divergent branches, and data restoration are outside the model.
- The model abstracts the ledger as a serialized claim and a live owner. The competing read can retain an old generation across claims. It omits overlapping provider calls from revoked owners and provider-specific fencing behavior.
- Staging and restoring group successful provider convergence into model steps. The model explores partial failures at migration, staging and promotion, and crashes between modeled steps. A rollback that runs without interruption is assumed to converge.
- Weak fairness applies to observation, recovery and progress. Crashes can interrupt progress up to the configured bound. A subsequent recovery run is assumed to arrive.

The model and replay sync commit is the one in the coverage record below.

## Replay harness and seams

The replay harness executes selected model paths against `makeReleaseOrchestrator` using in-memory ledger and provider ports. It checks service compatibility and convergence at each successful port transition and exercises snapshot ordering, both smoke gates, a stale CAS, recovery from persisted rollout and rollback states, and a contraction that applies before returning a migration error. It checks floor persistence before migration and rejection of older historical targets through both rollback selectors. It also replays a rollback over `Legacy`, which the `restorable` port refuses: the explicit request writes nothing, and the default request restores the next eligible release.

The release suite also runs the runtime preflight tests for the exact
24-hour boundary, soak through a promoted descendant of the
prerequisite, force overrides, rollback promotion timestamps, and the
SQL annotation and migration timestamp used during discovery.

## When a check fails

Read TLC's counterexample from the initial state through the first failing transition. For liveness, include the cycle and determine which fair action is disabled. Compare the transition with the real release operation before changing the property. A mutant that passes indicates a coverage gap.

## Updating

Keep the model's action boundaries aligned with the release operations and review the bounds when adding a failure path. After changing a guard, rerun base, wide, and all mutants. Update the formal manifest digests through the repository runner after successful checks.

## Coverage record

- Sync commit: `11460db0b` (in sync after merging `origin/main` `b5558038a`: `migrations.ts` keeps Biome 2.6.11 formatting and our cause-chaining error helpers without changing ledger CAS claims, snapshot/migration ordering, rollback floor persistence, or recovery transitions; `release.replay` rerun green).
- Sync commit: `b12dfea60` (in sync: `orchestrator.ts`, `migrations.ts`, and `migration-contracts.ts` log or chain causes in error handlers for `no-dropped-error-argument` without changing ledger CAS claims, snapshot/migration ordering, rollback floor persistence, or recovery transitions; `release.model` base and mutants plus `release.replay` rerun green).
- Sync commit: `2701de3e7` (updated: rollback refuses history the current graph cannot replay; the model adds `Legacy`, `RollbackTargetReplayable` and the `rollback-to-unreplayable` mutant, and the replay adds the `restorable` refusal, which `AlchemyPort` now requires. Base, wide and every mutant rerun green).

The model checks the rollback floor through successful claims, aborted operations, partial migration failures, and crash recovery. The replay covers the runtime transitions at the provider boundaries; the TLC model checks eventual settlement within its stated fairness assumptions.
