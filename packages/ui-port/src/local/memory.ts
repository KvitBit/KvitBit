/**
 * In-memory bindings of the local ports, for tests, demo mode and trace replay. One `Origin`
 * stands for the browser origin: tabs made from it share databases, locks and notices, so
 * multi-tab behaviour runs without a browser. Clock and ids are deterministic.
 */

import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as PubSub from "effect/PubSub";
import * as Ref from "effect/Ref";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as Str from "effect/String";

import { CachePlanner, type CacheState, emptyCache } from "./cache";
import {
  type CachePlan,
  KeyValue,
  type KeyValueService,
  type LocalClockService,
  LocalCoordination,
  type LocalCoordinationService,
  LocalPersistence,
  type LocalPersistenceService,
  type LockOutcome,
  type OutboxUpdate,
  type PersistenceEvent,
  type ScopeStorage,
  StorageAborted,
  type StorageError,
  StorageUnavailable,
  type StoreNotice,
} from "./ports";
import { databaseName, type Intent, type StorageScope, scopeFromDatabase } from "./schema";

/** One database: its cache, its outbox and its lost-session stamp. */
interface MemoryDatabase {
  readonly cache: CacheState;
  readonly outbox: ReadonlyArray<Intent>;
  readonly lostAt: Option.Option<number>;
}

const emptyDatabase: MemoryDatabase = { cache: emptyCache, outbox: [], lostAt: Option.none() };

/** The shared state of one simulated origin. */
export interface Origin {
  readonly databases: Ref.Ref<ReadonlyMap<string, MemoryDatabase>>;
  readonly locks: Ref.Ref<ReadonlyMap<string, Semaphore.Semaphore>>;
  readonly notices: PubSub.PubSub<{ readonly tab: number; readonly notice: StoreNotice }>;
  readonly events: PubSub.PubSub<PersistenceEvent>;
  readonly online: Ref.Ref<boolean>;
  readonly reconnects: PubSub.PubSub<void>;
  /** `false`: storage cannot open (private mode, no IndexedDB). */
  readonly available: Ref.Ref<boolean>;
  readonly tabs: Ref.Ref<number>;
  /** `localStorage`: one per origin, unlike `sessionStorage`, which each tab keeps. */
  readonly localStorage: Ref.Ref<ReadonlyMap<string, string>>;
}

const makeOrigin: Effect.Effect<Origin> = Effect.gen(function* () {
  return {
    databases: yield* Ref.make<ReadonlyMap<string, MemoryDatabase>>(new Map()),
    locks: yield* Ref.make<ReadonlyMap<string, Semaphore.Semaphore>>(new Map()),
    notices: yield* PubSub.unbounded<{ readonly tab: number; readonly notice: StoreNotice }>(),
    events: yield* PubSub.unbounded<PersistenceEvent>(),
    online: yield* Ref.make(true),
    reconnects: yield* PubSub.unbounded<void>(),
    available: yield* Ref.make(true),
    tabs: yield* Ref.make(0),
    localStorage: yield* Ref.make<ReadonlyMap<string, string>>(new Map()),
  };
});

const modifyDatabase = <A>(
  origin: Origin,
  name: string,
  f: (database: MemoryDatabase) => readonly [A, MemoryDatabase],
) =>
  Ref.modify(origin.databases, (all): readonly [A, ReadonlyMap<string, MemoryDatabase>] => {
    const [result, next] = f(all.get(name) ?? emptyDatabase);
    return [result, new Map(all).set(name, next)];
  });

const readDatabase = (origin: Origin, name: string) =>
  origin.databases.pipe(
    Ref.get,
    Effect.map((all) => all.get(name) ?? emptyDatabase),
  );

/** Runs the caller's outbox and cache plan functions; a throw aborts the write, as IDB would. */
const runSettleUpdate = <A>(
  f: OutboxUpdate<A>,
  cachePlan: ((result: A) => CachePlan | null) | undefined,
  db: MemoryDatabase,
) =>
  Effect.try({
    try: () => {
      const [rows, result] = f(db.outbox);
      return [rows, result, cachePlan?.(result) ?? null] as const;
    },
    catch: () => StorageAborted.make({ reason: "outbox update threw" }),
  });

