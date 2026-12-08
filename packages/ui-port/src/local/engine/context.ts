/**
 * The engine's shared state and its post-commit notification path. Every store change reaches
 * this tab's subscribers, the optional `Reactivity` keys and other tabs only after its
 * transaction committed (ADR-0014 invariant 3).
 */

import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Ref from "effect/Ref";
import type * as Reactivity from "effect/reactivity/Reactivity";
import type * as Scope from "effect/Scope";
import type * as Semaphore from "effect/Semaphore";
import * as SubscriptionRef from "effect/SubscriptionRef";

import { UiError } from "../../api/errors";
import { OutboxReducer } from "../outbox";
import type {
  KeyValueShape,
  LocalClockShape,
  LocalCoordinationShape,
  LocalPersistenceShape,
  LocalRemoteShape,
  ScopeStorage,
  StorageError,
  StoreNotice,
} from "../ports";
import { databaseName, type StorageScope } from "../schema";
import type { LocalChange, SyncStatus } from "../store";
import type { Drained } from "./drain";

export interface Engine {
  readonly persistence: LocalPersistenceShape;
  readonly coordination: LocalCoordinationShape;
  readonly remote: LocalRemoteShape;
  readonly keyValue: KeyValueShape;
  readonly clock: LocalClockShape;
  readonly reactivity: Option.Option<Reactivity.Reactivity>;
  readonly user: Ref.Ref<Option.Option<string>>;
  /** A 401 or a lost session paused the drainer until the next `activate`. */
  readonly paused: Ref.Ref<boolean>;
  readonly readOnly: Ref.Ref<boolean>;
  readonly updatePending: Ref.Ref<boolean>;
  readonly persisted: Ref.Ref<boolean>;
  readonly generation: Ref.Ref<number>;
  /** Workspaces this tab read since sign-in; the periodic sync follows them. */
  readonly active: Ref.Ref<ReadonlySet<string>>;
  /** Recent drain results by intent id, so a write drained by another drain still answers. */
  readonly settled: Ref.Ref<ReadonlyMap<string, Drained>>;
  readonly changes: PubSub.PubSub<LocalChange>;
  readonly status: SubscriptionRef.SubscriptionRef<SyncStatus>;
  /** One drain at a time in this tab; Web Locks serialise across tabs. */
  /** One feed sync at a time per tab: the tick and a page's `sync` would interleave pages. */
  readonly syncGate: Semaphore.Semaphore;
  readonly drainGate: Semaphore.Semaphore;
  /** Background work (syncs after online writes, drains after resolve) runs in the layer scope. */
  readonly fibers: Scope.Scope;
}

/** The Workspace's cache scope; none when signed out or paused (no session vouches for it). */
const workspaceScope = (engine: Engine, workspaceId: string) =>
  Effect.map(
    Effect.all([Ref.get(engine.user), Ref.get(engine.paused)], { concurrency: 1 }),
    ([user, paused]) =>
      Option.map(
        Option.filter(user, () => !paused),
        (userId): StorageScope => ({ _tag: "Workspace", userId, workspaceId }),
      ),
  );

const accountScope = (engine: Engine) =>
  Effect.map(
    Ref.get(engine.user),
    Option.map((userId): StorageScope => ({ _tag: "Account", userId })),
  );

/** Opens a scope's storage, recording a version change as read-only mode. */
const openStorage = (
  engine: Engine,
  scope: StorageScope,
): Effect.Effect<ScopeStorage, StorageError> =>
  engine.persistence
    .open(scope)
    .pipe(
      Effect.tapError((error) =>
        Effect.when(
          Ref.set(engine.readOnly, true),
          Effect.succeed(error._tag === "StorageVersionChanged"),
        ),
      ),
    );

/**
 * A scope's storage for reads and sync: a cache commit that lands after the tab paused (a lost
 * or switched session) is dropped, so no reply fetched under the old cookie is kept.
 */
