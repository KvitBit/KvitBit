/**
 * Injected key-value persistence seam for mobile features, runtime, and workspace code.
 * Wraps `@react-native-async-storage/async-storage` inside `src/platform` so callers never
 * import AsyncStorage directly and tests can inject or intercept storage cleanly.
 */
import AsyncStorage from "@react-native-async-storage/async-storage";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { createContext, useContext } from "react";

export class KeyValueStorageError extends Schema.TaggedError<
  KeyValueStorageError,
  { readonly brand: unique symbol }
>()("KeyValueStorageError", {
  cause: Schema.Unknown,
}) {}

export interface RawKeyValueBackend {
  readonly getItem: (key: string) => Promise<string | null>;
  readonly setItem: (key: string, value: string) => Promise<void>;
  readonly removeItem: (key: string) => Promise<void>;
}

export interface KeyValueStorage {
  readonly get: (key: string) => Effect.Effect<Option.Option<string>, KeyValueStorageError>;
  readonly set: (key: string, value: string) => Effect.Effect<void, KeyValueStorageError>;
  readonly remove: (key: string) => Effect.Effect<void, KeyValueStorageError>;
}

const wrapStorageCall = <A>(run: () => Promise<A>): Effect.Effect<A, KeyValueStorageError> =>
  Effect.tryPromise({
    try: () => run(),
    catch: (cause) => KeyValueStorageError.make({ cause }),
  });

export const makeKeyValueStorage = (backend: RawKeyValueBackend): KeyValueStorage => ({
  get: (key) => wrapStorageCall(() => backend.getItem(key)).pipe(Effect.map(Option.fromNullishOr)),
  set: (key, value) => wrapStorageCall(() => backend.setItem(key, value)),
  remove: (key) => wrapStorageCall(() => backend.removeItem(key)),
});

/** Default persisted storage backed by React Native AsyncStorage. */
export const defaultKeyValueStorage: KeyValueStorage = makeKeyValueStorage({
  getItem: (key) => AsyncStorage.getItem(key),
  setItem: (key, value) => AsyncStorage.setItem(key, value),
  removeItem: (key) => AsyncStorage.removeItem(key),
});

export const KeyValueStorageContext = createContext<KeyValueStorage>(defaultKeyValueStorage);

export const useKeyValueStorage = (): KeyValueStorage => useContext(KeyValueStorageContext);
