/**
 * The engine's shared state and its post-commit notification path. Every store change reaches
 * this tab's subscribers, the optional `Reactivity` keys and other tabs only after its
 * transaction committed (ADR-0014 invariant 3).
 */

import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Order from "effect/Order";
import * as PubSub from "effect/PubSub";
import * as Ref from "effect/Ref";
import type * as Reactivity from "effect/reactivity/Reactivity";
import type * as Scope from "effect/Scope";
import type * as Semaphore from "effect/Semaphore";
import * as Str from "effect/String";
import * as SubscriptionRef from "effect/SubscriptionRef";

import { UiError } from "../../api/errors";
import { CachePlanner } from "../cache";
import { OutboxReducer } from "../outbox";
import type {
  CachePlan,
  KeyValueService,
  LocalClockService,
  LocalCoordinationService,
  LocalPersistenceService,
  LocalRemoteService,
  LockOutcome,
  ScopeStorage,
  StorageError,
  StoreNotice,
} from "../ports";
import { isDeferredIntent } from "../presentation";
import type { QueryIndex } from "../query-index";
import { type CachedCollection, databaseName, type StorageScope } from "../schema";
import type { BackfillStatus, LocalChange, SyncStatus } from "../store";
import type { Drained } from "./drain";
import { type makeTracking, Tracking } from "./tracking";

/**
 * Atomic session state for one tab: no interleaving can observe partial user, mode, pause, or
 * session boundary transitions.
 */
export type SessionState =
  | { readonly _tag: "SignedOut"; readonly paused: boolean; readonly sessionAt: number }
  | {
      readonly _tag: "Active";
      readonly userId: string;
      readonly mode: "stored" | "ephemeral";
      readonly paused: boolean;
      readonly sessionAt: number;
    };

export const sessionUser = (state: SessionState): Option.Option<string> =>
  state._tag === "Active" ? Option.some(state.userId) : Option.none();

const sessionStoredUser = (state: SessionState): Option.Option<string> =>
  state._tag === "Active" && state.mode === "stored" ? Option.some(state.userId) : Option.none();

export const isEphemeralSession = (state: SessionState): boolean =>
  state._tag === "Active" && state.mode === "ephemeral";

export interface RecentWriteState {
  readonly seq: number;
  readonly creates: ReadonlyMap<string, ReadonlyMap<string, number>>;
  readonly updates: ReadonlyMap<string, ReadonlyMap<string, number>>;
}

export const emptyRecentWrites: RecentWriteState = {
  seq: 0,
  creates: new Map(),
  updates: new Map(),
};

export interface Engine {
  readonly push: Effect.Success<ReturnType<typeof makeTracking>>;
  readonly persistence: LocalPersistenceService;
  readonly coordination: LocalCoordinationService;
  readonly remote: LocalRemoteService;
  readonly keyValue: KeyValueService;
  readonly clock: LocalClockService;
  readonly reactivity: Option.Option<Reactivity.Reactivity>;
  /** Atomic session state: user, stored/ephemeral mode, pause flag and latest session boundary. */
  readonly session: Ref.Ref<SessionState>;
  readonly readOnly: Ref.Ref<boolean>;
  readonly updatePending: Ref.Ref<boolean>;
  readonly persisted: Ref.Ref<boolean>;
  readonly generation: Ref.Ref<number>;
  readonly queryIndexes: Map<string, QueryIndex>;
  readonly coverage: Ref.Ref<ReadonlyMap<string, BackfillStatus>>;
  /** Workspaces this tab read since sign-in; the periodic sync follows them. */
  readonly active: Ref.Ref<ReadonlySet<string>>;
  /** In-flight stale reads, shared by mounted subscribers in this tab. */
  readonly refreshing: Ref.Ref<ReadonlySet<string>>;
  /** Recent drain results by intent id, so a write drained by another drain still answers. */
  readonly settled: Ref.Ref<ReadonlyMap<string, Drained>>;
  readonly changes: PubSub.PubSub<LocalChange>;
  readonly status: SubscriptionRef.SubscriptionRef<SyncStatus>;
  /** Held by `activate`: a write waits for an activation in flight instead of seeing its pause. */
  readonly activation: Semaphore.Semaphore;
  /** One drain at a time in this tab; Web Locks serialise across tabs. */
  readonly drainGate: Semaphore.Semaphore;
  /** One feed sync at a time per tab: the tick and a page's `sync` would interleave pages. */
  readonly syncGate: Semaphore.Semaphore;
  /** Background work (syncs after online writes, drains after resolve) runs in the layer scope. */
  readonly fibers: Scope.Scope;
  /** In-memory ref-counted intent ids currently inside an interactive bounded drain wait (ADR-0018). */
  readonly awaited: Ref.Ref<ReadonlyMap<string, number>>;
  /** Freshly confirmed creates/updates kept visible until the next list fetch covers them. */
  readonly recentWrites: Ref.Ref<RecentWriteState>;
}

