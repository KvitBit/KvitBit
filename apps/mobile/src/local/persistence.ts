/**
 * Native `LocalPersistence` backed by `@react-native-async-storage/async-storage`.
 * Each scope is stored under `kvitbit-native:<userId>:<workspaceId|account>` and tracked in
 * `kvitbit-native:scopes` so sign-out and different-user wipes drop every scope cleanly.
 */

import {
  type CachedCollection,
  CachedList,
  CachedRecord,
  type CachePlan,
  Checkpoint,
  Intent,
  LocalPersistence,
  type LocalPersistenceShape,
  type PersistenceEvent,
  type ScopeStorage,
  type StorageError,
  type StorageScope,
  StorageUnavailable,
} from "@kvitbit/ui-port/local";
import AsyncStorage from "@react-native-async-storage/async-storage";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as Str from "effect/String";

const PREFIX = "kvitbit-native:scope:";
const REGISTRY_KEY = "kvitbit-native:scopes";

const ScopePayload = Schema.Struct({
  records: Schema.Array(CachedRecord),
  lists: Schema.Array(CachedList),
  checkpoint: Schema.NullOr(Checkpoint),
  outbox: Schema.Array(Intent),
  lostAt: Schema.NullOr(Schema.Finite),
});

type ScopePayload = typeof ScopePayload.Type;

const decodePayload = Schema.decodeUnknownOption(Schema.fromJsonString(ScopePayload));
const encodePayload = Schema.encodeEffect(Schema.fromJsonString(ScopePayload));
const decodeScopeList = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Array(Schema.String)),
);
const encodeScopeList = Schema.encodeEffect(Schema.fromJsonString(Schema.Array(Schema.String)));

const emptyPayload = (): ScopePayload => ({
  records: [],
  lists: [],
  checkpoint: null,
  outbox: [],
  lostAt: null,
});

const scopeKey = (scope: StorageScope): string =>
  scope._tag === "Account"
    ? `${PREFIX}${scope.userId}:account`
    : `${PREFIX}${scope.userId}:${scope.workspaceId}`;

