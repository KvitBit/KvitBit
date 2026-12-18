import {
  EpochMillis,
  type LocalPersistenceService,
  type ScopeStorage,
  StorageAborted,
  type StorageError,
  type StorageScope,
} from "@kvitbit/ui-port/local";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import type * as SqlClient from "effect/sql/SqlClient";
import { openCache } from "./sqlite-cache";
import { confirmationCodec, invalid, readRows, reduce } from "./sqlite-outbox";
import { checkVersion, initialize, scopeKey, statement, transaction } from "./sqlite-store";

const decodeScope = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Union([
      Schema.Tuple([Schema.Literal("Account"), Schema.String]),
      Schema.Tuple([Schema.Literal("Workspace"), Schema.String, Schema.String]),
    ]),
  ),
);
const parseScope = Effect.fn("SQLite.parseScope")(function* (key: string) {
  const parts = yield* decodeScope(key).pipe(Effect.mapError(invalid));
  const scope: StorageScope =
    parts[0] === "Account"
      ? { _tag: "Account", userId: parts[1] }
      : { _tag: "Workspace", userId: parts[1], workspaceId: parts[2] };
  if ((yield* scopeKey(scope).pipe(Effect.mapError(invalid))) !== key) return yield* invalid();
  return scope;
});

const liveSession = Effect.fn("SQLite.liveSession")(function* (
  sql: SqlClient.SqlClient,
  lifetime: number,
  scope: StorageScope,
) {
  yield* checkVersion(sql);
  const key = yield* scopeKey(scope).pipe(Effect.mapError(invalid));
  const [row] = yield* statement(
    sql`SELECT lost_at, confirmations FROM local_session WHERE lifetime=${lifetime} AND scope_key=${key}`,
  );
  if (row === undefined)
    return yield* StorageAborted.make({ reason: "SQLite scope handle expired" });
  return row;
});

export const metadata = Effect.fn("SQLite.metadata")(function* (
  sql: SqlClient.SqlClient,
  lifetime: number,
  scope: StorageScope,
) {
  const row = yield* liveSession(sql, lifetime, scope);
  const lost = yield* Schema.decodeUnknownEffect(Schema.NullOr(EpochMillis))(row["lost_at"]).pipe(
    Effect.mapError(invalid),
  );
  const confirmations = yield* Schema.decodeUnknownEffect(confirmationCodec, {
    onExcessProperty: "error",
  })(row["confirmations"]).pipe(Effect.mapError(invalid));
  return { lost: Option.fromNullishOr(lost), confirmations };
});

type Run = <A>(work: Effect.Effect<A, StorageError>) => Effect.Effect<A, StorageError>;
const storage = Effect.fn("SQLite.storage")(function* (
  sql: SqlClient.SqlClient,
  lifetime: number,
  scope: StorageScope,
  run: Run,
) {
  const current = metadata(sql, lifetime, scope);
  const atomic: Run = (work) => run(transaction(sql)(work));
  const checked: Run = (work) => current.pipe(Effect.andThen(work), atomic);
  const cache = yield* openCache(sql, scope, run, Effect.asVoid(liveSession(sql, lifetime, scope)));
  const result: ScopeStorage = {
    ...cache,
    readOutbox: checked(readRows(sql, lifetime, scope)),
    readConfirmations: current.pipe(
      Effect.map((m) => m.confirmations),
      atomic,
    ),
    updateOutbox: (f) =>
      current.pipe(
        Effect.flatMap((m) => reduce(sql, lifetime, scope, m.confirmations, f)),
        atomic,
      ),
    readLostAt: current.pipe(
      Effect.map((m) => m.lost),
      atomic,
    ),
    updateLostAt: (f) =>
      atomic(
        Effect.gen(function* () {
          const { lost } = yield* current;
          const next = f(lost);
          const stamp = yield* next.pipe(
            Option.getOrNull,
            Schema.decodeEffect(Schema.NullOr(EpochMillis)),
            Effect.mapError(invalid),
          );
          yield* statement(
            sql`UPDATE local_session SET lost_at=${stamp} WHERE lifetime=${lifetime}`,
          );
          return next;
        }),
      ),
  };
  return result;
});

export const sqlitePersistence = Effect.fn("SQLite.persistence")(function* (
  sql: SqlClient.SqlClient,
  run: Run = (work) => work,
) {
  const ensure = yield* run(initialize(sql));
  const persistence: LocalPersistenceService = {
    open: (scope) =>
      run(ensure(scope)).pipe(Effect.flatMap(({ lifetime }) => storage(sql, lifetime, scope, run))),
    scopes: run(
      transaction(sql)(
        Effect.gen(function* () {
          yield* checkVersion(sql);
          const rows = yield* statement(
            sql<{ scope_key: string }>`SELECT scope_key FROM local_scope ORDER BY scope_key`,
          );
          return yield* Effect.forEach(rows, (row) => parseScope(row.scope_key), {
            concurrency: 1,
          });
        }),
      ),
    ),
    drop: (scope) =>
      run(
        transaction(sql)(
          Effect.gen(function* () {
            yield* checkVersion(sql);
            const key = yield* scopeKey(scope).pipe(Effect.mapError(invalid));
            const [row] = yield* statement(
              sql`SELECT lifetime FROM local_scope LEFT JOIN local_session USING(scope_key) WHERE scope_key=${key}`,
            );
            if (row === undefined) return;
            const lifetime = yield* Schema.decodeUnknownEffect(Schema.Int)(row["lifetime"]).pipe(
              Effect.mapError(invalid),
            );
            yield* metadata(sql, lifetime, scope);
            yield* readRows(sql, lifetime, scope);
            yield* statement(sql`DELETE FROM local_scope WHERE scope_key=${key}`);
          }),
        ),
      ),
    events: Stream.empty,
    persist: Effect.void,
  };
  return persistence;
});
