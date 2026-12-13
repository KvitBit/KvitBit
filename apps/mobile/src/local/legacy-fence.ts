import {
  StorageAborted,
  type StorageError,
  StorageQuota,
  StorageUnavailable,
  StorageVersionChanged,
} from "@kvitbit/ui-port/local";
import AsyncStorage from "@react-native-async-storage/async-storage";
import * as Effect from "effect/Effect";
import type { LegacySource } from "./legacy-import";
import type { SqliteLocks } from "./sqlite-lock-factory";

const full = /quota|SQLITE_FULL|disk is full|no space left/i;
const marker = "kvitbit-native:sqlite-import";
export const legacyCall = <A>(work: () => Promise<A>) =>
  Effect.tryPromise({
    try: work,
    catch: (cause) =>
      cause instanceof Error && full.test(cause.message)
        ? StorageQuota.make({})
        : StorageUnavailable.make({ reason: "Legacy storage unavailable. Retry migration." }),
  }).pipe(Effect.uninterruptible);

export interface ImportSource extends LegacySource {
  readonly marker: Effect.Effect<string | null, StorageError>;
  readonly mark: (phase: "frozen" | "sealed") => Effect.Effect<void, StorageError>;
}
export const legacySource: ImportSource = {
  keys: legacyCall(() => AsyncStorage.getAllKeys()),
  get: (key) => legacyCall(() => AsyncStorage.getItem(key)),
  remove: (key) => legacyCall(() => AsyncStorage.removeItem(key)),
  marker: legacyCall(() => AsyncStorage.getItem(marker)),
  mark: (phase) => legacyCall(() => AsyncStorage.setItem(marker, phase)),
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