const applySettleAtomic = <A>(
  origin: Origin,
  name: string,
  f: OutboxUpdate<A>,
  cachePlan?: (result: A) => CachePlan | null,
): Effect.Effect<A, StorageError> =>
  Effect.flatMap(readDatabase(origin, name), (db) =>
    Effect.flatMap(runSettleUpdate(f, cachePlan, db), ([rows, result, plan]) =>
      modifyDatabase(origin, name, (current) => [
        result,
        {
          ...current,
          outbox: rows,
          cache: plan === null ? current.cache : CachePlanner.applyCachePlan(current.cache, plan),
        },
      ]),
    ),
  );

const cacheReaders = (origin: Origin, name: string) => ({
  readRecord: (collection: Parameters<ScopeStorage["readRecord"]>[0], id: string) =>
    Effect.map(readDatabase(origin, name), (db) =>
      Option.fromNullishOr(db.cache.records.get(CachePlanner.recordKey(collection, id))),
    ),
  readList: (collection: Parameters<ScopeStorage["readList"]>[0], key: string) =>
    Effect.map(readDatabase(origin, name), (db) =>
      Option.fromNullishOr(db.cache.lists.get(CachePlanner.recordKey(collection, key))),
    ),
  readLookup: (id: string) =>
    Effect.map(readDatabase(origin, name), (db) => Option.fromNullishOr(db.cache.lookups.get(id))),
  readProgress: (collection: Parameters<ScopeStorage["readProgress"]>[0]) =>
    Effect.map(readDatabase(origin, name), (db) =>
      Option.fromNullishOr(db.cache.progress.get(collection)),
    ),
  readView: (key: string) =>
    Effect.map(readDatabase(origin, name), (db) => Option.fromNullishOr(db.cache.views.get(key))),
  readCoverage: Effect.map(readDatabase(origin, name), (db) => CachePlanner.coverage(db.cache)),
  readCheckpoint: Effect.map(readDatabase(origin, name), (db) => db.cache.checkpoint),
});

const scopeStorage = (origin: Origin, name: string): ScopeStorage => ({
  ...cacheReaders(origin, name),
  commitCache: (plan) =>
    modifyDatabase(origin, name, (db) => [
      undefined,
      { ...db, cache: CachePlanner.applyCachePlan(db.cache, plan) },
    ]),
  readOutbox: Effect.map(readDatabase(origin, name), (db) => db.outbox),
  updateOutbox: (f) => applySettleAtomic(origin, name, f),
  settle: (f, cachePlan) => applySettleAtomic(origin, name, f, cachePlan),
  wipeCache: modifyDatabase(origin, name, (db) => [undefined, { ...db, cache: emptyCache }]),
  readLostAt: Effect.map(readDatabase(origin, name), (db) => db.lostAt),
  updateLostAt: (f) =>
    modifyDatabase(origin, name, (db) => {
      const lostAt = f(db.lostAt);
      return [lostAt, { ...db, lostAt }];
    }),
});

const persistence = (origin: Origin): LocalPersistenceService => ({
  open: (scope: StorageScope): Effect.Effect<ScopeStorage, StorageError> =>
    origin.available.pipe(
      Ref.get,
      Effect.flatMap((available) =>
        available
          ? Effect.succeed(scopeStorage(origin, databaseName(scope)))
          : Effect.fail(StorageUnavailable.make({ reason: "memory storage disabled" })),
      ),
    ),
  drop: (scope) =>
    Ref.update(origin.databases, (all) => {
      const next = new Map(all);
      next.delete(databaseName(scope));
      return next;
    }),
  scopes: origin.databases.pipe(
    Ref.get,
    Effect.map((all) =>
      Arr.filter(Arr.map([...all.keys()], scopeFromDatabase), Predicate.isNotNull),
    ),
  ),
  events: Stream.fromPubSub(origin.events),
  persist: Effect.void,
});

type Locks = ReadonlyMap<string, Semaphore.Semaphore>;

