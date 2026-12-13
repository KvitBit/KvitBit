import {
  StorageAborted,
  type StorageError,
  StorageQuota,
  type StorageScope,
  StorageUnavailable,
  StorageVersionChanged,
} from "@kvitbit/ui-port/local";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as SqlClient from "effect/sql/SqlClient";
import * as SqlError from "effect/sql/SqlError";

// Serialize writers across independently scoped opens in this JS runtime.
const writer = Semaphore.makeUnsafe(1);
const unavailable = () => StorageUnavailable.make({ reason: "SQLite unavailable" });
const mismatch = () => StorageVersionChanged.make({ readOnly: true });

const quota = /SQLITE_FULL|database or disk is full|no space left/i;
const contention = /SQLITE_(BUSY|LOCKED)|database (?:table )?is locked/i;
const aborted = /SQLITE_(ABORT|INTERRUPT|CONSTRAINT)|abort|interrupt|constraint failed/i;
export const storageFailure = (error: Error): StorageError => {
  const cause = SqlError.isSqlError(error) ? error.reason.cause : error;
  const message = cause instanceof Error ? cause.message : String(cause);
  if (quota.test(message)) return StorageQuota.make({});
  if (contention.test(message)) return StorageAborted.make({ reason: "SQLite busy" });
  if (aborted.test(message)) return StorageAborted.make({ reason: "SQLite transaction aborted" });
  return unavailable();
};

// OP-SQLite promises have no cancellation hook. Await each statement before
// allowing interruption to reach withTransaction and trigger rollback.
export const statement = <A>(query: Effect.Effect<A, SqlError.SqlError>) =>
  Effect.uninterruptible(query).pipe(Effect.mapError(storageFailure));
export const transaction =
  (sql: SqlClient.SqlClient) =>
  <A>(work: Effect.Effect<A, StorageError>) =>
    sql.withTransaction(work).pipe(
      Effect.provideService(SqlClient.BeginTransaction, "BEGIN IMMEDIATE"),
      Effect.mapError((error) => (SqlError.isSqlError(error) ? storageFailure(error) : error)),
      writer.withPermits(1),
    );

const configure = Effect.fn("SQLite.configure")(function* (sql: SqlClient.SqlClient) {
  yield* statement(sql`PRAGMA busy_timeout = 250`);
  yield* statement(sql`PRAGMA journal_mode = WAL`);
  yield* statement(sql`PRAGMA synchronous = FULL`);
  yield* statement(sql`PRAGMA foreign_keys = ON`);
  const [journal] = yield* statement(sql`PRAGMA journal_mode`);
  const [sync] = yield* statement(sql`PRAGMA synchronous`);
  const [keys] = yield* statement(sql`PRAGMA foreign_keys`);
  const [busy] = yield* statement(sql`PRAGMA busy_timeout`);
  if (
    journal?.["journal_mode"] !== "wal" ||
    sync?.["synchronous"] !== 2 ||
    keys?.["foreign_keys"] !== 1 ||
    busy?.["timeout"] !== 250
  )
    return yield* unavailable();
});

const scopes = `CREATE TABLE local_scope (
  scope_key TEXT PRIMARY KEY NOT NULL,
  generation INTEGER NOT NULL DEFAULT 0 CHECK (generation >= 0),
  migration_state TEXT NOT NULL DEFAULT 'pending'
) WITHOUT ROWID`;

const version = (sql: SqlClient.SqlClient) =>
  statement(sql`PRAGMA user_version`).pipe(Effect.map((rows) => rows[0]?.["user_version"]));
const schema = (sql: SqlClient.SqlClient) =>
  statement(sql`SELECT sql FROM sqlite_master WHERE name NOT GLOB 'sqlite_*' LIMIT 2`);

const migrate = Effect.fn("SQLite.migrate")(function* (sql: SqlClient.SqlClient) {
  const current = yield* version(sql);
  if (current === 0) {
    if ((yield* schema(sql)).length > 0) return yield* mismatch();
    yield* statement(sql.unsafe(scopes));
    yield* statement(sql`PRAGMA user_version = 1`);
  }
  const objects = yield* schema(sql);
  if ((yield* version(sql)) !== 1 || objects.length !== 1 || objects[0]?.["sql"] !== scopes)
    return yield* mismatch();
});

const encode = Schema.encodeEffect(Schema.fromJsonString(Schema.Array(Schema.String)));
export const scopeKey = (scope: StorageScope) =>
  scope._tag === "Account"
    ? encode(["Account", scope.userId])
    : encode(["Workspace", scope.userId, scope.workspaceId]);

const Metadata = Schema.Struct({ generation: Schema.Finite, migration_state: Schema.String });
const ensureScope = Effect.fn("SQLite.ensureScope")(function* (
  sql: SqlClient.SqlClient,
  scope: StorageScope,
) {
  if ((yield* version(sql)) !== 1) return yield* mismatch();
  const key = yield* scopeKey(scope).pipe(Effect.mapError(mismatch));
  yield* statement(
    sql`INSERT INTO local_scope(scope_key) VALUES (${key}) ON CONFLICT(scope_key) DO NOTHING`,
  );
  const rows = yield* statement(
    sql`SELECT generation, migration_state FROM local_scope WHERE scope_key = ${key}`,
  );
  return yield* Schema.decodeUnknownEffect(Metadata)(rows[0]).pipe(Effect.mapError(mismatch));
});

export const initialize = Effect.fn("SQLite.initialize")(function* (sql: SqlClient.SqlClient) {
  yield* writer.withPermits(1)(configure(sql));
  yield* transaction(sql)(migrate(sql));
  return (scope: StorageScope) => transaction(sql)(ensureScope(sql, scope));
});
