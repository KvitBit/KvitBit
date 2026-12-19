import {
  CachedCollection,
  CachedList,
  CachedRecord,
  type CachePlan,
  CachePlanner,
  Checkpoint,
  CollectionProgress,
  LookupSnapshot,
  SavedView,
  type ScopeStorage,
  StorageAborted,
  type StorageError,
  type StorageScope,
} from "@kvitbit/ui-port/local";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type * as SqlClient from "effect/sql/SqlClient";
import { checkVersion, scopeKey, statement, transaction } from "./sqlite-store";

type Cache = Pick<
  ScopeStorage,
  | "readRecord"
  | "readList"
  | "readLookup"
  | "readProgress"
  | "readView"
  | "readCheckpoint"
  | "readCoverage"
  | "commitCache"
  | "wipeCache"
>;
type Database = SqlClient.SqlClient;
const invalid = () => StorageAborted.make({ reason: "Invalid SQLite cache row" });
const encode = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));
const json = (
  value:
    | CachedList
    | CachedRecord
    | Checkpoint
    | CollectionProgress
    | LookupSnapshot
    | SavedView
    | null,
) => encode(value).pipe(Effect.mapError(invalid));

interface StoredRow {
  readonly payload?: unknown;
  readonly invalidated?: unknown;
}

const decodeRow = <A, E>(schema: Schema.Codec<A, E>) => {
  const decode = Schema.decodeUnknownEffect(Schema.fromJsonString(schema));
  return Effect.fnUntraced(function* (row: StoredRow) {
    if (row.payload === undefined) return yield* invalid();
    const value = yield* decode(row.payload).pipe(Effect.mapError(invalid));
    return row.invalidated === 1 ? { ...value, stale: true } : value;
  });
};

const decodeOne = <A, E>(schema: Schema.Codec<A, E>) => {
  const one = decodeRow(schema);
  return Effect.fnUntraced(function* (rows: readonly StoredRow[]) {
    const [row] = rows;
    if (row === undefined) return Option.none<A>();
    const decoded = yield* one(row);
    return Option.some(decoded);
  });
};

const record = decodeOne(CachedRecord);
const list = decodeOne(CachedList);
const lookup = decodeOne(LookupSnapshot);
const progress = decodeOne(CollectionProgress);
const view = decodeOne(SavedView);
const viewRow = decodeRow(SavedView);
const checkpoint = decodeOne(Checkpoint);

function readers(sql: Database, scope: string) {
  return {
    readRecord: (collection: CachedCollection, id: string) =>
      statement(
        sql`SELECT payload, invalidated FROM cache_record WHERE scope_key=${scope} AND collection=${collection} AND id=${id}`,
      ).pipe(Effect.flatMap(record)),
    readList: (collection: CachedCollection, key: string) =>
      statement(
        sql`SELECT payload, invalidated FROM cache_list WHERE scope_key=${scope} AND collection=${collection} AND page=${key}`,
      ).pipe(Effect.flatMap(list)),
    readLookup: (id: string) =>
      statement(
        sql`SELECT payload, invalidated FROM cache_lookup WHERE scope_key=${scope} AND id=${id}`,
      ).pipe(Effect.flatMap(lookup)),
    readProgress: (collection: CachedCollection) =>
      statement(
        sql`SELECT payload, invalidated FROM cache_progress WHERE scope_key=${scope} AND collection=${collection}`,
      ).pipe(Effect.flatMap(progress)),
    readView: (key: string) =>
      statement(
        sql`SELECT payload FROM cache_view WHERE scope_key=${scope} AND view_key=${key}`,
      ).pipe(Effect.flatMap(view)),
    readViews: statement(
      sql`SELECT payload FROM cache_view WHERE scope_key=${scope} ORDER BY saved_at DESC, view_key ASC`,
    ).pipe(Effect.flatMap((rows) => Effect.forEach(rows, viewRow, { concurrency: 1 }))),
    readCheckpoint: statement(
      sql`SELECT payload FROM cache_checkpoint WHERE scope_key=${scope}`,
    ).pipe(Effect.flatMap(checkpoint)),
  };
}

