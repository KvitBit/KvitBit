import { StorageVersionChanged } from "@kvitbit/ui-port/local";
import * as Effect from "effect/Effect";
import { legacySource } from "../../local/legacy-fence";
import { sqliteLocks } from "../../local/sqlite-lock";
import { captureLock } from "./capture-lock";

// Share the import lock, including file staging and session cleanup. A partially
// upgraded install must never reopen the legacy queue or delete SQLite's files.
export const guardLegacyCapture =
  (locks: typeof sqliteLocks) =>
  <A, E>(work: Effect.Effect<A, E>) => {
    const guarded = Effect.gen(function* () {
      if ((yield* legacySource.marker) !== null)
        return yield* StorageVersionChanged.make({ readOnly: true });
      return yield* work;
    });
    return locks.locksAvailable ? captureLock(locks)(guarded) : guarded;
  };

export const legacyCapture = guardLegacyCapture(sqliteLocks);
