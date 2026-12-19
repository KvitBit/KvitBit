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
  CollectionProgress,
  Intent,
  LocalPersistence,
  type LocalPersistenceShape,
  LookupSnapshot,
  type PersistenceEvent,
  SavedView,
  type ScopeStorage,
  StorageAborted,
  type StorageError,
  StorageQuota,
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
import { sqliteLocks } from "../platform/sqlite-lock";
import { legacyAccess } from "./legacy-fence";

const PREFIX = "kvitbit-native:scope:";
const REGISTRY_KEY = "kvitbit-native:scopes";

const CachePayload = Schema.Struct({
  records: Schema.Array(CachedRecord),
  lists: Schema.Array(CachedList),
  lookups: LookupSnapshot.pipe(Schema.Array, Schema.optionalKey),
  progress: CollectionProgress.pipe(Schema.Array, Schema.optionalKey),
  views: SavedView.pipe(Schema.Array, Schema.optionalKey),
  checkpoint: Schema.NullOr(Checkpoint),
});

type CachePayload = typeof CachePayload.Type;

const LegacyOutboxPayload = Schema.Struct({
  rows: Schema.Array(Intent),
  confirmations: Schema.Unknown.pipe(Schema.Array, Schema.optional),
});
const StoredOutbox = Schema.Union([Schema.Array(Intent), LegacyOutboxPayload]);
const LostAtPayload = Schema.NullOr(Schema.Finite);

const decodeCache = Schema.decodeUnknownOption(Schema.fromJsonString(CachePayload));
const encodeCache = Schema.encodeEffect(Schema.fromJsonString(CachePayload));
const decodeOutbox = Schema.decodeUnknownEffect(Schema.fromJsonString(StoredOutbox));
const encodeOutbox = Schema.encodeEffect(Schema.fromJsonString(Schema.Array(Intent)));
const decodeLostAt = Schema.decodeUnknownOption(Schema.fromJsonString(LostAtPayload));
const encodeLostAt = Schema.encodeEffect(Schema.fromJsonString(LostAtPayload));
const decodeScopeList = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Array(Schema.String)),
);
const encodeScopeList = Schema.encodeEffect(Schema.fromJsonString(Schema.Array(Schema.String)));

export const defaultLayer: Layer.Layer<LocalPersistence> = Layer.effect(LocalPersistence)(
  Effect.gen(function* () {
    const pubsub = yield* PubSub.unbounded<PersistenceEvent>();
    const mutex = yield* Semaphore.make(1);
    const lock = <A>(work: Effect.Effect<A, StorageError>) =>
      work.pipe(legacyAccess(sqliteLocks), mutex.withPermits(1));
    // Native has one writer. Share the decoded key indexes across handles and
    // publish a new snapshot only after its AsyncStorage write succeeds.
    const indexes = new Map<string, CacheState>();
    const persistence: LocalPersistenceShape = {
      open: (scope) => {
        const key = scopeKey(scope);
        return lock(recordScope(key)).pipe(Effect.as(makeScopeStorage(key, lock, indexes)));
      },
      drop: Effect.fn("Legacy.drop")(function* (scope: StorageScope) {
        const key = scopeKey(scope);
        yield* lock(
          clearCache(key, indexes).pipe(
            Effect.andThen(removeItem(outboxKeyFor(key))),
            Effect.andThen(removeItem(lostAtKeyFor(key))),
            Effect.andThen(forgetScope(key)),
          ),
        );
      }),
      scopes: lock(loadRegistry).pipe(
        Effect.map((keys) => Arr.getSomes(Arr.map(keys, parseScopeKey))),
      ),
      events: Stream.fromPubSub(pubsub),
      persist: Effect.void,
    };
    return persistence;
  }),
);

function clearCache(base: string, indexes: Map<string, CacheState>) {
  return Effect.suspend(() => {
    indexes.delete(base);
    return removeItem(cacheKeyFor(base));
  });
}

function indexedCache(base: string, indexes: Map<string, CacheState>) {
  return Effect.suspend(() => {
    const current = indexes.get(base);
    if (current !== undefined) return Effect.succeed(current);
    return loadCache(base).pipe(
      Effect.map(toCacheState),
      Effect.tap((state) =>
        Effect.sync(() => {
          indexes.set(base, state);
        }),
      ),
    );
  });
}