const writeRecords = Effect.fn("SQLite.writeRecords")(function* (
  sql: Database,
  scope: string,
  records: CachePlan["putRecords"],
) {
  // At most 500 parameters per statement, even for an unpaged price list.
  for (const batch of Arr.chunksOf(records, 100)) {
    const rows = yield* Effect.forEach(
      batch,
      Effect.fnUntraced(function* (row) {
        return {
          scope_key: scope,
          collection: row.collection,
          id: row.id,
          revision: row.revision,
          payload: yield* json(row),
        };
      }),
      { concurrency: 1 },
    );
    yield* statement(sql`INSERT INTO cache_record ${sql.insert(rows)}
      ON CONFLICT(scope_key, collection, id) DO UPDATE SET
      revision=excluded.revision, payload=excluded.payload, invalidated=0
      WHERE excluded.revision >= cache_record.revision`);
  }
});

const updateRecords = Effect.fn("SQLite.updateRecords")(function* (
  sql: Database,
  scope: string,
  plan: CachePlan,
) {
  yield* writeRecords(sql, scope, plan.putRecords);
  for (const { collection, id } of plan.staleRecords)
    yield* statement(
      sql`UPDATE cache_record SET invalidated=1 WHERE scope_key=${scope} AND collection=${collection} AND id=${id}`,
    );
  for (const { collection, id } of plan.deleteRecords)
    yield* statement(
      sql`DELETE FROM cache_record WHERE scope_key=${scope} AND collection=${collection} AND id=${id}`,
    );
});

const writeLookupRow = Effect.fn("SQLite.writeLookupRow")(function* (
  sql: Database,
  scope: string,
  row: LookupSnapshot,
) {
  const payload = yield* json(row);
  const invalidated = row.stale ? 1 : 0;
  yield* statement(sql`INSERT INTO cache_lookup(scope_key,id,generation,payload,invalidated)
    VALUES (${scope},${row.id},${row.generation},${payload},${invalidated})
    ON CONFLICT(scope_key, id) DO UPDATE SET
    generation=excluded.generation, payload=excluded.payload, invalidated=excluded.invalidated`);
});

const updateLookup = Effect.fn("SQLite.updateLookup")(function* (
  sql: Database,
  scope: string,
  plan: CachePlan,
) {
  if (plan.putLookup !== undefined) {
    const current = yield* readers(sql, scope).readLookup(plan.putLookup.id);
    const merged = CachePlanner.mergeLookup(current, plan.putLookup);
    if (Option.isSome(merged)) yield* writeLookupRow(sql, scope, merged.value);
  }
  if (plan.deleteLookup !== undefined) {
    yield* statement(
      sql`DELETE FROM cache_lookup WHERE scope_key=${scope} AND id=${plan.deleteLookup}`,
    );
  }
});

const writeProgressRow = Effect.fn("SQLite.writeProgressRow")(function* (
  sql: Database,
  scope: string,
  row: CollectionProgress,
) {
  const payload = yield* json(row);
  const invalidated = row.stale ? 1 : 0;
  yield* statement(sql`INSERT INTO cache_progress(scope_key,collection,payload,invalidated)
    VALUES (${scope},${row.collection},${payload},${invalidated})
    ON CONFLICT(scope_key, collection) DO UPDATE SET
    payload=excluded.payload, invalidated=excluded.invalidated`);
});

const updateProgress = Effect.fn("SQLite.updateProgress")(function* (
  sql: Database,
  scope: string,
  plan: CachePlan,
) {
  if (plan.putProgress !== undefined) yield* writeProgressRow(sql, scope, plan.putProgress);
  const read = readers(sql, scope);
  for (const collection of plan.staleLists) {
    const current = yield* read.readProgress(collection);
    if (Option.isSome(current)) {
      yield* writeProgressRow(sql, scope, CachePlanner.invalidateProgress(current.value, plan));
    }
  }
});

