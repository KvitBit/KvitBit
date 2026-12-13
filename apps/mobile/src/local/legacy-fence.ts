import { StorageAborted, type StorageError, StorageVersionChanged } from "@kvitbit/ui-port/local";
import AsyncStorage from "@react-native-async-storage/async-storage";
import * as Effect from "effect/Effect";
import { legacyCall, legacyMarker, legacyMarkerKey } from "../platform/legacy-storage";
import type { SqliteLocks } from "../platform/sqlite-lock-factory";
import type { LegacySource } from "./legacy-import";
export interface ImportSource extends LegacySource {
  readonly marker: Effect.Effect<string | null, StorageError>;
  readonly mark: (phase: "frozen" | "sealed") => Effect.Effect<void, StorageError>;
}
export const legacySource: ImportSource = {
  keys: legacyCall(() => AsyncStorage.getAllKeys()),
  get: (key) => legacyCall(() => AsyncStorage.getItem(key)),
  remove: (key) => legacyCall(() => AsyncStorage.removeItem(key)),
  marker: legacyMarker,
  mark: (phase) => legacyCall(() => AsyncStorage.setItem(legacyMarkerKey, phase)),
};

export const exclusive =
  (locks: SqliteLocks) =>
  <A>(work: Effect.Effect<A, StorageError>) =>
    locks
      .withLock("local-store-cutover", { wait: true }, work)
      .pipe(
        Effect.flatMap((result) =>
          result._tag === "Acquired"
            ? Effect.succeed(result.value)
            : Effect.fail(StorageAborted.make({ reason: "Cannot lock local storage. Retry." })),
        ),
      );

export const legacyAccess =
  (locks: SqliteLocks) =>
  <A>(work: Effect.Effect<A, StorageError>) => {
    const guarded = legacySource.marker.pipe(
      Effect.flatMap((value) =>
        value === null ? work : Effect.fail(StorageVersionChanged.make({ readOnly: true })),
      ),
    );
    // Older binaries without the module cannot run the importer.
    return locks.locksAvailable ? guarded.pipe(Effect.uninterruptible, exclusive(locks)) : guarded;
  };