const parseScopeKey = (key: string): Option.Option<StorageScope> => {
  if (!Str.startsWith(PREFIX)(key)) return Option.none();
  const rest = Str.slice(PREFIX.length)(key);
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

const unavailable = (cause: unknown): StorageError =>
  StorageUnavailable.make({ reason: cause instanceof Error ? cause.message : String(cause) });

const getItem = (key: string): Effect.Effect<string | null, StorageError> =>
  Effect.tryPromise({ try: () => AsyncStorage.getItem(key), catch: unavailable });

const setItem = (key: string, value: string): Effect.Effect<void, StorageError> =>
  Effect.tryPromise({ try: () => AsyncStorage.setItem(key, value), catch: unavailable });

const removeItem = (key: string): Effect.Effect<void, StorageError> =>
  Effect.tryPromise({ try: () => AsyncStorage.removeItem(key), catch: unavailable });

const loadPayload = (key: string): Effect.Effect<ScopePayload, StorageError> =>
  getItem(key).pipe(
    Effect.map((raw) =>
      raw === null ? emptyPayload() : Option.getOrElse(decodePayload(raw), emptyPayload),
    ),
  );

const savePayload = (key: string, payload: ScopePayload): Effect.Effect<void, StorageError> =>
  encodePayload(payload).pipe(
    Effect.mapError(unavailable),
    Effect.flatMap((json) => setItem(key, json)),
  );

const loadRegistry: Effect.Effect<ReadonlyArray<string>, StorageError> = getItem(REGISTRY_KEY).pipe(
  Effect.map((raw) => (raw === null ? [] : Option.getOrElse(decodeScopeList(raw), () => []))),
);

const recordScope = (key: string): Effect.Effect<void, StorageError> =>
  loadRegistry.pipe(
    Effect.flatMap((keys) =>
      encodeScopeList([...keys, key]).pipe(
        Effect.mapError(unavailable),
        Effect.flatMap((json) => setItem(REGISTRY_KEY, json)),
        Effect.when(Effect.succeed(!keys.includes(key))),
        Effect.asVoid,
      ),
    ),
  );

const forgetScope = (key: string): Effect.Effect<void, StorageError> =>
  loadRegistry.pipe(
    Effect.flatMap((keys) =>
      encodeScopeList(Arr.filter(keys, (item) => item !== key)).pipe(
        Effect.mapError(unavailable),
        Effect.flatMap((json) => setItem(REGISTRY_KEY, json)),
        Effect.when(Effect.succeed(keys.includes(key))),
        Effect.asVoid,
      ),
    ),
  );

const recordKey = (collection: CachedCollection, id: string): string => `${collection}:${id}`;
const listKey = (collection: CachedCollection, key: string): string => `${collection}:${key}`;

const applyCachePlan = (current: ScopePayload, plan: CachePlan): ScopePayload => {
  const storedCursor = current.checkpoint?.cursor ?? null;
  const cursorMoved = Option.isSome(plan.readAtCursor) && plan.readAtCursor.value !== storedCursor;
  const records = new Map<string, CachedRecord>(
    Arr.map(current.records, (r) => [recordKey(r.collection, r.id), r] as const),
  );
  for (const put of plan.putRecords) {
    const key = recordKey(put.collection, put.id);
    const existing = records.get(key);
    if (existing !== undefined && existing.revision > put.revision) continue;
    records.set(key, cursorMoved ? { ...put, stale: true } : put);
  }
  for (const del of plan.deleteRecords) records.delete(recordKey(del.collection, del.id));
  for (const stale of plan.staleRecords) {
    const key = recordKey(stale.collection, stale.id);
    const existing = records.get(key);
    if (existing !== undefined) records.set(key, { ...existing, stale: true });
  }
  const lists = new Map<string, CachedList>(
    Arr.map(current.lists, (l) => [listKey(l.collection, l.key), l] as const),
  );
  if (!cursorMoved) {
    for (const put of plan.putLists) lists.set(listKey(put.collection, put.key), put);
  }
  for (const drop of plan.dropListsWith) {
    for (const [key, list] of lists) {
      if (list.collection === drop.collection && list.ids.includes(drop.id)) lists.delete(key);
    }
  }
  const canUpdateCheckpoint =
    Option.isSome(plan.checkpoint) &&
    (Option.isNone(plan.checkpointAfter) || plan.checkpointAfter.value === storedCursor);
  return {
    ...current,
    records: Array.from(records.values()),
    lists: Array.from(lists.values()),
    checkpoint: canUpdateCheckpoint ? plan.checkpoint.value : current.checkpoint,
  };
};

function makeScopeStorage(key: string, lock: Semaphore.Semaphore): ScopeStorage {
  const read = <A>(project: (payload: ScopePayload) => A) =>
    lock.withPermits(1)(loadPayload(key).pipe(Effect.map(project)));
  const modify = <A>(update: (current: ScopePayload) => readonly [ScopePayload, A]) =>
    lock.withPermits(1)(
      loadPayload(key).pipe(
        Effect.flatMap((current) => {
          const [next, result] = update(current);
          return savePayload(key, next).pipe(Effect.as(result));
        }),
      ),
    );
  return {
    readRecord: (collection, id) =>
      read((p) => Arr.findFirst(p.records, (r) => r.collection === collection && r.id === id)),
    readList: (collection, listId) =>
      read((p) => Arr.findFirst(p.lists, (l) => l.collection === collection && l.key === listId)),
    readCheckpoint: read((p) => Option.fromNullishOr(p.checkpoint)),
    commitCache: (plan) => modify((current) => [applyCachePlan(current, plan), undefined] as const),
    readOutbox: read((p) => p.outbox),
    updateOutbox: (f) =>
      modify((current) => {
        const [outbox, result] = f(current.outbox);
        return [{ ...current, outbox }, result] as const;
      }),
    wipeCache: modify(
      (current) => [{ ...current, records: [], lists: [], checkpoint: null }, undefined] as const,
    ),
    readLostAt: read((p) => Option.fromNullishOr(p.lostAt)),
    updateLostAt: (f) =>
      modify((current) => {
        const next = f(Option.fromNullishOr(current.lostAt));
        return [{ ...current, lostAt: Option.getOrNull(next) }, next] as const;
      }),
  };
}

export const defaultLayer: Layer.Layer<LocalPersistence> = Layer.effect(LocalPersistence)(
  Effect.gen(function* () {
    const pubsub = yield* PubSub.unbounded<PersistenceEvent>();
    const lock = yield* Semaphore.make(1);
    const persistence: LocalPersistenceShape = {
      open: (scope) => {
        const key = scopeKey(scope);
        return lock
          .withPermits(1)(recordScope(key))
          .pipe(Effect.as(makeScopeStorage(key, lock)));
      },
      drop: (scope) => {
        const key = scopeKey(scope);
        return lock.withPermits(1)(removeItem(key).pipe(Effect.andThen(forgetScope(key))));
      },
      scopes: lock
        .withPermits(1)(loadRegistry)
        .pipe(Effect.map((keys) => Arr.getSomes(Arr.map(keys, parseScopeKey)))),
      events: Stream.fromPubSub(pubsub),
      persist: Effect.void,
    };
    return persistence;
  }),
);
