import {
  StorageAborted,
  type StorageError,
  StorageQuota,
  type StorageScope,
  StorageUnavailable,
  StorageVersionChanged,
} from "@kvitbit/ui-port/local";
import * as Arr from "effect/Array";
import * as Cause from "effect/Cause";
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
const alreadyRolledBack = /cannot rollback - no transaction is active/i;
const isQuota = Schema.is(StorageQuota);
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
// SQLITE_FULL can roll back the transaction itself. Without an inTransaction
// probe the native driver retries ROLLBACK and Effect promotes both errors to defects.
const recoverQuota = (cause: Cause.Cause<StorageError>) => {
  const [failure, cleanup] = cause.reasons;
  if (
    cause.reasons.length === 2 &&
    failure !== undefined &&
    cleanup !== undefined &&
    Cause.isDieReason(failure) &&
    isQuota(failure.defect) &&
    Cause.isDieReason(cleanup) &&
    SqlError.isSqlError(cleanup.defect) &&
    alreadyRolledBack.test(String(cleanup.defect.reason.cause))
  )
    return Effect.fail(failure.defect);
  return Effect.failCause(cause);
};

export const transaction =
  (sql: SqlClient.SqlClient) =>
  <A>(work: Effect.Effect<A, StorageError>) =>
    sql.withTransaction(work).pipe(
      Effect.provideService(SqlClient.BeginTransaction, "BEGIN IMMEDIATE"),
      Effect.mapError((error) => (SqlError.isSqlError(error) ? storageFailure(error) : error)),
      Effect.catchCause(recoverQuota),
      Effect.catchDefect((defect) =>
        Effect.logError("SQLite transaction defect", defect).pipe(
          Effect.andThen(Effect.fail(unavailable())),
        ),
      ),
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

export const scopes = `CREATE TABLE local_scope (
  scope_key TEXT PRIMARY KEY NOT NULL,
  generation INTEGER NOT NULL DEFAULT 0 CHECK (generation >= 0),
  migration_state TEXT NOT NULL DEFAULT 'pending'
) WITHOUT ROWID`;

const outboxSchema = [
  `CREATE TABLE local_session (
    lifetime INTEGER PRIMARY KEY AUTOINCREMENT,
    scope_key TEXT UNIQUE NOT NULL REFERENCES local_scope(scope_key) ON DELETE CASCADE,
    lost_at INTEGER,
    confirmations TEXT NOT NULL DEFAULT '[]'
  )`,
  `CREATE TRIGGER start_session AFTER INSERT ON local_scope BEGIN
    INSERT INTO local_session(scope_key) VALUES (NEW.scope_key);
  END`,
  `CREATE TABLE local_intent (
    lifetime INTEGER NOT NULL REFERENCES local_session(lifetime) ON DELETE CASCADE,
    id TEXT NOT NULL,
    seq INTEGER NOT NULL,
    aggregate TEXT NOT NULL,
    body TEXT NOT NULL,
    PRIMARY KEY (lifetime, id),
    UNIQUE (lifetime, seq)
  ) WITHOUT ROWID`,
  "CREATE INDEX local_aggregate ON local_intent(lifetime, aggregate, seq)",
];

const version = (sql: SqlClient.SqlClient) =>
  statement(sql`PRAGMA user_version`).pipe(Effect.map((rows) => rows[0]?.["user_version"]));
const cacheSchema = [
  `CREATE TABLE cache_record (
    scope_key TEXT NOT NULL REFERENCES local_scope(scope_key) ON DELETE CASCADE,
    collection TEXT NOT NULL, id TEXT NOT NULL, revision INTEGER NOT NULL,
    payload TEXT NOT NULL, invalidated INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (scope_key, collection, id)
  ) WITHOUT ROWID`,
  `CREATE TABLE cache_list (
    scope_key TEXT NOT NULL REFERENCES local_scope(scope_key) ON DELETE CASCADE,
    collection TEXT NOT NULL, page TEXT NOT NULL,
    payload TEXT NOT NULL, invalidated INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (scope_key, collection, page)
  ) WITHOUT ROWID`,
  // Summaries can precede their detail records. Membership belongs only to a page.
  `CREATE TABLE cache_member (
    scope_key TEXT NOT NULL, collection TEXT NOT NULL, page TEXT NOT NULL, id TEXT NOT NULL,
    PRIMARY KEY (scope_key, collection, page, id),
    FOREIGN KEY (scope_key, collection, page) REFERENCES cache_list ON DELETE CASCADE
  ) WITHOUT ROWID`,
  "CREATE INDEX cache_reverse ON cache_member(scope_key, collection, id, page)",
  `CREATE TABLE cache_checkpoint (
    scope_key TEXT PRIMARY KEY REFERENCES local_scope(scope_key) ON DELETE CASCADE,
    payload TEXT NOT NULL
  ) WITHOUT ROWID`,
];

const validate = Effect.fn("SQLite.validate")(function* (
  sql: SqlClient.SqlClient,
  expected: readonly string[],
) {
  const objects = yield* statement(
    sql`SELECT sql FROM sqlite_master WHERE name NOT GLOB 'sqlite_*' LIMIT ${expected.length + 1}`,
  );
  if (
    objects.length !== expected.length ||
    Arr.some(expected, (ddl) => !Arr.some(objects, (row) => row["sql"] === ddl))
  )
    return yield* mismatch();
});

const migrateCache = Effect.fn("SQLite.migrateCache")(function* (sql: SqlClient.SqlClient) {
  const current = yield* version(sql);
  if (current === 0) {
    yield* validate(sql, []);
    yield* statement(sql.unsafe(scopes));
  }
  if (current === 0 || current === 1) {
    yield* validate(sql, [scopes]);
    for (const ddl of cacheSchema) yield* statement(sql.unsafe(ddl));
    yield* statement(sql`PRAGMA user_version = 2`);
  }
});

// A database-wide marker outlives every scope, even after the last sign-out.
const ledger = `CREATE TABLE local_import (
  version INTEGER PRIMARY KEY CHECK (version = 1),
  remaining TEXT NOT NULL,
  phase TEXT NOT NULL CHECK (phase IN ('copied','cleanup','done'))
)`;

const captureSchema = [
  "CREATE TABLE capture_import (id INTEGER PRIMARY KEY CHECK(id=1), phase TEXT NOT NULL, remaining TEXT NOT NULL)",
  `CREATE TABLE capture_job (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    owner TEXT NOT NULL,
    workspace TEXT NOT NULL,
    id TEXT NOT NULL,
    body TEXT NOT NULL,
    UNIQUE(owner, workspace, id)
  )`,
  "CREATE INDEX capture_order ON capture_job(owner, workspace, seq)",
  `CREATE TABLE capture_file (
    job INTEGER NOT NULL REFERENCES capture_job(seq) ON DELETE CASCADE,
    id TEXT PRIMARY KEY NOT NULL,
    ref TEXT UNIQUE NOT NULL
  )`,
  "CREATE INDEX capture_files ON capture_file(job)",
  "CREATE TABLE capture_value (slot TEXT PRIMARY KEY NOT NULL, owner TEXT, body TEXT NOT NULL)",
];

const normalizedCacheSchema = [
  `CREATE TABLE cache_lookup (
    scope_key TEXT NOT NULL REFERENCES local_scope(scope_key) ON DELETE CASCADE,
    id TEXT NOT NULL,
    generation INTEGER NOT NULL,
    payload TEXT NOT NULL,
    invalidated INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (scope_key, id)
  ) WITHOUT ROWID`,
  `CREATE TABLE cache_progress (
    scope_key TEXT NOT NULL REFERENCES local_scope(scope_key) ON DELETE CASCADE,
    collection TEXT NOT NULL,
    payload TEXT NOT NULL,
    invalidated INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (scope_key, collection)
  ) WITHOUT ROWID`,
  `CREATE TABLE cache_view (
    scope_key TEXT NOT NULL REFERENCES local_scope(scope_key) ON DELETE CASCADE,
    view_key TEXT NOT NULL,
    saved_at INTEGER NOT NULL,
    payload TEXT NOT NULL,
    PRIMARY KEY (scope_key, view_key)
  ) WITHOUT ROWID`,
];

const migrateRecords = Effect.fn("SQLite.migrateRecords")(function* (sql: SqlClient.SqlClient) {
  yield* migrateCache(sql);
  if ((yield* version(sql)) === 2) {
    yield* validate(sql, [scopes, ...cacheSchema]);
    for (const ddl of outboxSchema) yield* statement(sql.unsafe(ddl));
    yield* statement(sql`INSERT INTO local_session(scope_key) SELECT scope_key FROM local_scope`);
    yield* statement(sql`PRAGMA user_version = 3`);
  }
  if ((yield* version(sql)) === 3) {
    yield* validate(sql, [scopes, ...cacheSchema, ...outboxSchema]);
    yield* statement(sql.unsafe(ledger));
    yield* statement(sql`PRAGMA user_version = 4`);
  }
});
const migrate = Effect.fn("SQLite.migrate")(function* (sql: SqlClient.SqlClient) {
  yield* migrateRecords(sql);
  const previous = [scopes, ...cacheSchema, ...outboxSchema, ledger];
  if ((yield* version(sql)) === 4) {
    yield* validate(sql, previous);
    for (const ddl of captureSchema) yield* statement(sql.unsafe(ddl));
    yield* statement(sql`PRAGMA user_version = 5`);
  }
  const v5 = [...previous, ...captureSchema];
  if ((yield* version(sql)) === 5) {
    yield* validate(sql, v5);
    for (const ddl of normalizedCacheSchema) yield* statement(sql.unsafe(ddl));
    yield* statement(sql`PRAGMA user_version = 6`);
  }
  yield* checkVersion(sql);
  yield* validate(sql, [...v5, ...normalizedCacheSchema]);
});

export const checkVersion = Effect.fn("SQLite.checkVersion")(function* (sql: SqlClient.SqlClient) {
  if ((yield* version(sql)) !== 6) return yield* mismatch();
});

const encode = Schema.encodeEffect(Schema.fromJsonString(Schema.Array(Schema.String)));
export const scopeKey = (scope: StorageScope) =>
  scope._tag === "Account"
    ? encode(["Account", scope.userId])
    : encode(["Workspace", scope.userId, scope.workspaceId]);

const Metadata = Schema.Struct({
  lifetime: Schema.Int,
  generation: Schema.Int,
  migration_state: Schema.String,
});
const ensureScope = Effect.fn("SQLite.ensureScope")(function* (
  sql: SqlClient.SqlClient,
  scope: StorageScope,
) {
  yield* checkVersion(sql);
  const key = yield* scopeKey(scope).pipe(Effect.mapError(mismatch));
  yield* statement(
    sql`INSERT INTO local_scope(scope_key) VALUES (${key}) ON CONFLICT(scope_key) DO NOTHING`,
  );
  const rows = yield* statement(
    sql`SELECT lifetime, generation, migration_state FROM local_scope JOIN local_session USING(scope_key) WHERE scope_key = ${key}`,
  );
  return yield* Schema.decodeUnknownEffect(Metadata)(rows[0]).pipe(Effect.mapError(mismatch));
});

export const initialize = Effect.fn("SQLite.initialize")(function* (sql: SqlClient.SqlClient) {
  yield* writer.withPermits(1)(configure(sql));
  yield* transaction(sql)(migrate(sql));
  return (scope: StorageScope) => transaction(sql)(ensureScope(sql, scope));
});