/** Waits until no `activate` runs in this tab, so a write sees the session it settles on. */
const settled = (engine: Engine) => engine.activation.withPermits(1)(Effect.void);

/** The user whose databases this tab may write; none when signed out or on a shared device. */
const storedUser = (engine: Engine) => engine.session.pipe(Ref.get, Effect.map(sessionStoredUser));

/** The Workspace's cache scope; none when signed out or paused (no session vouches for it). */
const requestScope = Effect.fn("LocalEngine.requestScope")(function* (
  engine: Engine,
  workspaceId: string,
) {
  const state = yield* Ref.get(engine.session);
  if (state._tag !== "Active" || state.mode !== "stored" || state.paused) {
    return Option.none<StorageScope>();
  }
  const scope = { _tag: "Workspace", userId: state.userId, workspaceId } as const;
  return Option.some<StorageScope>(scope);
});

const workspaceScope = Effect.fn("LocalEngine.workspaceScope")(function* (
  engine: Engine,
  workspaceId: string,
) {
  const scope = yield* requestScope(engine, workspaceId);
  if (Option.isSome(scope) && (yield* Tracking.access(engine, scope.value)) !== "allowed")
    return Option.none<StorageScope>();
  return scope;
});

/** Opens a scope's storage, recording a version change as read-only mode. */
const openStorage = (
  engine: Engine,
  scope: StorageScope,
): Effect.Effect<ScopeStorage, StorageError> =>
  engine.persistence
    .open(scope)
    .pipe(
      Effect.tapError((error) =>
        engine.readOnly.pipe(
          Ref.set(true),
          Effect.when(Effect.succeed(error._tag === "StorageVersionChanged")),
        ),
      ),
    );

const cacheAccess = Effect.fn("LocalEngine.cacheAccess")(function* (
  engine: Engine,
  scope: StorageScope,
) {
  const state = yield* Ref.get(engine.session);
  if (state.paused || !Option.contains(sessionStoredUser(state), scope.userId)) {
    return "denied" as const;
  }
  return yield* Tracking.access(engine, scope);
});

const mayCache = (engine: Engine, scope: StorageScope) =>
  Effect.map(cacheAccess(engine, scope), (access) => access === "allowed");

/**
 * `storage` whose cache commits drop once the tab paused (a lost, ended or switched session), or
 * no longer stores `scope`'s user (another user, a shared device), so no reply fetched under the
 * old cookie is kept: reads, sync and the drainer's cache writes. IndexedDB suspends between the
 * check and the commit; a pause in between may already have wiped, so the commit wipes again.
 */
const guardCache = (engine: Engine, scope: StorageScope, storage: ScopeStorage): ScopeStorage => ({
  ...storage,
  commitCache: (plan) =>
    storage.commitCache(plan).pipe(
      Effect.andThen(
        Effect.when(
          storage.wipeCache,
          Effect.map(cacheAccess(engine, scope), (access) => access === "denied"),
        ),
      ),
      Effect.when(mayCache(engine, scope)),
      Effect.asVoid,
    ),
  settle: (f, cachePlan) =>
    Effect.flatMap(mayCache(engine, scope), (allowed) =>
      storage
        .settle(f, allowed ? cachePlan : undefined)
        .pipe(
          Effect.tap(() =>
            Effect.when(
              storage.wipeCache,
              cachePlan !== undefined && allowed
                ? Effect.map(cacheAccess(engine, scope), (access) => access === "denied")
                : Effect.succeed(false),
            ),
          ),
        ),
    ),
});

