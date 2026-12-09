/**
 * Native `KeyValue` backed by `@react-native-async-storage/async-storage`.
 */

import { KeyValue, type KeyValueShape } from "@kvitbit/ui-port/local";
import AsyncStorage from "@react-native-async-storage/async-storage";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

const PREFIX = "kvitbit-native:kv:";

const shape: KeyValueShape = {
  get: (key) =>
    Effect.tryPromise({
      try: () => AsyncStorage.getItem(`${PREFIX}${key}`),
      catch: () => null,
    }).pipe(
      Effect.map(Option.fromNullishOr),
      Effect.orElseSucceed(() => Option.none<string>()),
    ),
  set: (key, value) =>
    Effect.tryPromise({
      try: () => AsyncStorage.setItem(`${PREFIX}${key}`, value),
      catch: () => undefined,
    }).pipe(Effect.ignore),
  remove: (key) =>
    Effect.tryPromise({
      try: () => AsyncStorage.removeItem(`${PREFIX}${key}`),
      catch: () => undefined,
    }).pipe(Effect.ignore),
};

export const defaultLayer: Layer.Layer<KeyValue> = Layer.succeed(KeyValue)(shape);
