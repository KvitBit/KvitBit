import { StorageQuota, StorageUnavailable } from "@kvitbit/ui-port/local";
import AsyncStorage from "@react-native-async-storage/async-storage";
import * as Effect from "effect/Effect";

const full = /quota|SQLITE_FULL|disk is full|no space left/i;
export const legacyMarkerKey = "kvitbit-native:sqlite-import";
export const legacyCall = <A>(work: () => Promise<A>) =>
  Effect.tryPromise({
    try: work,
    catch: (cause) =>
      cause instanceof Error && full.test(cause.message)
        ? StorageQuota.make({})
        : StorageUnavailable.make({ reason: "Legacy storage unavailable. Retry migration." }),
  }).pipe(Effect.uninterruptible);

export const legacyMarker = legacyCall(() => AsyncStorage.getItem(legacyMarkerKey));
