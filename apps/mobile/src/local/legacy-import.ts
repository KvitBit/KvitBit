/**
 * Read-only discovery of the AsyncStorage LocalStore (`persistence.ts`) for the SQLite cutover.
 * It decodes every legacy scope and lists the keys a later cleanup may remove; it never writes.
 * Keys: `kvitbit-native:scopes` (registry) and `kvitbit-native:scope:<user>:<workspace|account>`
 * with `:cache`, `:outbox` and `:lostAt` suffixes.
 */

import {
  CachedList,
  CachedRecord,
  Checkpoint,
  CollectionProgress,
  EpochMillis,
  Intent,
  LookupSnapshot,
  SavedView,
  StorageAborted,
  type StorageError,
  type StorageScope,
} from "@kvitbit/ui-port/local";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";

export const LEGACY_PREFIX = "kvitbit-native:scope:";
export const LEGACY_REGISTRY_KEY = "kvitbit-native:scopes";
/** Bound JSON decoding in UTF-16 code units, independently of native storage limits. */
export const LEGACY_VALUE_LIMIT = 6 * 1024 * 1024;

/** The public AsyncStorage surface the import needs; never its private SQLite files. */
export interface LegacySource {
  readonly keys: Effect.Effect<ReadonlyArray<string>, StorageError>;
  readonly get: (key: string) => Effect.Effect<string | null, StorageError>;
  readonly remove: (key: string) => Effect.Effect<void, StorageError>;
}

export interface LegacyCache {
  readonly records: ReadonlyArray<CachedRecord>;
  readonly lists: ReadonlyArray<CachedList>;
  readonly lookups: ReadonlyArray<LookupSnapshot>;
  readonly progress: ReadonlyArray<CollectionProgress>;
  readonly views: ReadonlyArray<SavedView>;
  readonly checkpoint: Checkpoint | null;
}

export interface LegacyScope {
  readonly scope: StorageScope;
  readonly rows: ReadonlyArray<Intent>;
  readonly lostAt: Option.Option<number>;
  readonly cache: LegacyCache;
}

export interface LegacyDiscovery {
  /** Every legacy key present, registry included: the only keys cleanup may remove. */
  readonly keys: ReadonlyArray<string>;
  readonly scopes: ReadonlyArray<LegacyScope>;
}

export interface LegacyOptions {
  readonly maxValueLength?: number;
}

const SUFFIXES = ["cache", "outbox", "lostAt"] as const;
type Suffix = (typeof SUFFIXES)[number];

// Unknown fields mean a newer writer: refuse rather than drop what this reader cannot see.
const strict = { onExcessProperty: "error" } as const;
const CachePayload = Schema.Struct({
  records: Schema.Array(CachedRecord),
  lists: Schema.Array(CachedList),
  lookups: LookupSnapshot.pipe(Schema.Array, Schema.optionalKey),
  progress: CollectionProgress.pipe(Schema.Array, Schema.optionalKey),
  views: SavedView.pipe(Schema.Array, Schema.optionalKey),
  checkpoint: Schema.NullOr(Checkpoint),
});
const OutboxPayload = Schema.Struct({
  rows: Schema.Array(Intent),
  confirmations: Schema.Unknown.pipe(Schema.Array, Schema.optional),
});
const decodeCache = Schema.decodeUnknownOption(Schema.fromJsonString(CachePayload), strict);
const decodeOutbox = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Union([Schema.Array(Intent), OutboxPayload])),
  strict,
);
const decodeLostAt = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.NullOr(EpochMillis)));
const decodeRegistry = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Array(Schema.String)),
);

const EMPTY_CACHE: LegacyCache = {
  records: [],
  lists: [],
  lookups: [],
  progress: [],
  views: [],
  checkpoint: null,
};

// Reasons name the failure only: legacy values may hold user data and must not reach logs.
const refuse = (reason: string) => Effect.fail(StorageAborted.make({ reason }));

const isLegacyKey = (key: string) =>
  key === LEGACY_REGISTRY_KEY || Str.startsWith(LEGACY_PREFIX)(key);

/** Splits `<base>:<suffix>`, or none for a key under the prefix this reader does not know. */
const splitKey = (key: string): Option.Option<readonly [string, Suffix]> =>
  Arr.findFirst(SUFFIXES, (suffix) => Str.endsWith(`:${suffix}`)(key)).pipe(
    Option.map((suffix) => [Str.slice(0, key.length - suffix.length - 1)(key), suffix] as const),
  );

// Reconstruct the original key from an intent instead of guessing where an ID ends.
const matches = (base: string, owner: StorageScope) => {
  const suffix = owner._tag === "Account" ? "account" : owner.workspaceId;
  return (
    owner.userId !== "" &&
    suffix !== "" &&
    (owner._tag === "Account" || suffix !== "account") &&
    base === `${LEGACY_PREFIX}${owner.userId}:${suffix}`
  );
};

const sameScope = (a: StorageScope, b: StorageScope) =>
  a._tag === b._tag &&
  a.userId === b.userId &&
  (a._tag === "Account" || (b._tag === "Workspace" && a.workspaceId === b.workspaceId));

