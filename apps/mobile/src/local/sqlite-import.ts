import { StorageAborted, type StorageError, StorageVersionChanged } from "@kvitbit/ui-port/local";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type * as SqlClient from "effect/sql/SqlClient";
import type { SqliteLocks } from "../platform/sqlite-lock-factory";
import { exclusive, type ImportSource } from "./legacy-fence";
import { discoverLegacy } from "./legacy-import";
import { importCache } from "./sqlite-cache";
import { readRows, reduce } from "./sqlite-outbox";
import { metadata, sqlitePersistence } from "./sqlite-persistence";
import { checkVersion, ensureScope, scopeKey, statement, transaction } from "./sqlite-store";

type Database = SqlClient.SqlClient;
type Snapshot = Effect.Success<ReturnType<typeof discoverLegacy>>;
type Entry = Snapshot["scopes"][number];
const owned = /^kvitbit-native:scope:.+:.+:(cache|outbox|lostAt)$/;
const invalid = () =>
  StorageAborted.make({ reason: "Local upgrade verification failed. Repair storage and retry." });
const incompatible = () => StorageVersionChanged.make({ readOnly: true });
const manifest = Schema.String.pipe(Schema.Array, Schema.fromJsonString);
const ledger = Schema.Struct({
  version: Schema.Literal(1),
  phase: Schema.Literals(["copied", "cleanup", "done"]),
  remaining: manifest,
});
const status = Effect.fn("SQLite.importStatus")(function* (sql: Database) {
  yield* checkVersion(sql);
  const rows = yield* statement(sql`SELECT version,phase,remaining FROM local_import`);
  if (rows.length === 0) return null;
  if (rows.length !== 1) return yield* incompatible();
  return yield* Schema.decodeUnknownEffect(ledger)(rows[0]).pipe(Effect.mapError(incompatible));
});

const copy = Effect.fn("SQLite.copyScope")(function* (sql: Database, entry: Entry) {
  const { scope, cache, rows, lostAt } = entry;
  const { lifetime } = yield* ensureScope(sql, scope);
  const key = yield* scopeKey(scope).pipe(Effect.mapError(invalid));
  yield* reduce(sql, lifetime, scope, () => [rows, undefined]);
  yield* statement(
    sql`UPDATE local_session SET lost_at=${Option.getOrNull(lostAt)} WHERE lifetime=${lifetime}`,
  );
  yield* importCache(sql)(key).write(cache);
});

const verifyScope = Effect.fn("SQLite.verifyScope")(function* (sql: Database, entry: Entry) {
  const { scope, cache } = entry;
  const key = yield* scopeKey(scope).pipe(Effect.mapError(invalid));
  const [session] = yield* statement(
    sql`SELECT lifetime FROM local_session WHERE scope_key=${key}`,
  );
  const lifetime = yield* Schema.decodeUnknownEffect(Schema.Int)(session?.["lifetime"]).pipe(
    Effect.mapError(invalid),
  );
  const meta = yield* metadata(sql, lifetime, scope);
  const rows = yield* readRows(sql, lifetime, scope);
  if (!(Equal.equals(rows, entry.rows) && Equal.equals(meta.lost, entry.lostAt)))
    return yield* invalid();
  const read = importCache(sql)(key);
  const checkpoint = yield* read.readCheckpoint;
  if (!Equal.equals(checkpoint, Option.fromNullishOr(cache.checkpoint))) return yield* invalid();
  for (const record of cache.records) {
    const saved = yield* read.readRecord(record.collection, record.id);
    if (!Equal.equals(saved, Option.some(record))) return yield* invalid();
  }
  for (const list of cache.lists) {
    const saved = yield* read.readList(list.collection, list.key);
    if (!Equal.equals(saved, Option.some(list))) return yield* invalid();
  }
  for (const row of cache.lookups) {
    const saved = yield* read.readLookup(row.id);
    if (!Equal.equals(saved, Option.some(row))) return yield* invalid();
  }
  for (const row of cache.progress) {
    const saved = yield* read.readProgress(row.collection);
    if (!Equal.equals(saved, Option.some(row))) return yield* invalid();
  }
  for (const row of cache.views) {
    const saved = yield* read.readView(row.key);
    if (!Equal.equals(saved, Option.some(row))) return yield* invalid();
  }
});

