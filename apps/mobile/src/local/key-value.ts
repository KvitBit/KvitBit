/**
 * Native `KeyValue`: `"local"` persists in `@react-native-async-storage/async-storage` under
 * `kvitbit-native:kv:local:<key>`; `"session"` stays in process memory for the app lifetime.
 */

import { KeyValue, type KeyValueService } from "@kvitbit/ui-port/local";
import AsyncStorage from "@react-native-async-storage/async-storage";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

const PREFIX = "kvitbit-native:kv:local:";
const sessionMemory = new Map<string, string>();

const readLocal = (key: string) =>
  Effect.tryPromise({
    try: () => AsyncStorage.getItem(`${PREFIX}${key}`),
    catch: () => "storage unavailable",
  });

const shape: KeyValueService = {
  localPresence: (key) =>
    readLocal(key).pipe(
      Effect.map((value) => value !== null),
      Effect.option,
    ),
  get: (area, key) =>
    area === "session"
      ? Effect.sync(() => Option.fromNullishOr(sessionMemory.get(key)))
      : readLocal(key).pipe(
          Effect.map(Option.fromNullishOr),
          Effect.orElseSucceed(() => Option.none<string>()),
        ),
  set: (area, key, value) =>
    area === "session"
      ? Effect.sync(() => {
          sessionMemory.set(key, value);
        })
      : Effect.tryPromise({
          try: () => AsyncStorage.setItem(`${PREFIX}${key}`, value),
          catch: () => undefined,
        }).pipe(Effect.ignore),
  remove: (area, key) =>
    area === "session"
      ? Effect.sync(() => {
          sessionMemory.delete(key);
        })
      : Effect.tryPromise({
          try: () => AsyncStorage.removeItem(`${PREFIX}${key}`),
          catch: () => undefined,
        }).pipe(Effect.ignore),
};

export const defaultKeyValue: KeyValueService = shape;

export const defaultLayer: Layer.Layer<KeyValue> = Layer.succeed(KeyValue)(defaultKeyValue);
