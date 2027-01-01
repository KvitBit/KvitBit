import * as Arr from "effect/Array";
import type * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Record from "effect/Record";
import * as Result from "effect/Result";
import { meetsRollbackFloor, preflightContractions, requireRollbackFloor } from "./contraction";
import {
  type LedgerState,
  ReleaseError,
  type ReleaseLedger,
  type ReleaseLedgerPort,
  type ReleaseManifest,
  sameReleaseManifest,
} from "./ledger";

type Operation<A = void> = Effect.Effect<A, ReleaseError>;

export interface NeonSnapshotPort {
  readonly create: (release: ReleaseManifest) => Operation;
}

export interface MigrationPort {
  readonly pending: (release: ReleaseManifest) => Operation<number>;
  readonly preflight?: (release: ReleaseManifest) => Operation<{
    readonly pending: number;
    readonly contractionPrerequisites: readonly string[];
  }>;
  readonly migrate: (release: ReleaseManifest) => Operation;
}

export interface AlchemyPort {
  readonly adopt?: (release: ReleaseManifest) => Operation;
  // Fails when the current graph cannot restore every service to the release. Rollback then
  // skips the entry by default and refuses it as an explicit target, before claiming the ledger.
  readonly restorable: (release: ReleaseManifest) => Operation;
  readonly stage: (candidate: ReleaseManifest, active: ReleaseManifest) => Operation;
  readonly activate: (release: ReleaseManifest) => Operation;
}

export interface ConvergencePort {
  readonly verify: (release: ReleaseManifest) => Operation;
}

export interface HealthProbePort {
  readonly candidate: (release: ReleaseManifest, active: ReleaseManifest) => Operation;
  readonly active: (release: ReleaseManifest) => Operation;
}

interface DriftPort {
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
  readonly isAncestor?: (ancestor: string, descendant: string) => Operation<boolean>;
}

interface DeployOptions {
  readonly forceContract?: boolean;
  readonly checkoutSourceSha?: string;
}

export interface ReleaseOrchestrator {
  readonly adopt: (manifest: ReleaseManifest) => Operation<ReleaseLedger>;
  readonly deploy: (
    candidate: ReleaseManifest,
    options?: DeployOptions,
  ) => Operation<ReleaseLedger>;
  readonly rollback: (targetReleaseId?: string) => Operation<ReleaseLedger>;
  readonly driftCheck: Operation;
}

// Serialize invocations at the caller. Ledger CAS protects transitions, but cannot fence cloud writes.
export function makeReleaseOrchestrator(ports: ReleasePorts): ReleaseOrchestrator {
  return {
    adopt: (manifest) => adopt(ports, manifest),
    deploy: (candidate, options) => deploy(ports, candidate, options),
    rollback: (targetReleaseId) => rollback(ports, targetReleaseId),
    driftCheck: checkDrift(ports),
  };
}

function releaseWithSource(
  proposed: ReleaseManifest,
  known: ReleaseManifest | undefined,
  checkoutSourceSha: string | undefined,
): ReleaseManifest {
  if (proposed.sourceSha !== undefined || checkoutSourceSha === undefined) return proposed;
  if (known !== undefined && known.sourceSha === undefined) return proposed;
  return { ...proposed, sourceSha: checkoutSourceSha };
}

const adopt = Effect.fn("ReleaseOrchestrator.adopt")(function* (
  ports: ReleasePorts,
  manifest: ReleaseManifest,
) {
  const current = yield* ports.ledger.read;
  if (!sameReleaseManifest(current.lkgManifest, manifest)) {
    return yield* ReleaseError.make({
      message: "Release ledger already belongs to a different operation",
    });
  }
  if (current.phase === "idle") return current;
  if (current.phase === "adopting" && sameReleaseManifest(current.candidateManifest, manifest)) {
    return yield* finishAdoption(ports, current);
  }
  return yield* ReleaseError.make({
    message: "Release ledger already belongs to a different operation",
  });
});

const deploy = Effect.fn(function* (
  ports: ReleasePorts,
  proposed: ReleaseManifest,
  options?: DeployOptions,
) {
  const current = yield* ports.ledger.read;
  const ledger = yield* recover(ports, current);
  const isActive = ledger.lkgManifest.releaseId === proposed.releaseId;
  const known = isActive
    ? ledger.lkgManifest
    : Option.getOrUndefined(
        Arr.findFirst(
          [...(ledger.attemptedReleases ?? []), ...ledger.history],
          (entry) => entry.releaseId === proposed.releaseId,
        ),
      );
  const candidate = releaseWithSource(proposed, known, options?.checkoutSourceSha);
  if (known !== undefined) yield* assertSameManifest(known, candidate);
  if (isActive) {
    yield* ports.drift.check(ledger.lkgManifest);
    return ledger;
  }
  yield* ports.drift.check(ledger.lkgManifest, candidate);
  const migration = yield* ports.migrations.preflight?.(candidate) ??
    Effect.map(ports.migrations.pending(candidate), (pending) => ({
      pending,
      contractionPrerequisites: [],
    }));
  const floor = yield* preflightContractions(
    ports,
    ledger,
    candidate,
    migration.contractionPrerequisites,
    options?.forceContract ?? false,
  );
  const operationId = yield* newOperationId;
  // Record the floor in the claim before a migration can commit.
  const { generation: _gen, ...baseFields } = ledger;
  const rollingOut = yield* persist(ports.ledger, ledger.generation, {
    ...baseFields,
    ...(floor !== undefined && { minRollbackSourceSha: floor }),
    phase: "rolling_out",
    operationId,
    attemptedReleases:
      known === undefined
        ? [candidate, ...(ledger.attemptedReleases ?? [])]
        : (ledger.attemptedReleases ?? []),
    candidateManifest: candidate,
  });
  return yield* rollout(ports, rollingOut, candidate, migration.pending).pipe(
    Effect.catchCause((failure) => recoverDeploy(ports, operationId, candidate, failure)),
  );
});