const updateLists = Effect.fn("SQLite.updateLists")(function* (
  sql: Database,
  scope: string,
  plan: CachePlan,
) {
  for (const row of plan.putLists) {
    const { collection, key } = row;
    // Cascading the old page also removes links omitted by its replacement.
    yield* statement(
      sql`DELETE FROM cache_list WHERE scope_key=${scope} AND collection=${collection} AND page=${key}`,
    );
    yield* statement(
      sql`INSERT INTO cache_list(scope_key,collection,page,payload) VALUES (${scope},${collection},${key},${yield* json(row)})`,
    );
    for (const ids of Arr.chunksOf(row.ids, 100)) {
      const links = Arr.map(ids, (id) => ({ scope_key: scope, collection, page: key, id }));
      yield* statement(sql`INSERT INTO cache_member ${sql.insert(links)} ON CONFLICT DO NOTHING`);
    }
  }
  for (const collection of plan.staleLists) {
    yield* statement(
      sql`UPDATE cache_list SET invalidated=1 WHERE scope_key=${scope} AND collection=${collection} AND invalidated=0`,
    );
  }
  for (const { collection, id } of plan.dropListsWith)
    yield* statement(sql`DELETE FROM cache_list WHERE scope_key=${scope} AND collection=${collection} AND page IN
      (SELECT page FROM cache_member WHERE scope_key=${scope} AND collection=${collection} AND id=${id})`);
});

const writeViewRow = Effect.fn("SQLite.writeViewRow")(function* (
  sql: Database,
  scope: string,
  row: SavedView,
) {
  const payload = yield* json(row);
  yield* statement(sql`INSERT INTO cache_view(scope_key,view_key,saved_at,payload)
    VALUES (${scope},${row.key},${row.savedAt},${payload})
    ON CONFLICT(scope_key, view_key) DO UPDATE SET
    saved_at=excluded.saved_at, payload=excluded.payload`);
});

const updateViews = Effect.fn("SQLite.updateViews")(function* (
  sql: Database,
  scope: string,
  head: Option.Option<Checkpoint>,
  plan: CachePlan,
) {
  if (plan.view !== undefined) {
    if (plan.view.value === null) {
      yield* statement(sql`DELETE FROM cache_view WHERE scope_key=${scope}`);
      return;
    }
    const existing = yield* readers(sql, scope).readViews;
    const kept = CachePlanner.boundViews(existing, plan.view.value);
    const keptKeys = new Set(Arr.map(kept, (row) => row.key));
    for (const row of existing) {
      if (!keptKeys.has(row.key)) {
        yield* statement(
          sql`DELETE FROM cache_view WHERE scope_key=${scope} AND view_key=${row.key}`,
        );
      }
    }
    const saved = Arr.findFirst(kept, (row) => row.key === plan.view?.value?.key);
    if (Option.isSome(saved)) yield* writeViewRow(sql, scope, saved.value);
    return;
  }
  if (CachePlanner.viewsClearedByCheckpoint(head, plan.checkpoint)) {
    yield* statement(sql`DELETE FROM cache_view WHERE scope_key=${scope}`);
  }
});

const apply = Effect.fn("SQLite.apply")(function* (sql: Database, scope: string, raw: CachePlan) {
  const read = readers(sql, scope);
  const head = yield* read.readCheckpoint;
  const plan = CachePlanner.guardPlan(head, raw);
  if (plan.progressAfter !== undefined) {
    const saved = yield* read.readProgress(plan.progressAfter.collection);
    if (!CachePlanner.sameProgress(Option.getOrNull(saved), plan.progressAfter.previous)) return;
  }
  yield* updateRecords(sql, scope, plan);
  yield* updateLists(sql, scope, plan);
  yield* updateLookup(sql, scope, plan);
  yield* updateProgress(sql, scope, plan);
  yield* updateViews(sql, scope, head, plan);
  if (Option.isSome(plan.checkpoint))
    yield* statement(sql`INSERT INTO cache_checkpoint(scope_key,payload) VALUES (${scope},${yield* json(plan.checkpoint.value)})
      ON CONFLICT(scope_key) DO UPDATE SET payload=excluded.payload`);
});

