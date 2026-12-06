import * as Arr from "effect/Array";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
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

const requireSoak = Effect.fn(function* (ledger: ReleaseLedger, prerequisite: string) {
  const now = yield* Clock.currentTimeMillis;
  const promoted = Arr.findFirst(
    [ledger.lkgManifest, ...ledger.history],
    (release) =>
      release.sourceSha === prerequisite &&
      now - (ledger.promotedAt?.[release.releaseId] ?? now) >= soakMillis,
  );
  if (Option.isNone(promoted)) {
    return yield* failure(
      `Contraction prerequisite ${prerequisite} needs 24 hours after production promotion`,
    );
  }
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
    if (!forceContract) yield* requireSoak(ledger, prerequisite);
    floor = yield* advanceFloor(ports, floor, prerequisite);
  }
  yield* requireRollbackFloor(ports, candidate, floor);
  yield* requireRollbackFloor(ports, ledger.lkgManifest, floor);
  return floor;
});
