/**
 * Native `LocalPersistence` backed by `@react-native-async-storage/async-storage`.
 * Each scope stores cache, outbox, and `lostAt` under separate keys so a cache wipe or decode
 * failure never touches the outbox, and `commitCache` delegates to `CachePlanner.applyCachePlan`.
 */

import {
  CachedList,
  CachedRecord,
  type CachePlan,
  CachePlanner,
  type CacheState,
  Checkpoint,
  Intent,
  LocalPersistence,
  type LocalPersistenceShape,
  type PersistenceEvent,
  RecordConfirmations,
  type ScopeStorage,
  StorageAborted,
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

const CachePayload = Schema.Struct({
  records: Schema.Array(CachedRecord),
  lists: Schema.Array(CachedList),
  checkpoint: Schema.NullOr(Checkpoint),
});

type CachePayload = typeof CachePayload.Type;

const OutboxPayload = Schema.Struct({
  rows: Schema.Array(Intent),
  confirmations: RecordConfirmations,
});
const StoredOutbox = Schema.Union([Schema.Array(Intent), OutboxPayload]);
const LostAtPayload = Schema.NullOr(Schema.Finite);

const decodeCache = Schema.decodeUnknownOption(Schema.fromJsonString(CachePayload));
const encodeCache = Schema.encodeEffect(Schema.fromJsonString(CachePayload));
const decodeOutbox = Schema.decodeUnknownEffect(Schema.fromJsonString(StoredOutbox));
const encodeOutbox = Schema.encodeEffect(Schema.fromJsonString(OutboxPayload));
const decodeLostAt = Schema.decodeUnknownOption(Schema.fromJsonString(LostAtPayload));
const encodeLostAt = Schema.encodeEffect(Schema.fromJsonString(LostAtPayload));
const decodeScopeList = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Array(Schema.String)),
);
const encodeScopeList = Schema.encodeEffect(Schema.fromJsonString(Schema.Array(Schema.String)));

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
        return lock.withPermits(1)(
          removeItem(cacheKeyFor(key)).pipe(
            Effect.andThen(removeItem(outboxKeyFor(key))),
            Effect.andThen(removeItem(lostAtKeyFor(key))),
            Effect.andThen(forgetScope(key)),
          ),
        );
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

function makeScopeStorage(base: string, lock: Semaphore.Semaphore): ScopeStorage {
  const locked = <A>(effect: Effect.Effect<A, StorageError>) => lock.withPermits(1)(effect);
  return {
    readRecord: (collection, id) =>
      locked(
        loadCache(base).pipe(
          Effect.map((c) =>
            Arr.findFirst(c.records, (r) => r.collection === collection && r.id === id),
          ),
        ),
      ),
    readList: (collection, listId) =>
      locked(
        loadCache(base).pipe(
          Effect.map((c) =>
            Arr.findFirst(c.lists, (l) => l.collection === collection && l.key === listId),
          ),
        ),
      ),
    readCheckpoint: locked(
      loadCache(base).pipe(Effect.map((c) => Option.fromNullishOr(c.checkpoint))),
    ),
    commitCache: (plan: CachePlan) =>
      locked(
        loadCache(base).pipe(
          Effect.flatMap((current) =>
            saveCache(
              base,
              fromCacheState(CachePlanner.applyCachePlan(toCacheState(current), plan)),
            ),
          ),
        ),
      ),
    readOutbox: loadOutbox(base).pipe(
      Effect.map((x) => x.rows),
      locked,
    ),
    readConfirmations: loadOutbox(base).pipe(
      Effect.map((x) => x.confirmations),
      locked,
    ),
    updateOutbox: (f) =>
      locked(
        loadOutbox(base).pipe(
          Effect.flatMap((current) => {
            const [rows, result, confirmations = current.confirmations] = f(
              current.rows,
              current.confirmations,
            );
            return saveOutbox(base, { rows, confirmations }).pipe(Effect.as(result));
          }),
        ),
      ),
    resetFeed: locked(
      loadCache(base).pipe(
        Effect.flatMap((current) =>
          saveCache(base, {
            records: Arr.filter(current.records, (row) => row.collection === "paymentDraft"),
            lists: [],
            checkpoint: null,
          }),
        ),
      ),
    ),
    wipeCache: locked(removeItem(cacheKeyFor(base))),
    readLostAt: locked(loadLostAt(base)),
    updateLostAt: (f) =>
      locked(
        loadLostAt(base).pipe(
          Effect.flatMap((current) => {
            const next = f(current);
            return saveLostAt(base, next).pipe(Effect.as(next));
          }),
        ),
      ),
  };
}

function emptyCache(): CachePayload {
  return { records: [], lists: [], checkpoint: null };
}

function scopeKey(scope: StorageScope): string {
  return scope._tag === "Account"
    ? `${PREFIX}${scope.userId}:account`
    : `${PREFIX}${scope.userId}:${scope.workspaceId}`;
}

function cacheKeyFor(base: string) {
  return `${base}:cache`;
}

