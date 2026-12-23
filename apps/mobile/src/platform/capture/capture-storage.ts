import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Str from "effect/String";
import { fromMobilePromise, runMobileEffect } from "../../runtime/request-intent";
import { PlatformOperationFailed } from "../platform-effect";
import { prefix as PREFIX } from "./capture-keys";
import { isCaptureEphemeral, registerCapturePurgeHook } from "./capture-session";
import type { CaptureStorage } from "./capture-storage-port";

const storage = fromMobilePromise(() => import("@react-native-async-storage/async-storage")).pipe(
  Effect.map((module) => module.default),
);

const keyFor = (scope: string) => `${PREFIX}${scope}`;
const locks = new Map<string, Promise<unknown>>();

const purgeKeys = (predicate: (key: string) => boolean): Promise<void> =>
  runMobileEffect(
    storage.pipe(
      Effect.flatMap((store) =>
        fromMobilePromise(() => store.getAllKeys()).pipe(
          Effect.flatMap((keys) => {
            const matching = Arr.filter(keys, (k) => Str.startsWith(PREFIX)(k) && predicate(k));
            return Effect.forEach(
              matching,
              (key) => fromMobilePromise(() => store.removeItem(key)),
              { concurrency: 1, discard: true },
            );
          }),
        ),
      ),
      Effect.asVoid,
      Effect.orElseSucceed(() => undefined),
    ),
  );

registerCapturePurgeHook({
  purgeAll: () => purgeKeys(() => true),
  purgeOtherUsers: (userId) => purgeKeys((key) => !Str.includes(`"${userId}"`)(key)),
});

const save = Effect.fn("CaptureStorage.save")(function* (
  scope: string,
  value: string,
  previous: string,
) {
  if (isCaptureEphemeral()) {
    return yield* PlatformOperationFailed.make({
      cause: "Capture persistence disabled in shared-device mode",
    });
  }
  const store = yield* storage;
  const key = keyFor(scope);
  const latest = (yield* fromMobilePromise(() => store.getItem(key))) ?? "[]";
  if (latest !== previous)
    return yield* PlatformOperationFailed.make({ cause: "Receipt queue changed while saving" });
  yield* fromMobilePromise(() => store.setItem(key, value));
});

/** Fallback storage used by non-native test runners; native runtimes supply SQLite via CaptureRuntime. */
export const captureStorage: CaptureStorage = {
  load: (scope) =>
    runMobileEffect(
      storage.pipe(
        Effect.flatMap((store) => fromMobilePromise(() => store.getItem(keyFor(scope)))),
      ),
    ),
  save: (scope, value, previous) => runMobileEffect(save(scope, value, previous)),
  lock: (scope, work) => {
    const previous = locks.get(scope);
    const wait =
      previous === undefined ? Effect.yieldNow : Effect.ignore(fromMobilePromise(() => previous));
    const clear = Effect.sync(() => {
      if (locks.get(scope) === next) locks.delete(scope);
    });
    const next: ReturnType<typeof work> = runMobileEffect(
      wait.pipe(Effect.andThen(fromMobilePromise(work)), Effect.ensuring(clear)),
    );
    locks.set(scope, next);
    return next;
  },
};
