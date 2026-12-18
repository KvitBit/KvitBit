/**
 * `LocalPersistence` on IndexedDB: one database per scope (`databaseNameFor`, ADR-0014 invariant
 * 5), one shared connection per database. Only databases with the caller's `BrowserNamespace`
 * prefix are listed or deleted, so web (`kvitbit-web:`), PWA (`kvitbit-pwa:`), and
 * `kvitbit-expense-capture` on the same origin never touch each other.
 */

import {
  LocalPersistence,
  type LocalPersistenceShape,
  type PersistenceEvent,
  type StorageError,
  type StorageScope,
} from "@kvitbit/ui-port/local";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Fn from "effect/Function";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as PubSub from "effect/PubSub";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as Str from "effect/String";

import { readBrowser } from "../browser";
import { type BrowserNamespace, databaseNameFor } from "../namespace";
import { type Connection, makeConnection } from "./connection";
import { classify, type IdbError, isConnectionLost, unavailable } from "./errors";
import { makeRegistry, type Registry } from "./registry";
import { IdbRequest } from "./request";
import { scopeStorage } from "./scope-storage";

/**
 * The browser objects the adapter uses; tests pass fakes. A property may throw when read, so
 * `make` reads each one through `readBrowser` and a throw means the object is absent.
 */
export interface IdbEnvironment {
  readonly indexedDB: IDBFactory | undefined;
  readonly storage: { readonly persist: () => Promise<boolean> } | undefined;
}

/** The browser's own objects, read on each access (getters), so a throw reaches `readBrowser`. */
export const browserIdbEnvironment = (): IdbEnvironment => ({
  get indexedDB() {
    return globalThis.indexedDB;
  },
  get storage() {
    const navigator: Navigator | undefined = globalThis.navigator;
    return navigator?.storage;
  },
});

/** `<prefix><userId>:<workspaceId>` or `<prefix><userId>:account` back to its scope. */
const parseScopeImpl = (namespace: BrowserNamespace, name: string): Option.Option<StorageScope> => {
  if (!Str.startsWith(namespace.databasePrefix)(name)) return Option.none();
  const rest = Str.slice(namespace.databasePrefix.length)(name);
  const cut = Option.getOrElse(Str.lastIndexOf(":")(rest), () => -1);
  const userId = Str.slice(0, cut)(rest);
  const last = Str.slice(cut + 1)(rest);
  if (cut <= 0 || last === "") return Option.none();
  return Option.some(
    last === "account"
      ? { _tag: "Account", userId }
      : { _tag: "Workspace", userId, workspaceId: last },
  );
};

export const parseScope: {
  (name: string): (namespace: BrowserNamespace) => Option.Option<StorageScope>;
  (namespace: BrowserNamespace, name: string): Option.Option<StorageScope>;
} = Fn.dual(2, parseScopeImpl);

/** `LocalPersistence` over the given (default: the browser's) IndexedDB for `namespace`. */
export const persistenceLayer = ({
  namespace,
  environment,
}: {
  readonly namespace: BrowserNamespace;
  readonly environment?: IdbEnvironment | undefined;
}): Layer.Layer<LocalPersistence> =>
  Layer.effect(LocalPersistence)(
    Effect.suspend(() => make(namespace, environment ?? browserIdbEnvironment())),
  );

const make = Effect.fn("LocalIdb.persistence")(function* (
  namespace: BrowserNamespace,
  environment: IdbEnvironment,
) {
  const pubsub = yield* PubSub.unbounded<PersistenceEvent>();
  const events = Stream.fromPubSub(pubsub);
  const storage = yield* readBrowser(() => environment.storage);
  const persist = persistWith(storage);
  // Without a readable IndexedDB the engine runs network-only (ADR-0014): every open fails.
  const factory = yield* readBrowser(() => environment.indexedDB);
  if (factory === undefined) return { ...missing, events, persist };
  const scopes = yield* openScopes(namespace, factory, (event) => {
    PubSub.publishUnsafe(pubsub, event);
  });
  const persistence: LocalPersistenceShape = { ...scopes, events, persist };
  return persistence;
});