const rollback = Effect.fn(function* (ports: ReleasePorts, targetReleaseId?: string) {
  const current = yield* ports.ledger.read;
  const ledger = yield* recover(ports, current);
  if (targetReleaseId === ledger.lkgManifest.releaseId) return ledger;
  if (targetReleaseId === undefined && current.phase !== "idle") return ledger;
  let refusal: ReleaseError | undefined;
  for (const entry of ledger.history) {
    const requested =
      targetReleaseId === undefined
        ? !Arr.contains(ledger.rollbackExclusions ?? [], entry.releaseId)
        : entry.releaseId === targetReleaseId;
    if (!requested) continue;
    const restorable = yield* Effect.result(ports.alchemy.restorable(entry));
    if (Result.isFailure(restorable)) {
      refusal ??= restorable.failure;
    } else if (yield* meetsRollbackFloor(ports, entry, ledger.minRollbackSourceSha)) {
      return yield* startRollback(ports, ledger, entry);
    }
  }
  return yield* refusal ??
    ReleaseError.make({ message: "Rollback target is absent from eligible release history" });
});

const checkDrift = Effect.fn(function* (ports: ReleasePorts) {
  const before = yield* ports.ledger.read;
  if (before.phase !== "idle") {
    return yield* ReleaseError.make({ message: "Cannot check drift during a release operation" });
  }
  yield* ports.drift.check(before.lkgManifest);
  const after = yield* ports.ledger.read;
  if (after.generation !== before.generation) {
    return yield* ReleaseError.make({ message: "Release ledger changed during drift check" });
  }
});

const assertSameManifest = Effect.fn(function* (known: ReleaseManifest, proposed: ReleaseManifest) {
  if (!sameReleaseManifest(known, proposed)) {
    return yield* ReleaseError.make({
      message: "Release ID already identifies a different manifest",
    });
  }
});

const newOperationId = Effect.sync(() => SecureRandom.uuidV4Unsafe());

const persist = Effect.fn(function* (
  port: ReleaseLedgerPort,
  generation: string,
  state: LedgerState & { readonly operationId: string },
) {
  return yield* port.write(generation, state).pipe(
    Effect.catch((failure) =>
      port.read.pipe(
        // The write failure stays the reported error; the failed re-read goes to the log.
        Effect.catch((reread) =>
          Effect.logWarning("Could not re-read the release ledger", reread).pipe(
            Effect.andThen(Effect.fail(failure)),
          ),
        ),
        Effect.filterOrFail(
          (observed) =>
            observed.generation !== generation &&
            observed.operationId === state.operationId &&
            observed.phase === state.phase,
          () => failure,
        ),
      ),
    ),
  );
});

const recoverDeploy = Effect.fn(function* (
  ports: ReleasePorts,
  operationId: string,
  candidate: ReleaseManifest,
  failure: Cause.Cause<ReleaseError>,
) {
  const recoveryError = Effect.mapError((cause) =>
    ReleaseError.make({ message: "Release and recovery failed", cause: [failure, cause] }),
  );
  const latest = yield* ports.ledger.read.pipe(recoveryError);
  if (latest.operationId !== operationId) {
    return yield* ReleaseError.make({
      message: "Release ledger changed ownership during rollout",
      cause: failure,
    });
  }
  if (latest.phase === "idle" && latest.lkgManifest.releaseId === candidate.releaseId)
    return latest;
  yield* recover(ports, latest).pipe(recoveryError);
  return yield* Effect.failCause(failure);
});

const recover = Effect.fn(function* (ports: ReleasePorts, ledger: ReleaseLedger) {
  switch (ledger.phase) {
    case "idle":
      return ledger;
    case "adopting":
      return yield* finishAdoption(ports, ledger);
    case "rolling_back":
      return yield* finishRollback(ports, ledger, ledger.candidateManifest);
    case "rolling_out":
    case "promoted":
      return yield* startRollback(ports, ledger, ledger.lkgManifest);
  }
});

