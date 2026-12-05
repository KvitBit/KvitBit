import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import {
  ReleaseError,
  type ReleaseLedger,
  type ReleaseLedgerPort,
  type ReleaseManifest,
} from "./ledger";

type Operation<A = void> = Effect.Effect<A, ReleaseError>;

export interface NeonSnapshotPort {
  readonly create: (release: ReleaseManifest) => Operation;
}

export interface MigrationPort {
  readonly pending: (release: ReleaseManifest) => Operation<number>;
  readonly migrate: (release: ReleaseManifest) => Operation;
}

export interface AlchemyPort {
  readonly stage: (candidate: ReleaseManifest, active: ReleaseManifest) => Operation;
  readonly activate: (release: ReleaseManifest) => Operation;
}

export interface ConvergencePort {
  readonly verify: (release: ReleaseManifest) => Operation;
}

export interface HealthProbePort {
  readonly candidate: (release: ReleaseManifest) => Operation;
  readonly active: (release: ReleaseManifest) => Operation;
}

export interface DriftPort {
  readonly check: (active: ReleaseManifest, candidate?: ReleaseManifest) => Operation;
}

export interface ReleasePorts {
  readonly ledger: ReleaseLedgerPort;
  readonly snapshots: NeonSnapshotPort;
  readonly migrations: MigrationPort;
  readonly alchemy: AlchemyPort;
  readonly convergence: ConvergencePort;
  readonly health: HealthProbePort;
  readonly drift: DriftPort;
}

export interface ReleaseOrchestrator {
  readonly deploy: (candidate: ReleaseManifest) => Operation<ReleaseLedger>;
  readonly rollback: (targetReleaseId?: string) => Operation<ReleaseLedger>;
  readonly driftCheck: Operation;
}

const commit = (ports: ReleasePorts, ledger: ReleaseLedger, release: ReleaseManifest) =>
  ports.ledger.write(ledger.generation, {
    phase: "idle",
    lkgManifest: release,
    candidateManifest: null,
    history: Arr.filter(
      [ledger.lkgManifest, ...ledger.history],
      (entry) => entry.releaseId !== release.releaseId,
    ),
  });

const finishRollback = Effect.fn(function* (
  ports: ReleasePorts,
  ledger: ReleaseLedger,
  target: ReleaseManifest,
) {
  yield* ports.alchemy.activate(target);
  yield* ports.convergence.verify(target);
  yield* ports.health.active(target);
  return yield* commit(ports, ledger, target);
});

const startRollback = Effect.fn(function* (
  ports: ReleasePorts,
  ledger: ReleaseLedger,
  target: ReleaseManifest,
) {
  const rollingBack = yield* ports.ledger.write(ledger.generation, {
    phase: "rolling_back",
    lkgManifest: ledger.lkgManifest,
    history: ledger.history,
    candidateManifest: target,
  });
  return yield* finishRollback(ports, rollingBack, target);
});

const recover = Effect.fn(function* (ports: ReleasePorts, ledger: ReleaseLedger) {
  switch (ledger.phase) {
    case "idle":
      return ledger;
    case "rolling_back":
      if (ledger.candidateManifest === null) {
        return yield* ReleaseError.make({
          message: "Rollback target missing from release ledger",
        });
      }
      return yield* finishRollback(ports, ledger, ledger.candidateManifest);
    case "rolling_out":
    case "promoted":
      return yield* startRollback(ports, ledger, ledger.lkgManifest);
  }
});

const rollout = Effect.fn(function* (
  ports: ReleasePorts,
  ledger: ReleaseLedger,
  candidate: ReleaseManifest,
) {
  if ((yield* ports.migrations.pending(candidate)) > 0) {
    yield* ports.snapshots.create(candidate);
    yield* ports.migrations.migrate(candidate);
  }
  yield* ports.alchemy.stage(candidate, ledger.lkgManifest);
  yield* ports.convergence.verify(candidate);
  yield* ports.health.candidate(candidate);
  yield* ports.alchemy.activate(candidate);
  const promoted = yield* ports.ledger.write(ledger.generation, {
    phase: "promoted",
    lkgManifest: ledger.lkgManifest,
    history: ledger.history,
    candidateManifest: candidate,
  });
  yield* ports.health.active(candidate);
  return yield* commit(ports, promoted, candidate);
});

// Serialize invocations at the caller. Ledger CAS protects transitions, but cannot fence cloud writes.
export function makeReleaseOrchestrator(ports: ReleasePorts): ReleaseOrchestrator {
  return {
    deploy: Effect.fn(function* (candidate) {
      const current = yield* ports.ledger.read;
      const ledger = yield* recover(ports, current);
      yield* ports.drift.check(ledger.lkgManifest, candidate);
      if (ledger.lkgManifest.releaseId === candidate.releaseId) return ledger;
      const rollingOut = yield* ports.ledger.write(ledger.generation, {
        phase: "rolling_out",
        lkgManifest: ledger.lkgManifest,
        history: ledger.history,
        candidateManifest: candidate,
      });
      return yield* rollout(ports, rollingOut, candidate).pipe(
        Effect.tapError((failure) =>
          ports.ledger.read.pipe(
            Effect.flatMap((latest) => recover(ports, latest)),
            Effect.mapError((rollbackFailure) =>
              ReleaseError.make({
                message: "Release and recovery failed",
                cause: [failure, rollbackFailure],
              }),
            ),
          ),
        ),
      );
    }),
    rollback: Effect.fn(function* (targetReleaseId) {
      const current = yield* ports.ledger.read;
      const ledger = yield* recover(ports, current);
      if (targetReleaseId === ledger.lkgManifest.releaseId) return ledger;
      if (targetReleaseId === undefined && current.phase === "rolling_back") return ledger;
      const target =
        targetReleaseId !== undefined
          ? Option.getOrUndefined(
              Arr.findFirst(ledger.history, (entry) => entry.releaseId === targetReleaseId),
            )
          : ledger.history[0];
      if (target === undefined)
        return yield* ReleaseError.make({
          message: "Rollback target is absent from release history",
        });
      return yield* startRollback(ports, ledger, target);
    }),
    driftCheck: Effect.gen(function* () {
      const ledger = yield* ports.ledger.read;
      yield* ports.drift.check(ledger.lkgManifest);
    }),
  };
}
