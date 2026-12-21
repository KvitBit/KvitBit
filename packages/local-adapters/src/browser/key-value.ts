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

import type { BrowserNamespace } from "./namespace";

type Area = "local" | "session";

/** Storage accessors, read lazily because the property access itself may throw. */
export interface KeyValueEnvironment {
  readonly local: () => Storage | undefined;
  readonly session: () => Storage | undefined;
}

const browserKeyValueEnvironment: KeyValueEnvironment = {
  local: () => globalThis.localStorage,
  session: () => globalThis.sessionStorage,
};

const make = (namespace: BrowserNamespace, environment: KeyValueEnvironment): KeyValueService => {
  const using = <A>(area: Area, use: (storage: Storage) => A) =>
    Effect.try({
      try: () => {
        const storage = area === "local" ? environment.local() : environment.session();
        return storage === undefined ? Option.none<A>() : Option.some(use(storage));
      },
      catch: () => "storage unavailable",
    }).pipe(Effect.orElseSucceed(Option.none<A>));
  return {
    localPresence: (key) =>
      using("local", (storage) => storage.getItem(namespace.key(key)) !== null),
    get: (area, key) =>
      using(area, (storage) => storage.getItem(namespace.key(key))).pipe(
        Effect.map(Option.flatMap(Option.fromNullishOr)),
      ),
    set: (area, key, value) =>
      Effect.asVoid(using(area, (storage) => storage.setItem(namespace.key(key), value))),
    remove: (area, key) =>
      Effect.asVoid(using(area, (storage) => storage.removeItem(namespace.key(key)))),
  };
};

export const makeKeyValue = ({
  namespace,
  environment = browserKeyValueEnvironment,
}: {
  readonly namespace: BrowserNamespace;
  readonly environment?: KeyValueEnvironment | undefined;
}): KeyValueService => make(namespace, environment);

export const keyValueLayer = ({
  namespace,
  environment = browserKeyValueEnvironment,
}: {
  readonly namespace: BrowserNamespace;
  readonly environment?: KeyValueEnvironment | undefined;
}): Layer.Layer<KeyValue> => Layer.succeed(KeyValue)(make(namespace, environment));