/** A scope's storage for reads and sync, with `guardCache`. */
const cacheStorage = (engine: Engine, scope: StorageScope) =>
  Effect.map(openStorage(engine, scope), (storage) => guardCache(engine, scope, storage));

/**
 * Opens `scope` only while the origin still lists it: opening a dropped database would recreate
 * it empty, without its stamp. Call it holding the scope's admission lock, which every drop holds.
 */
const openListed = Effect.fn("LocalEngine.openListed")(function* (
  engine: Engine,
  scope: StorageScope,
) {
  const scopes = yield* engine.persistence.scopes;
  const name = databaseName(scope);
  if (!Arr.some(scopes, (listed) => databaseName(listed) === name)) {
    return Option.none<ScopeStorage>();
  }
  const storage = yield* openStorage(engine, scope);
  return Option.some(storage);
});

/**
 * The checkpoint cursor to tag a read with (`CachePlanner.readAt`), read before the request.
 * None for scopes without a change feed; null (unanchored) when there is no checkpoint yet.
 */
const cursorBefore = (scope: StorageScope, storage: ScopeStorage) =>
  scope._tag === "Workspace"
    ? storage.readCheckpoint.pipe(
        Effect.map((checkpoint) =>
          Option.some(
            checkpoint.pipe(
              Option.map((c) => c.cursor),
              Option.getOrNull,
            ),
          ),
        ),
        Effect.orElseSucceed(() => Option.some(null)),
      )
    : Effect.succeed(Option.none<string | null>());

/** Tags `plan` with the cursor `cursorBefore` read, when the scope has a feed. */
const tagRead = (plan: CachePlan, cursor: Option.Option<string | null>): CachePlan =>
  Option.match(cursor, { onNone: () => plan, onSome: (at) => CachePlanner.readAt(plan, at) });

/** The Web Lock that admits intents into a scope's outbox; sign-out holds it to its drop. */
const admissionLock = (scope: StorageScope): string => `${databaseName(scope)}:admit`;

const acquiredValue = <A>(outcome: LockOutcome<A>): Effect.Effect<A, UiError> =>
  outcome._tag === "Acquired" ? Effect.succeed(outcome.value) : Effect.fail(UiError.unexpected());

/**
 * Runs `effect` holding the admission locks of `scopes`, always taken in one order. Without Web Locks no
 * intent is queued, so there is nothing to exclude and no lock is requested.
 */
const withAdmission = <A, E, R>(
  engine: Engine,
  scopes: ReadonlyArray<StorageScope>,
  effect: Effect.Effect<A, E, R>,
): Effect.Effect<A, E | UiError, R> => {
  if (!engine.coordination.locksAvailable) return effect;
  const names = Arr.sort(Arr.dedupe(Arr.map(scopes, admissionLock)), Order.String);
  const held: Effect.Effect<A, E | UiError, R> = effect;
  return Arr.reduce(names, held, (inner, name) =>
    Effect.flatMap(engine.coordination.withLock(name, { wait: true }, inner), acquiredValue),
  );
};

/** A storage failure a page sees: storage is local plumbing, so it reads as unexpected. */
const storageFailure = (_error: StorageError): UiError => UiError.unexpected();

const storeOf = (change: LocalChange): StoreNotice["store"] =>
  change._tag === "Cache" ? "cache" : "outbox";

const reactivityKeys = (change: LocalChange): ReadonlyArray<string> => {
  const database = databaseName(change.scope);
  if (change._tag === "Outbox") {
    const collections = change.collections ?? [];
    return [
      `${database}:outbox`,
      ...Arr.map(collections, (collection) => `${database}:outbox:${collection}`),
    ];
  }
  return [`${database}:cache`, ...Arr.map(change.collections, (c) => `${database}:${c}`)];
};