const cacheStorage = (engine: Engine, scope: StorageScope) =>
  Effect.map(
    openStorage(engine, scope),
    (storage): ScopeStorage => ({
      ...storage,
      commitCache: (plan) =>
        Effect.flatMap(Ref.get(engine.paused), (paused) =>
          paused ? Effect.void : storage.commitCache(plan),
        ),
    }),
  );

/** A storage failure a page sees: storage is local plumbing, so it reads as unexpected. */
const storageFailure = (_error: StorageError): UiError => UiError.unexpected();

const storeOf = (change: LocalChange): StoreNotice["store"] =>
  change._tag === "Cache" ? "cache" : "outbox";

const reactivityKeys = (change: LocalChange): ReadonlyArray<string> => {
  const database = databaseName(change.scope);
  if (change._tag === "Outbox") return [`${database}:outbox`];
  return [`${database}:cache`, ...Arr.map(change.collections, (c) => `${database}:${c}`)];
};

/** In-tab subscribers and `Reactivity`, after commit. */
const announce = Effect.fn("LocalEngine.announce")(function* (engine: Engine, change: LocalChange) {
  yield* PubSub.publish(engine.changes, change);
  if (Option.isSome(engine.reactivity)) {
    yield* engine.reactivity.value.invalidate(reactivityKeys(change));
  }
  if (change._tag === "Outbox") yield* refreshStatus(engine);
});

/** `announce`, then a notice to other tabs (store name and generation, never data). */
const publish = Effect.fn("LocalEngine.publish")(function* (engine: Engine, change: LocalChange) {
  yield* announce(engine, change);
  const generation = yield* Ref.updateAndGet(engine.generation, (n) => n + 1);
  yield* engine.coordination.notify({
    database: databaseName(change.scope),
    store: storeOf(change),
    generation,
  });
});

const userScopes = Effect.fn("LocalEngine.userScopes")(function* (engine: Engine) {
  const user = yield* Ref.get(engine.user);
  if (Option.isNone(user)) return Arr.empty<StorageScope>();
  // fail closed: a listing error must not read as "no scopes" (sign-out, the online guard)
  const scopes = yield* engine.persistence.scopes;
  return Arr.filter(scopes, (scope) => scope.userId === user.value);
});

/** Every intent of the signed-in user, across scopes; an unreadable scope fails the whole read. */
const allIntents = Effect.fn("LocalEngine.allIntents")(function* (engine: Engine) {
  const scopes = yield* userScopes(engine);
  const rows = yield* Effect.forEach(
    scopes,
    (scope) => openStorage(engine, scope).pipe(Effect.flatMap((storage) => storage.readOutbox)),
    { concurrency: 4 },
  );
  return Arr.flatten(rows);
});

const syncMode = (engine: Engine) =>
  Effect.map(Ref.get(engine.readOnly), (readOnly): SyncStatus["mode"] => {
    if (readOnly) return "readOnly";
    return engine.coordination.locksAvailable ? "queueing" : "readThrough";
  });

/** Recomputes the shell status; an unreadable outbox keeps the last counts. */
const refreshStatus = Effect.fn("LocalEngine.refreshStatus")(function* (engine: Engine) {
  const read = yield* Effect.option(allIntents(engine));
  if (Option.isNone(read)) return;
  const intents = read.value;
  const status: SyncStatus = {
    mode: yield* syncMode(engine),
    unsynced: intents.length,
    attention: Arr.filter(intents, OutboxReducer.needsAttention).length,
    updatePending: yield* Ref.get(engine.updatePending),
    needsSession: yield* Ref.get(engine.paused),
  };
  yield* SubscriptionRef.set(engine.status, status);
});

export const EngineContext = {
  workspaceScope,
  accountScope,
  cacheStorage,
  openStorage,
  storageFailure,
  announce,
  publish,
  userScopes,
  allIntents,
  syncMode,
  refreshStatus,
} as const;