function invalidateRollbackSoak(
  ledger: ReleaseLedger,
  target: ReleaseManifest,
): Readonly<Record<string, number>> | undefined {
  if (ledger.promotedAt === undefined) return undefined;
  const invalidated = new Set([
    ledger.lkgManifest.releaseId,
    ledger.candidateManifest?.releaseId,
    target.releaseId,
  ]);
  return Record.filter(ledger.promotedAt, (_, id) => !invalidated.has(id));
}

const startRollback = Effect.fn(function* (
  ports: ReleasePorts,
  ledger: ReleaseLedger,
  target: ReleaseManifest,
) {
  const operationId =
    ledger.phase === "idle"
      ? yield* newOperationId
      : (ledger.operationId ?? (yield* newOperationId));
  const promotedAt = invalidateRollbackSoak(ledger, target);
  const { generation: _gen, ...baseFields } = ledger;
  // An activation can switch traffic before the process records promotion.
  const rollingBack = yield* persist(ports.ledger, ledger.generation, {
    ...baseFields,
    ...(promotedAt !== undefined && { promotedAt }),
    phase: "rolling_back",
    operationId,
    attemptedReleases: preserveInterruptedAttempt(ledger),
    candidateManifest: target,
  });
  return yield* finishRollback(ports, rollingBack, target);
});

const preserveInterruptedAttempt = (ledger: ReleaseLedger): readonly ReleaseManifest[] => {
  const prior = ledger.attemptedReleases ?? [];
  if (ledger.phase !== "rolling_out" && ledger.phase !== "promoted") {
    return prior;
  }
  const interrupted = ledger.candidateManifest;
  const known = [ledger.lkgManifest, ...prior, ...ledger.history];
  if (Arr.some(known, (entry) => entry.releaseId === interrupted.releaseId)) return prior;
  return [interrupted, ...prior];
};

const rollout = Effect.fn(function* (
  ports: ReleasePorts,
  ledger: ReleaseLedger,
  candidate: ReleaseManifest,
  pending: number,
) {
  if (pending > 0) {
    yield* ports.snapshots.create(candidate);
    yield* ports.migrations.migrate(candidate);
  }
  yield* ports.alchemy.stage(candidate, ledger.lkgManifest);
  yield* ports.convergence.verify(candidate);
  yield* ports.health.candidate(candidate, ledger.lkgManifest);
  yield* ports.alchemy.activate(candidate);
  const operationId = ledger.operationId ?? (yield* newOperationId);
  const { generation: _gen, ...baseFields } = ledger;
  const promoted = yield* persist(ports.ledger, ledger.generation, {
    ...baseFields,
    phase: "promoted",
    candidateManifest: candidate,
    operationId,
  });
  yield* ports.convergence.verify(candidate);
  yield* ports.health.active(candidate);
  return yield* commit(ports, promoted, candidate);
});

const finishAdoption = Effect.fn("ReleaseOrchestrator.finishAdoption")(function* (
  ports: ReleasePorts,
  ledger: Extract<ReleaseLedger, { readonly phase: "adopting" }>,
) {
  const adoptPort = ports.alchemy.adopt;
  if (adoptPort === undefined) {
    return yield* ReleaseError.make({ message: "Strict Alchemy adoption is unavailable" });
  }
  const target = ledger.candidateManifest;
  yield* requireRollbackFloor(ports, target, ledger.minRollbackSourceSha);
  yield* adoptPort(target);
  yield* ports.convergence.verify(target);
  yield* ports.health.active(target);
  return yield* commit(ports, ledger, target);
});

const finishRollback = Effect.fn(function* (
  ports: ReleasePorts,
  ledger: ReleaseLedger,
  target: ReleaseManifest,
) {
  yield* requireRollbackFloor(ports, target, ledger.minRollbackSourceSha);
  yield* ports.alchemy.activate(target);
  yield* ports.convergence.verify(target);
  yield* ports.health.active(target);
  return yield* commit(ports, ledger, target);
});

const commit = Effect.fn(function* (
  ports: ReleasePorts,
  ledger: ReleaseLedger,
  release: ReleaseManifest,
) {
  const operationId = ledger.operationId ?? (yield* newOperationId);
  const exclusions = Arr.filter(
    ledger.rollbackExclusions ?? [],
    (releaseId) => releaseId !== release.releaseId,
  );
  if (ledger.phase === "rolling_back" && ledger.lkgManifest.releaseId !== release.releaseId) {
    exclusions.push(ledger.lkgManifest.releaseId);
  }
  const { generation: _gen, ...baseFields } = ledger;
  const promotedAt =
    ledger.phase === "promoted"
      ? { ...ledger.promotedAt, [release.releaseId]: yield* Clock.currentTimeMillis }
      : ledger.promotedAt;
  return yield* persist(ports.ledger, ledger.generation, {
    ...baseFields,
    ...(promotedAt !== undefined && { promotedAt }),
    phase: "idle",
    operationId,
    lkgManifest: release,
    candidateManifest: null,
    rollbackExclusions: exclusions,
    history: Arr.filter(
      [ledger.lkgManifest, ...ledger.history],
      (entry) => entry.releaseId !== release.releaseId,
    ),
  });
});