const lockFor = (origin: Origin, database: string) =>
  Effect.flatMap(Semaphore.make(1), (fresh) =>
    Ref.modify(origin.locks, (all): readonly [Semaphore.Semaphore, Locks] => {
      const existing = all.get(database);
      return existing === undefined ? [fresh, new Map(all).set(database, fresh)] : [existing, all];
    }),
  );

const acquired = <A>(value: A): LockOutcome<A> => ({ _tag: "Acquired", value });

const busyOr = <A>(held: Option.Option<A>): LockOutcome<A> =>
  Option.match(held, { onNone: (): LockOutcome<A> => ({ _tag: "Busy" }), onSome: acquired });

const withLock =
  (origin: Origin, locksAvailable: boolean): LocalCoordinationService["withLock"] =>
  <A, E, R>(
    database: string,
    options: { readonly wait: boolean },
    effect: Effect.Effect<A, E, R>,
  ): Effect.Effect<LockOutcome<A>, E, R> => {
    if (!locksAvailable) return Effect.succeed<LockOutcome<A>>({ _tag: "Unsupported" });
    return Effect.flatMap(lockFor(origin, database), (lock) =>
      options.wait
        ? effect.pipe(lock.withPermits(1), Effect.map(acquired))
        : effect.pipe(lock.withPermitsIfAvailable(1), Effect.map(busyOr)),
    );
  };

/** One tab's coordination: its notices reach the other tabs of the origin, not itself. */
const coordination = (origin: Origin, tabId: number, locksAvailable: boolean) =>
  ({
    locksAvailable,
    withLock: withLock(origin, locksAvailable),
    notify: (notice) => origin.notices.pipe(PubSub.publish({ tab: tabId, notice }), Effect.asVoid),
    notices: Stream.fromPubSub(origin.notices).pipe(
      Stream.filter((message) => message.tab !== tabId),
      Stream.map((message) => message.notice),
    ),
    online: Ref.get(origin.online),
    reconnects: Stream.fromPubSub(origin.reconnects),
  }) satisfies LocalCoordinationService;

const keyValue = (origin: Origin) =>
  Effect.map(Ref.make<ReadonlyMap<string, string>>(new Map()), (session): KeyValueService => {
    const store = (area: "local" | "session") => (area === "local" ? origin.localStorage : session);
    return {
      localPresence: (key) =>
        origin.localStorage.pipe(
          Ref.get,
          Effect.map((all) => Option.some(all.has(key))),
        ),
      get: (area, key) =>
        store(area).pipe(
          Ref.get,
          Effect.map((all) => Option.fromNullishOr(all.get(key))),
        ),
      set: (area, key, value) => Ref.update(store(area), (all) => new Map(all).set(key, value)),
      remove: (area, key) =>
        Ref.update(store(area), (all) => {
          const next = new Map(all);
          next.delete(key);
          return next;
        }),
    };
  });

/** A clock tests move by hand, and ids `00000000-…-<n>` in creation order. */
export interface TestClock extends LocalClockService {
  readonly advance: (millis: number) => Effect.Effect<void>;
}

const testId = (n: number): string =>
  `00000000-0000-7000-8000-${Str.padStart(12, "0")(n.toString(16))}`;

const clock = Effect.fn("LocalMemory.clock")(function* (start: number) {
  const now = yield* Ref.make(start);
  const counter = yield* Ref.make(0);
  const testClock: TestClock = {
    now: Ref.get(now),
    uuid: counter.pipe(
      Ref.updateAndGet((n) => n + 1),
      Effect.map(testId),
    ),
    advance: (millis) => Ref.update(now, (t) => t + millis),
  };
  return testClock;
});

/** One tab on an origin: persistence, coordination and key-value ports for `LocalEngine.layer`. */
const tab = Effect.fn("LocalMemory.tab")(function* (
  origin: Origin,
  options: { readonly locksAvailable: boolean },
) {
  const id = yield* Ref.updateAndGet(origin.tabs, (n) => n + 1);
  const values = yield* keyValue(origin);
  return Layer.mergeAll(
    Layer.succeed(LocalPersistence, persistence(origin)),
    Layer.succeed(LocalCoordination, coordination(origin, id, options.locksAvailable)),
    Layer.succeed(KeyValue, values),
  );
});

export { clock };

export const LocalMemory = { makeOrigin, tab } as const;
