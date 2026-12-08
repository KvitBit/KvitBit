import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import type { ReleaseLedger, ReleaseManifest } from "./ledger";
import type { ReleasePorts } from "./orchestrator";
import { failure } from "./support";

const soakMillis = 24 * 60 * 60 * 1000;

export const meetsRollbackFloor = Effect.fn(function* (
  ports: ReleasePorts,
  release: ReleaseManifest,
  floor: string | undefined,
) {
  if (floor === undefined || release.sourceSha === floor) return true;
  if (release.sourceSha === undefined || ports.isAncestor === undefined) {
    return false;
  }
  return yield* ports.isAncestor(floor, release.sourceSha);
});

export const requireRollbackFloor = Effect.fn(function* (
  ports: ReleasePorts,
  release: ReleaseManifest,
  floor: string | undefined,
) {
  if (!(yield* meetsRollbackFloor(ports, release, floor))) {
    return yield* failure(`Release ${release.releaseId} is before the schema rollback horizon`);
  }
});

// A soaked release containing the prerequisite (itself or a descendant) satisfies the soak.
// An ancestry lookup that fails (e.g. a history SHA missing locally) skips that release.
const requireSoak = Effect.fn(function* (
  ports: ReleasePorts,
  ledger: ReleaseLedger,
  prerequisite: string,
) {
  const now = yield* Clock.currentTimeMillis;
  for (const release of [ledger.lkgManifest, ...ledger.history]) {
    const promotedAt = ledger.promotedAt?.[release.releaseId];
    if (promotedAt === undefined || now - promotedAt < soakMillis) continue;
    const contains = yield* meetsRollbackFloor(ports, release, prerequisite).pipe(
      Effect.orElseSucceed(() => false),
    );
    if (contains) return;
  }
  return yield* failure(
    `Contraction prerequisite ${prerequisite} needs 24 hours after production promotion`,
  );
});

const advanceFloor = Effect.fn(function* (
  ports: ReleasePorts,
  floor: string | undefined,
  prerequisite: string,
) {
  if (floor === undefined || floor === prerequisite) return prerequisite;
  if (yield* ports.isAncestor?.(floor, prerequisite) ?? Effect.succeed(false)) return prerequisite;
  if (yield* ports.isAncestor?.(prerequisite, floor) ?? Effect.succeed(false)) return floor;
  return yield* failure("Contraction prerequisites must share a release ancestry");
});

export const preflightContractions = Effect.fn(function* (
  ports: ReleasePorts,
  ledger: ReleaseLedger,
  candidate: ReleaseManifest,
  prerequisites: readonly string[],
  forceContract: boolean,
) {
  let floor = ledger.minRollbackSourceSha;
  for (const prerequisite of prerequisites) {
    if (!forceContract) yield* requireSoak(ports, ledger, prerequisite);
    floor = yield* advanceFloor(ports, floor, prerequisite);
  }
  yield* requireRollbackFloor(ports, candidate, floor);
  yield* requireRollbackFloor(ports, ledger.lkgManifest, floor);
  return floor;
});