const wipe = Effect.fn("SQLite.wipe")(function* (sql: Database, scope: string) {
  yield* statement(sql`DELETE FROM cache_checkpoint WHERE scope_key=${scope}`);
  yield* statement(sql`DELETE FROM cache_view WHERE scope_key=${scope}`);
  yield* statement(sql`DELETE FROM cache_progress WHERE scope_key=${scope}`);
  yield* statement(sql`DELETE FROM cache_lookup WHERE scope_key=${scope}`);
  yield* statement(sql`DELETE FROM cache_list WHERE scope_key=${scope}`);
  yield* statement(sql`DELETE FROM cache_record WHERE scope_key=${scope}`);
});

export const openCache = Effect.fn("SQLite.openCache")(function* (
  sql: Database,
  identity: StorageScope,
  run: <A>(effect: Effect.Effect<A, StorageError>) => Effect.Effect<A, StorageError> = (effect) =>
    effect,
  guard: Effect.Effect<void, StorageError> = checkVersion(sql),
) {
  const scope = yield* scopeKey(identity).pipe(Effect.mapError(invalid));
  const read = readers(sql, scope);
  const atomic = <A>(work: Effect.Effect<A, StorageError>) =>
    guard.pipe(Effect.andThen(work), transaction(sql), run);
  const coverage = Effect.fn("SQLite.coverage")(function* () {
    const head = yield* read.readCheckpoint;
    const rows = yield* Effect.forEach(CachedCollection.literals, (c) => read.readProgress(c), {
      concurrency: 1,
    });
    return { checkpoint: head, progress: Arr.getSomes(rows) };
  });
  const cache: Cache = {
    readRecord: (collection, id) => atomic(read.readRecord(collection, id)),
    readList: (collection, key) => atomic(read.readList(collection, key)),
    readLookup: (id) => atomic(read.readLookup(id)),
    readProgress: (collection) => atomic(read.readProgress(collection)),
    readView: (key) => atomic(read.readView(key)),
    readCheckpoint: atomic(read.readCheckpoint),
    readCoverage: atomic(coverage()),
    wipeCache: atomic(wipe(sql, scope)),
    commitCache: (plan) => {
      const commit = atomic(apply(sql, scope, plan));
      if (CachePlanner.preserveOnQuota(plan)) return commit;
      return commit.pipe(
        Effect.catchTag("StorageQuota", () =>
          wipe(sql, scope).pipe(
            Effect.andThen(apply(sql, scope, { ...plan, checkpoint: Option.none() })),
            atomic,
          ),
        ),
      );
    },
  };
  return cache;
});

export interface RestoreCacheInput {
  readonly records: ReadonlyArray<CachedRecord>;
  readonly lists: ReadonlyArray<CachedList>;
  readonly lookups: ReadonlyArray<LookupSnapshot>;
  readonly progress: ReadonlyArray<CollectionProgress>;
  readonly views: ReadonlyArray<SavedView>;
  readonly checkpoint: Checkpoint | null;
}

// Import runs inside the caller's transaction. Never retry quota failures with a partial cache.
export const importCache = (sql: Database) => (scope: string) => ({
  ...readers(sql, scope),
  // A snapshot can contain any lookup generation, including a redaction.
  // The live planner only accepts the immediate successor of the current row.
  write: Effect.fn("SQLite.restoreCache")(function* (snapshot: RestoreCacheInput) {
    yield* writeRecords(sql, scope, snapshot.records);
    for (const row of snapshot.lookups) yield* writeLookupRow(sql, scope, row);
    for (const row of snapshot.progress) yield* writeProgressRow(sql, scope, row);
    for (const row of snapshot.views) yield* writeViewRow(sql, scope, row);
    if (snapshot.lists.length > 0) {
      yield* updateLists(sql, scope, {
        putRecords: [],
        deleteRecords: [],
        staleRecords: [],
        putLists: snapshot.lists,
        staleLists: [],
        dropListsWith: [],
        checkpoint: Option.none(),
        readAtCursor: Option.none(),
        checkpointAfter: Option.none(),
      });
    }
    if (snapshot.checkpoint !== null) {
      yield* statement(sql`INSERT INTO cache_checkpoint(scope_key,payload) VALUES (${scope},${yield* json(snapshot.checkpoint)})
        ON CONFLICT(scope_key) DO UPDATE SET payload=excluded.payload`);
    }
  }),
});