function cacheReaders(
  read: <A>(select: (state: CacheState) => A) => Effect.Effect<A, StorageError>,
) {
  return {
    readRecord: (collection: CachedRecord["collection"], id: string) =>
      read((state) =>
        Option.fromNullishOr(state.records.get(CachePlanner.recordKey(collection, id))),
      ),
    readList: (collection: CachedList["collection"], key: string) =>
      read((state) =>
        Option.fromNullishOr(state.lists.get(CachePlanner.recordKey(collection, key))),
      ),
    readLookup: (id: string) => read((state) => Option.fromNullishOr(state.lookups.get(id))),
    readProgress: (collection: CollectionProgress["collection"]) =>
      read((state) => Option.fromNullishOr(state.progress.get(collection))),
    readView: (key: string) => read((state) => Option.fromNullishOr(state.views.get(key))),
    readCoverage: read((state) => CachePlanner.coverage(state)),
    readCheckpoint: read((state) => state.checkpoint),
  };
}

function makeScopeStorage(
  base: string,
  locked: <A>(effect: Effect.Effect<A, StorageError>) => Effect.Effect<A, StorageError>,
  indexes: Map<string, CacheState>,
): ScopeStorage {
  const indexed = indexedCache(base, indexes);
  const read = <A>(select: (state: CacheState) => A) => indexed.pipe(Effect.map(select), locked);
  return {
    ...cacheReaders(read),
    commitCache: (plan: CachePlan) =>
      locked(
        indexed.pipe(
          Effect.map((state) => CachePlanner.applyCachePlan(state, plan)),
          Effect.flatMap((next) => persistIndexedCache(base, indexes, next)),
        ),
      ),
    readOutbox: locked(loadOutbox(base)),
    updateOutbox: (f) =>
      locked(
        loadOutbox(base).pipe(
          Effect.flatMap((current) => {
            const [rows, result] = f(current);
            return saveOutbox(base, rows).pipe(Effect.as(result));
          }),
        ),
      ),
    wipeCache: locked(clearCache(base, indexes)),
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

function persistIndexedCache(base: string, indexes: Map<string, CacheState>, next: CacheState) {
  // Readers must see the previous index if the durable write fails.
  return saveCache(base, fromCacheState(next)).pipe(
    Effect.andThen(
      Effect.sync(() => {
        indexes.set(base, next);
      }),
    ),
    Effect.uninterruptible,
  );
}

function emptyCache(): CachePayload {
  return { records: [], lists: [], lookups: [], progress: [], views: [], checkpoint: null };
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

const FULL = /quota|SQLITE_FULL|disk is full|no space left/i;

function unavailable(cause: unknown): StorageError {
  if (cause instanceof Error && FULL.test(cause.message)) return StorageQuota.make({});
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

function loadOutbox(base: string): Effect.Effect<ReadonlyArray<Intent>, StorageError> {
  return getItem(outboxKeyFor(base)).pipe(
    Effect.flatMap((raw) =>
      raw === null
        ? Effect.succeed<ReadonlyArray<Intent>>([])
        : decodeOutbox(raw).pipe(
            Effect.mapBoth({
              onFailure: aborted,
              onSuccess: (value) => ("rows" in value ? value.rows : value),
            }),
          ),
    ),
  );
}

function saveOutbox(
  base: string,
  intents: ReadonlyArray<Intent>,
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
    lookups: new Map(Arr.map(payload.lookups ?? [], (l) => [l.id, l] as const)),
    progress: new Map(Arr.map(payload.progress ?? [], (p) => [p.collection, p] as const)),
    views: new Map(Arr.map(payload.views ?? [], (v) => [v.key, v] as const)),
    checkpoint: Option.fromNullishOr(payload.checkpoint),
  };
}

function fromCacheState(state: CacheState): CachePayload {
  return {
    records: Array.from(state.records.values()),
    lists: Array.from(state.lists.values()),
    lookups: Array.from(state.lookups.values()),
    progress: Array.from(state.progress.values()),
    views: Array.from(state.views.values()),
    checkpoint: Option.getOrNull(state.checkpoint),
  };
}