const verify = Effect.fn("SQLite.verifyImport")(function* (sql: Database, snapshot: Snapshot) {
  const [row] = yield* statement(sql`SELECT count(*) AS n FROM local_scope`);
  if (row?.["n"] !== snapshot.scopes.length) return yield* invalid();
  for (const entry of snapshot.scopes) yield* verifyScope(sql, entry);
});

export type Boundary =
  | "discovered"
  | "inserted"
  | "validated"
  | "marked"
  | "committed"
  | "readback"
  | "sealed"
  | "removed";
type Probe = (step: Boundary) => Effect.Effect<void, StorageError>;
const commit = Effect.fn("SQLite.commitImport")(function* (
  sql: Database,
  snapshot: Snapshot,
  probe: Probe,
) {
  if ((yield* status(sql)) !== null) return yield* incompatible();
  // Prior experimental stores have no trustworthy merge order.
  if ((yield* statement(sql`SELECT 1 FROM local_scope LIMIT 1`)).length > 0)
    return yield* invalid();
  for (const entry of snapshot.scopes) {
    yield* copy(sql, entry);
    yield* probe("inserted");
  }
  yield* verify(sql, snapshot);
  yield* probe("validated");
  const keys = yield* Schema.encodeEffect(manifest)(snapshot.keys).pipe(Effect.mapError(invalid));
  yield* statement(
    sql`INSERT INTO local_import(version,phase,remaining) VALUES(1,'copied',${keys})`,
  );
  yield* probe("marked");
});

const advance = Effect.fn("SQLite.advanceImport")(function* (
  sql: Database,
  phase: "cleanup" | "done",
) {
  yield* checkVersion(sql);
  yield* statement(
    sql`UPDATE local_import SET phase=${phase}, remaining=CASE WHEN ${phase}='done' THEN '[]' ELSE remaining END WHERE version=1`,
  );
});

const resume = Effect.fn("SQLite.resume")(function* (
  sql: Database,
  source: ImportSource,
  probe: Probe,
) {
  const atomic = transaction(sql);
  const marker = yield* source.marker;
  const existing = yield* atomic(status(sql));
  if (existing !== null) {
    if (marker !== "sealed" && marker !== "frozen") return yield* incompatible();
    return { state: existing, marker };
  }
  if (marker !== null && marker !== "frozen") return yield* incompatible();
  if (marker === null) yield* source.mark("frozen");
  const snapshot = yield* discoverLegacy(source);
  yield* probe("discovered");
  yield* atomic(commit(sql, snapshot, probe));
  yield* probe("committed");
  const state = yield* atomic(status(sql));
  if (state === null) return yield* invalid();
  return { state, marker };
});

const migrate = Effect.fn("SQLite.import")(function* (
  sql: Database,
  source: ImportSource,
  probe: Probe,
) {
  const atomic = transaction(sql);
  const { state, marker } = yield* resume(sql, source, probe);
  if (state.phase === "done") {
    if (marker !== "sealed") return yield* incompatible();
    return;
  }
  if (state.phase === "copied") {
    const original = yield* discoverLegacy(source);
    if (!Equal.equals(original.keys, state.remaining)) return yield* invalid();
    yield* atomic(verify(sql, original));
    yield* probe("readback");
    yield* atomic(advance(sql, "cleanup"));
  }
  yield* source.mark("sealed");
  yield* probe("sealed");
  for (const key of state.remaining) {
    if (key !== "kvitbit-native:scopes" && !owned.test(key)) return yield* invalid();
    yield* source.remove(key);
    yield* probe("removed");
  }
  yield* atomic(advance(sql, "done"));
});

// No persistence handle escapes until committed readback and legacy retirement
// finish. A failed cleanup resumes from its manifest, never from partial JSON.
export const upgradePersistence = Effect.fn("SQLite.upgradePersistence")(function* (
  sql: Database,
  source: ImportSource,
  locks: SqliteLocks,
  run: <A>(work: Effect.Effect<A, StorageError>) => Effect.Effect<A, StorageError> = (work) => work,
  probe: Probe = () => Effect.void,
) {
  return yield* exclusive(locks)(
    Effect.gen(function* () {
      const persistence = yield* sqlitePersistence(sql, run);
      yield* run(migrate(sql, source, probe));
      return persistence;
    }),
  );
});