type ScopeOperations = Pick<LocalPersistenceShape, "open" | "drop" | "scopes">;

const missing: ScopeOperations = {
  open: () => Effect.fail(unavailable("IndexedDB is unavailable")),
  drop: () => Effect.fail(unavailable("IndexedDB is unavailable")),
  scopes: Effect.fail(unavailable("IndexedDB is unavailable")),
};

/** `navigator.storage.persist()`: advisory, so a refusal or a missing API changes nothing. */
const persistWith = (storage: IdbEnvironment["storage"]): Effect.Effect<void> =>
  Effect.suspend(() =>
    storage === undefined
      ? Effect.void
      : Effect.ignore(Effect.tryPromise({ try: () => storage.persist(), catch: classify })),
  );

interface Scopes {
  readonly namespace: BrowserNamespace;
  readonly factory: IDBFactory;
  /** `null` when `indexedDB.databases()` lists the names itself. */
  readonly registry: Registry | null;
  readonly connections: Map<string, Connection>;
  readonly publish: (event: PersistenceEvent) => void;
}

const openScopes = Effect.fn("LocalIdb.scopes")(function* (
  namespace: BrowserNamespace,
  factory: IDBFactory,
  publish: (event: PersistenceEvent) => void,
) {
  const lock = yield* Semaphore.make(1);
  const registry = Predicate.isFunction(factory.databases)
    ? null
    : makeRegistry({ factory, registryName: namespace.registryName });
  const state: Scopes = { namespace, factory, registry, connections: new Map(), publish };
  yield* Effect.addFinalizer(() =>
    Effect.forEach(state.connections.values(), (connection) => connection.close, {
      concurrency: 1,
      discard: true,
    }),
  );
  const operations: ScopeOperations = {
    open: (scope) =>
      lock
        .withPermits(1)(connectionFor(state, scope))
        .pipe(
          Effect.tap((connection) => connection.ready),
          Effect.map(scopeStorage),
        ),
    drop: (scope) => lock.withPermits(1)(dropScope(state, scope)).pipe(Effect.mapError(toStorage)),
    scopes: Effect.map(listNames(state), (names) =>
      Arr.getSomes(Arr.map(names, (name) => parseScope(namespace, name))),
    ),
  };
  return operations;
});

const connectionFor = Effect.fn("LocalIdb.connectionFor")(function* (
  state: Scopes,
  scope: StorageScope,
) {
  const name = databaseNameFor(state.namespace, scope);
  const existing = state.connections.get(name);
  if (existing !== undefined) return existing;
  const registry = state.registry;
  const connection = yield* makeConnection({
    factory: state.factory,
    name,
    scope,
    publish: state.publish,
    opened: registry === null ? Effect.void : Effect.ignore(registry.record(name)),
  });
  state.connections.set(name, connection);
  return connection;
});

const dropScope = Effect.fn("LocalIdb.drop")(function* (state: Scopes, scope: StorageScope) {
  const name = databaseNameFor(state.namespace, scope);
  const connection = state.connections.get(name);
  state.connections.delete(name);
  if (connection !== undefined) yield* connection.close;
  yield* IdbRequest.remove(state.factory, name, (pending) =>
    state.publish({ _tag: "UpdatePending", pending }),
  );
  if (state.registry !== null) yield* state.registry.forget(name);
});

const listNames = (state: Scopes): Effect.Effect<ReadonlyArray<string>, StorageError> => {
  const registry = state.registry;
  const names =
    registry === null
      ? Effect.tryPromise({ try: () => state.factory.databases(), catch: classify }).pipe(
          Effect.map((infos) =>
            Arr.getSomes(Arr.map(infos, (info) => Option.fromNullishOr(info.name))),
          ),
        )
      : registry.names;
  return Effect.mapError(names, toStorage);
};

const toStorage = (error: IdbError): StorageError =>
  isConnectionLost(error) ? unavailable(error.reason) : error;
