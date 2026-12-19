/**
 * `KeyValue` on `localStorage` and `sessionStorage` (ui-port-contracts 5.4). Reading either
 * property can throw (`SecurityError` with storage disabled) and writes can hit the quota, so
 * every access runs inside `Effect.try`: preferences tolerate failed reads and writes.
 * Cleanup checks must distinguish a failed read from a missing key.
 */

import { KeyValue, type KeyValueService } from "@kvitbit/ui-port/local";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Str from "effect/String";

// The two apps share session epochs but clean up different IndexedDB databases.
const keyForPwa = (key: string) =>
  Str.startsWith("kvitbit.cleanup:")(key) || Str.startsWith("kvitbit.redact:")(key)
    ? `kvitbit-pwa:${key}`
    : key;

type Area = "local" | "session";

/** Storage accessors, read lazily because the property access itself may throw. */
export interface KeyValueEnvironment {
  readonly local: () => Storage | undefined;
  readonly session: () => Storage | undefined;
}

export const browserKeyValueEnvironment: KeyValueEnvironment = {
  local: () => globalThis.localStorage,
  session: () => globalThis.sessionStorage,
};

const make = (environment: KeyValueEnvironment): KeyValueService => {
  const using = <A>(area: Area, use: (storage: Storage) => A) =>
    Effect.try({
      try: () => {
        const storage = area === "local" ? environment.local() : environment.session();
        return storage === undefined ? Option.none<A>() : Option.some(use(storage));
      },
      catch: () => "storage unavailable",
    }).pipe(Effect.orElseSucceed(Option.none<A>));
  return {
    localPresence: (key) => using("local", (storage) => storage.getItem(keyForPwa(key)) !== null),
    get: (area, key) =>
      using(area, (storage) => storage.getItem(keyForPwa(key))).pipe(
        Effect.map(Option.flatMap(Option.fromNullishOr)),
      ),
    set: (area, key, value) =>
      Effect.asVoid(using(area, (storage) => storage.setItem(keyForPwa(key), value))),
    remove: (area, key) =>
      Effect.asVoid(using(area, (storage) => storage.removeItem(keyForPwa(key)))),
  };
};

export const defaultKeyValue: KeyValueService = make(browserKeyValueEnvironment);

export const layer = (
  environment: KeyValueEnvironment = browserKeyValueEnvironment,
): Layer.Layer<KeyValue> => Layer.succeed(KeyValue)(make(environment));

export const defaultLayer: Layer.Layer<KeyValue> = Layer.succeed(KeyValue)(defaultKeyValue);