/** In-tab subscribers and `Reactivity`, after commit. */
const announce = Effect.fn("LocalEngine.announce")(function* (engine: Engine, change: LocalChange) {
  if (change._tag === "Cache") engine.queryIndexes.clear();
  yield* PubSub.publish(engine.changes, change);
  if (Option.isSome(engine.reactivity)) {
    yield* engine.reactivity.value.invalidate(reactivityKeys(change));
  }
  if (change._tag === "Outbox") yield* refreshStatus(engine);
});

/** `announce`, then a notice to other tabs (store name, generation and optional eviction reason). */
const publish = Effect.fn("LocalEngine.publish")(function* (
  engine: Engine,
  change: LocalChange,
  eviction?: StoreNotice["eviction"],
) {
  yield* announce(engine, change);
  const generation = yield* Ref.updateAndGet(engine.generation, (n) => n + 1);
  const notice = { database: databaseName(change.scope), store: storeOf(change), generation };
  yield* engine.coordination.notify(eviction === undefined ? notice : { ...notice, eviction });
});

const userScopes = Effect.fn("LocalEngine.userScopes")(function* (engine: Engine) {
  const user = yield* storedUser(engine);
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
  Effect.map(
    Effect.all([Ref.get(engine.readOnly), Ref.get(engine.session)], { concurrency: 1 }),
    ([readOnly, state]): SyncStatus["mode"] => {
      if (readOnly) return "readOnly";
      return engine.coordination.locksAvailable && !isEphemeralSession(state)
        ? "queueing"
        : "readThrough";
    },
  );

const aggregate = (values: ReadonlyMap<string, BackfillStatus>) => {
  const states = new Set(values.values());
  for (const state of ["denied", "quota", "interrupted", "incomplete", "complete"] as const) {
    if (states.has(state)) return { backfill: state };
  }
  return {};
};

const report = Effect.fn("LocalEngine.report")(function* (
  engine: Engine,
  id: string,
  state: BackfillStatus,
  valid: Effect.Effect<boolean> = Effect.succeed(true),
) {
  // Serialize coverage and shell updates. A delayed pull cannot undo a revocation
  // even when its cache commit was already discarded by the storage guard.
  yield* SubscriptionRef.updateEffect(
    engine.status,
    Effect.fn("LocalEngine.reportCoverage")(function* (status: SyncStatus) {
      // Validate inside the status lock so a committed eviction always wins
      // over a batch that read its markers before the wipe.
      const accepted = yield* valid;
      if (
        !accepted &&
        (state !== "complete" || (yield* Ref.get(engine.coverage)).get(id) !== "complete")
      )
        return status;
      const next = accepted ? state : "incomplete";
      const revoked = yield* Ref.get(engine.push.revoked);
      const values = yield* Ref.updateAndGet(engine.coverage, (old) =>
        new Map(old).set(id, revoked.has(id) ? "denied" : next),
      );
      return { ...status, ...aggregate(values) };
    }),
  );
});

const writeBucketKey = (scope: StorageScope, collection: CachedCollection): string =>
  `${databaseName(scope)}:${collection}`;

const putInBucket = (
  buckets: ReadonlyMap<string, ReadonlyMap<string, number>>,
  key: string,
  id: string,
  seq: number,
): ReadonlyMap<string, ReadonlyMap<string, number>> => {
  const next = new Map(buckets);
  const bucket = new Map(buckets.get(key) ?? []);
  bucket.set(id, seq);
  next.set(key, bucket);
  return next;
};

const pruneBucket = (
  buckets: ReadonlyMap<string, ReadonlyMap<string, number>>,
  key: string,
  shouldDelete: (id: string, seq: number) => boolean,
): ReadonlyMap<string, ReadonlyMap<string, number>> => {
  const existing = buckets.get(key);
  if (existing === undefined || existing.size === 0) return buckets;
  const remaining = new Map<string, number>();
  for (const [id, seq] of existing) {
    if (!shouldDelete(id, seq)) remaining.set(id, seq);
  }
  if (remaining.size === existing.size) return buckets;
  const next = new Map(buckets);
  if (remaining.size === 0) next.delete(key);
  else next.set(key, remaining);
  return next;
};

const dropScopeBuckets = (
  buckets: ReadonlyMap<string, ReadonlyMap<string, number>>,
  scope?: StorageScope,
): ReadonlyMap<string, ReadonlyMap<string, number>> => {
  if (scope === undefined) return new Map();
  const prefix = `${databaseName(scope)}:`;
  const next = new Map(buckets);
  for (const key of buckets.keys()) {
    if (Str.startsWith(prefix)(key)) next.delete(key);
  }
  return next;
};

const writeSeq = (engine: Engine) =>
  engine.recentWrites.pipe(
    Ref.get,
    Effect.map((s) => s.seq),
  );

const rememberWrite = (
  engine: Engine,
  scope: StorageScope,
  collection: CachedCollection,
  id: string,
  isCreate: boolean,
) =>
  Ref.update(engine.recentWrites, (current): RecentWriteState => {
    const seq = current.seq + 1;
    const key = writeBucketKey(scope, collection);
    return {
      seq,
      updates: putInBucket(current.updates, key, id, seq),
      creates: isCreate ? putInBucket(current.creates, key, id, seq) : current.creates,
    };
  });

const pruneWrites = (
  engine: Engine,
  scope: StorageScope,
  collection: CachedCollection,
  options: {
    readonly includedIds: ReadonlyArray<string>;
    readonly settledBeforeSeq?: number | undefined;
  },
) =>
  Ref.modify(engine.recentWrites, (current): readonly [boolean, RecentWriteState] => {
    const key = writeBucketKey(scope, collection);
    const included = new Set(options.includedIds);
    const cutoff = options.settledBeforeSeq;
    const creates = pruneBucket(
      current.creates,
      key,
      (id, seq) => included.has(id) || (cutoff !== undefined && seq <= cutoff),
    );
    const updates =
      cutoff === undefined
        ? current.updates
        : pruneBucket(current.updates, key, (_, seq) => seq <= cutoff);
    if (creates === current.creates && updates === current.updates) return [false, current];
    return [creates !== current.creates, { seq: current.seq, creates, updates }];
  });

const clearWrites = (engine: Engine, scope?: StorageScope) =>
  Ref.update(
    engine.recentWrites,
    (current): RecentWriteState => ({
      seq: current.seq,
      creates: dropScopeBuckets(current.creates, scope),
      updates: dropScopeBuckets(current.updates, scope),
    }),
  );

const awaitedSet = (engine: Engine) =>
  engine.awaited.pipe(
    Ref.get,
    Effect.map((counts): ReadonlySet<string> => new Set(counts.keys())),
  );

const clearAwaited = (engine: Engine) => Ref.set(engine.awaited, new Map<string, number>());

/** Serializes status recomputation inside `SubscriptionRef.updateEffect` so older reads cannot win. */
const refreshStatus = Effect.fn("LocalEngine.refreshStatus")(function* (engine: Engine) {
  yield* SubscriptionRef.updateEffect(
    engine.status,
    Effect.fn("LocalEngine.refreshStatusLocked")(function* (previous: SyncStatus) {
      const read = yield* Effect.option(allIntents(engine));
      if (Option.isNone(read)) return previous;
      const intents = read.value;
      const state = yield* Ref.get(engine.session);
      const awaited = yield* awaitedSet(engine);
      const coverage = yield* Ref.get(engine.coverage);
      return {
        mode: yield* syncMode(engine),
        unsynced: intents.length,
        deferred: Arr.filter(intents, isDeferredIntent(awaited)).length,
        attention: Arr.filter(intents, OutboxReducer.needsAttention).length,
        updatePending: yield* Ref.get(engine.updatePending),
        needsSession: state.paused,
        ...aggregate(coverage),
      };
    }),
  );
});

export const EngineContext = {
  settled,
  storedUser,
  requestScope,
  workspaceScope,
  cacheStorage,
  mayCache,
  guardCache,
  openListed,
  cursorBefore,
  tagRead,
  admissionLock,
  withAdmission,
  openStorage,
  storageFailure,
  announce,
  publish,
  userScopes,
  allIntents,
  syncMode,
  awaitedSet,
  clearAwaited,
  writeSeq,
  rememberWrite,
  pruneWrites,
  clearWrites,
  writeBucketKey,
  refreshStatus,
  report,
} as const;