/** The key names the scope, verified against the scope every queued intent carries. */
const resolveScope = Effect.fnUntraced(function* (base: string, rows: ReadonlyArray<Intent>) {
  const named = Arr.dedupeWith(
    Arr.map(rows, (row) => row.scope),
    sameScope,
  );
  if (named.length > 1) return yield* refuse("legacy outbox names several scopes");
  const [owner] = named;
  if (owner !== undefined) {
    if (matches(base, owner)) return owner;
    return yield* refuse("legacy outbox names another scope");
  }
  const [userId, last, extra] = Str.split(":")(Str.slice(LEGACY_PREFIX.length)(base));
  if (extra !== undefined) return yield* refuse("legacy scope key is ambiguous");
  if (userId === "" || last === undefined || last === "")
    return yield* refuse("legacy scope key names no scope");
  return last === "account"
    ? ({ _tag: "Account", userId } as const)
    : ({ _tag: "Workspace", userId, workspaceId: last } as const);
});

// Every read here follows enumeration under the cutover lock.
const read = Effect.fnUntraced(function* (source: LegacySource, key: string, limit: number) {
  const raw = yield* source.get(key);
  if (raw === null) return yield* refuse("listed legacy value is missing");
  return { raw, oversized: raw.length > limit };
});

const readOutbox = Effect.fnUntraced(function* (source: LegacySource, key: string, limit: number) {
  const found = yield* read(source, key, limit);

  if (found.oversized) return yield* refuse("legacy outbox exceeds the size limit");
  const decoded = decodeOutbox(found.raw);
  if (Option.isNone(decoded)) return yield* refuse("legacy outbox is undecodable");
  const value = decoded.value;
  const rows = Schema.is(OutboxPayload)(value) ? value.rows : value;
  const ids = new Set(Arr.map(rows, (row) => row.id));
  if (ids.size !== rows.length) return yield* refuse("legacy outbox repeats an intent id");
  return rows;
});

const readLostAt = Effect.fnUntraced(function* (source: LegacySource, key: string, limit: number) {
  const found = yield* read(source, key, limit);

  // Discarding the loss timestamp would extend how long a signed-out session keeps its data.
  const decoded = found.oversized ? Option.none() : decodeLostAt(found.raw);
  if (Option.isNone(decoded)) return yield* refuse("legacy lostAt is undecodable");
  return Option.fromNullishOr(decoded.value);
});

/** Confirmed data is refetchable: invalid caches import empty, without a checkpoint. */
const readCache = Effect.fnUntraced(function* (source: LegacySource, key: string, limit: number) {
  const { raw, oversized } = yield* read(source, key, limit);
  if (oversized) return yield* refuse("legacy cache exceeds the size limit");
  const cache = decodeCache(raw);
  return Option.match(cache, {
    onNone: () => EMPTY_CACHE,
    onSome: (value): LegacyCache => ({
      records: value.records,
      lists: value.lists,
      lookups: value.lookups ?? [],
      progress: value.progress ?? [],
      views: value.views ?? [],
      checkpoint: value.checkpoint,
    }),
  });
});

const readScope = Effect.fnUntraced(function* (
  source: LegacySource,
  base: string,
  present: ReadonlySet<Suffix>,
  limit: number,
) {
  const rows = present.has("outbox") ? yield* readOutbox(source, `${base}:outbox`, limit) : [];
  const scope = yield* resolveScope(base, rows);
  const lostAt = present.has("lostAt")
    ? yield* readLostAt(source, `${base}:lostAt`, limit)
    : Option.none<number>();
  const cache = present.has("cache")
    ? yield* readCache(source, `${base}:cache`, limit)
    : EMPTY_CACHE;
  return { scope, rows, lostAt, cache };
});

const readRegistry = Effect.fnUntraced(function* (source: LegacySource, limit: number) {
  const { raw, oversized } = yield* read(source, LEGACY_REGISTRY_KEY, limit);
  const decoded = oversized ? Option.none<readonly string[]>() : decodeRegistry(raw);
  if (Option.isNone(decoded) || !Arr.every(decoded.value, Str.startsWith(LEGACY_PREFIX)))
    return yield* refuse("legacy registry is undecodable");
  return decoded.value;
});

/** Groups data keys by scope base; a key under the prefix with an unknown shape is refused. */
const groupKeys = (keys: ReadonlyArray<string>) =>
  Effect.forEach(
    keys,
    (key) =>
      Option.match(splitKey(key), {
        onNone: () => refuse("legacy scope key has an unknown suffix"),
        onSome: (split) => Effect.succeed(split),
      }),
    { concurrency: 1 },
  ).pipe(
    Effect.map((splits) => {
      const groups = new Map<string, Set<Suffix>>();
      for (const [base, suffix] of splits) {
        const group = groups.get(base) ?? new Set<Suffix>();
        group.add(suffix);
        groups.set(base, group);
      }
      return groups;
    }),
  );

/**
 * Finds every legacy scope, from the registry and from keys an interrupted write or a lost
 * registry left behind. Fails with `StorageAborted` when data cannot be imported exactly.
 */
export const discoverLegacy = Effect.fn("discoverLegacy")(function* (
  source: LegacySource,
  options: LegacyOptions = {},
) {
  const limit = options.maxValueLength ?? LEGACY_VALUE_LIMIT;
  const listed = yield* source.keys;
  const keys = Arr.sort(Arr.filter(listed, isLegacyKey), Str.Order);
  const groups = yield* groupKeys(Arr.filter(keys, (key) => key !== LEGACY_REGISTRY_KEY));
  const registered = keys.includes(LEGACY_REGISTRY_KEY) ? yield* readRegistry(source, limit) : [];
  const bases = Arr.sort(Arr.dedupe([...groups.keys(), ...registered]), Str.Order);
  const scopes = yield* Effect.forEach(
    bases,
    (base) => readScope(source, base, groups.get(base) ?? new Set(), limit),
    { concurrency: 1 },
  );
  return { keys, scopes } satisfies LegacyDiscovery;
});
