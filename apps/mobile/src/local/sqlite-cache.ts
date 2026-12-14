import {
  CachedCollection,
  CachedList,
  CachedRecord,
  type CachePlan,
  CachePlanner,
  Checkpoint,
  emptyCache,
  emptyPlan,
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
  "readRecord" | "readList" | "readCheckpoint" | "readCoverage" | "commitCache" | "wipeCache"
>;
type Database = SqlClient.SqlClient;
const invalid = () => StorageAborted.make({ reason: "Invalid SQLite cache row" });
const encode = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));
const json = (value: CachedList | CachedRecord | Checkpoint | null) =>
  encode(value).pipe(Effect.mapError(invalid));

const decode = <A>(schema: Schema.Codec<A>) => {
  const parse = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Unknown));
  const valid = Schema.is(schema);
  return Effect.fnUntraced(function* (rows: readonly object[]) {
    const [row] = rows;
    if (row === undefined) return Option.none<A>();
    if (!("payload" in row)) return yield* invalid();
    const value = yield* parse(row.payload).pipe(Effect.mapError(invalid));
    // Keep original key order for the planner’s serialized progress comparison.
    if (!valid(value)) return yield* invalid();
    return Option.some(
      "invalidated" in row && row.invalidated === 1 ? { ...value, stale: true } : value,
    );
  });
};
const record = decode(CachedRecord);
const list = decode(CachedList);
const checkpoint = decode(Checkpoint);

function readers(sql: Database, scope: string) {
  return {
    readRecord: (collection: CachedRecord["collection"], id: string) =>
      statement(
        sql`SELECT payload, invalidated FROM cache_record WHERE scope_key=${scope} AND collection=${collection} AND id=${id}`,
      ).pipe(Effect.flatMap(record)),
    readList: (collection: CachedCollection, key: string) =>
      statement(
        sql`SELECT payload, invalidated FROM cache_list WHERE scope_key=${scope} AND collection=${collection} AND page=${key}`,
      ).pipe(Effect.flatMap(list)),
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
  const ordinary = Arr.filter(plan.putRecords, (row) => row.collection !== "lookups");
  const lookups = Arr.filter(plan.putRecords, (row) => row.collection === "lookups");
  yield* writeRecords(sql, scope, ordinary);
  // Replay just this snapshot through the shared generation and redaction rule.
  for (const row of lookups) {
    const key = CachePlanner.recordKey(row.collection, row.id);
    const current = yield* readers(sql, scope).readRecord(row.collection, row.id);
    const records = new Map(
      current.pipe(
        Option.toArray,
        Arr.map((value) => [key, value] as const),
      ),
    );
    const next = CachePlanner.applyCachePlan(
      { ...emptyCache, records },
      { ...emptyPlan, putRecords: [row] },
    );
    yield* writeRecords(sql, scope, Array.from(next.records.values()));
  }
  for (const { collection, id } of plan.staleRecords)
    yield* statement(
      sql`UPDATE cache_record SET invalidated=1 WHERE scope_key=${scope} AND collection=${collection} AND id=${id}`,
    );
  for (const { collection, id } of plan.deleteRecords)
    yield* statement(
      sql`DELETE FROM cache_record WHERE scope_key=${scope} AND collection=${collection} AND id=${id}`,
    );
});

// One point read for the backfill marker: its invalidation records the changed ids in its body.
// Its ids stay empty, so membership links never need rewriting.
const invalidate = Effect.fn("SQLite.invalidate")(function* (
  sql: Database,
  scope: string,
  collection: CachedCollection,
  plan: CachePlan,
) {
  const key = CachePlanner.backfillKey;
  const marker = yield* readers(sql, scope).readList(collection, key);
  yield* statement(
    sql`UPDATE cache_list SET invalidated=1 WHERE scope_key=${scope} AND collection=${collection} AND invalidated=0`,
  );
  if (Option.isNone(marker)) return;
  const payload = yield* json(CachePlanner.invalidateList(marker.value, plan));
  yield* statement(
    sql`UPDATE cache_list SET payload=${payload}, invalidated=1 WHERE scope_key=${scope} AND collection=${collection} AND page=${key}`,
  );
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
  for (const collection of plan.staleLists) yield* invalidate(sql, scope, collection, plan);
  for (const { collection, id } of plan.dropListsWith)
    yield* statement(sql`DELETE FROM cache_list WHERE scope_key=${scope} AND collection=${collection} AND page IN
      (SELECT page FROM cache_member WHERE scope_key=${scope} AND collection=${collection} AND id=${id})`);
});

const apply = Effect.fn("SQLite.apply")(function* (sql: Database, scope: string, raw: CachePlan) {
  const read = readers(sql, scope);
  const head = yield* read.readCheckpoint;
  const plan = CachePlanner.guardPlan(head, raw);
  if (plan.progressAfter !== undefined) {
    const { collection, key, previous } = plan.progressAfter;
    const saved = yield* read.readList(collection, key);
    if ((yield* saved.pipe(Option.getOrNull, json)) !== (yield* json(previous))) return;
  }
  yield* updateRecords(sql, scope, plan);
  yield* updateLists(sql, scope, plan);
  if (Option.isSome(plan.checkpoint))
    yield* statement(sql`INSERT INTO cache_checkpoint(scope_key,payload) VALUES (${scope},${yield* json(plan.checkpoint.value)})
      ON CONFLICT(scope_key) DO UPDATE SET payload=excluded.payload`);
});

const wipe = Effect.fn("SQLite.wipe")(function* (sql: Database, scope: string) {
  yield* statement(sql`DELETE FROM cache_checkpoint WHERE scope_key=${scope}`);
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
  const coverage = Effect.fn("SQLite.coverage")(function* (key: string) {
    const head = yield* read.readCheckpoint;
    const markers = yield* Effect.forEach(CachedCollection.literals, (c) => read.readList(c, key), {
      concurrency: 1,
    });
    return { checkpoint: head, markers: Arr.getSomes(markers) };
  });
  const cache: Cache = {
    readRecord: (collection, id) => atomic(read.readRecord(collection, id)),
    readList: (collection, key) => atomic(read.readList(collection, key)),
    readCheckpoint: atomic(read.readCheckpoint),
    readCoverage: (key) => atomic(coverage(key)),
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

// Import runs inside the caller’s transaction. Never retry quota failures with a partial cache.
export const importCache = (sql: Database) => (scope: string) => ({
  ...readers(sql, scope),
  // A snapshot can contain any lookup generation, including a redaction.
  // The live planner only accepts the immediate successor of the current row.
  write: Effect.fn("SQLite.restoreCache")(function* (plan: CachePlan) {
    yield* writeRecords(sql, scope, plan.putRecords);
    yield* apply(sql, scope, { ...plan, putRecords: [] });
  }),
});