function outboxKeyFor(base: string) {
  return `${base}:outbox`;
}

function lostAtKeyFor(base: string) {
  return `${base}:lostAt`;
}

function parseScopeKey(key: string): Option.Option<StorageScope> {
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
}

function unavailable(cause: unknown): StorageError {
  return StorageUnavailable.make({
    reason: cause instanceof Error ? cause.message : String(cause),
  });
}

function aborted(cause: unknown): StorageError {
  return StorageAborted.make({
    reason: cause instanceof Error ? cause.message : String(cause),
  });
}

function getItem(key: string): Effect.Effect<string | null, StorageError> {
  return Effect.tryPromise({ try: () => AsyncStorage.getItem(key), catch: unavailable });
}

function setItem(key: string, value: string): Effect.Effect<void, StorageError> {
  return Effect.tryPromise({ try: () => AsyncStorage.setItem(key, value), catch: unavailable });
}

function removeItem(key: string): Effect.Effect<void, StorageError> {
  return Effect.tryPromise({ try: () => AsyncStorage.removeItem(key), catch: unavailable });
}

function loadCache(base: string): Effect.Effect<CachePayload, StorageError> {
  return getItem(cacheKeyFor(base)).pipe(
    Effect.map((raw) =>
      raw === null ? emptyCache() : Option.getOrElse(decodeCache(raw), emptyCache),
    ),
  );
}

function saveCache(base: string, payload: CachePayload): Effect.Effect<void, StorageError> {
  return encodeCache(payload).pipe(
    Effect.mapError(aborted),
    Effect.flatMap((json) => setItem(cacheKeyFor(base), json)),
  );
}

function loadOutbox(base: string): Effect.Effect<typeof OutboxPayload.Type, StorageError> {
  return getItem(outboxKeyFor(base)).pipe(
    Effect.flatMap((raw) =>
      raw === null
        ? Effect.succeed({ rows: [], confirmations: [] })
        : decodeOutbox(raw).pipe(
            Effect.mapBoth({
              onFailure: aborted,
              onSuccess: (value) => ("rows" in value ? value : { rows: value, confirmations: [] }),
            }),
          ),
    ),
  );
}

function saveOutbox(
  base: string,
  intents: typeof OutboxPayload.Type,
): Effect.Effect<void, StorageError> {
  return encodeOutbox(intents).pipe(
    Effect.mapError(aborted),
    Effect.flatMap((json) => setItem(outboxKeyFor(base), json)),
  );
}

function loadLostAt(base: string): Effect.Effect<Option.Option<number>, StorageError> {
  return getItem(lostAtKeyFor(base)).pipe(
    Effect.map((raw) =>
      raw === null
        ? Option.none()
        : decodeLostAt(raw).pipe(
            Option.getOrElse(() => null),
            Option.fromNullishOr,
          ),
    ),
  );
}

function saveLostAt(base: string, value: Option.Option<number>): Effect.Effect<void, StorageError> {
  return value.pipe(
    Option.getOrNull,
    encodeLostAt,
    Effect.mapError(aborted),
    Effect.flatMap((json) => setItem(lostAtKeyFor(base), json)),
  );
}

const loadRegistry: Effect.Effect<ReadonlyArray<string>, StorageError> = getItem(REGISTRY_KEY).pipe(
  Effect.map((raw) => (raw === null ? [] : Option.getOrElse(decodeScopeList(raw), () => []))),
);

function recordScope(key: string): Effect.Effect<void, StorageError> {
  return loadRegistry.pipe(
    Effect.flatMap((keys) =>
      encodeScopeList([...keys, key]).pipe(
        Effect.mapError(unavailable),
        Effect.flatMap((json) => setItem(REGISTRY_KEY, json)),
        Effect.when(Effect.succeed(!keys.includes(key))),
        Effect.asVoid,
      ),
    ),
  );
}

function forgetScope(key: string): Effect.Effect<void, StorageError> {
  return loadRegistry.pipe(
    Effect.flatMap((keys) =>
      encodeScopeList(Arr.filter(keys, (item) => item !== key)).pipe(
        Effect.mapError(unavailable),
        Effect.flatMap((json) => setItem(REGISTRY_KEY, json)),
        Effect.when(Effect.succeed(keys.includes(key))),
        Effect.asVoid,
      ),
    ),
  );
}

function toCacheState(payload: CachePayload): CacheState {
  return {
    records: new Map(
      Arr.map(payload.records, (r) => [CachePlanner.recordKey(r.collection, r.id), r] as const),
    ),
    lists: new Map(
      Arr.map(payload.lists, (l) => [CachePlanner.recordKey(l.collection, l.key), l] as const),
    ),
    checkpoint: Option.fromNullishOr(payload.checkpoint),
  };
}

function fromCacheState(state: CacheState): CachePayload {
  return {
    records: Array.from(state.records.values()),
    lists: Array.from(state.lists.values()),
    checkpoint: Option.getOrNull(state.checkpoint),
  };
}
