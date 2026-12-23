import {
  type CachePlan,
  EpochMillis,
  type LocalPersistenceService,
  type OutboxUpdate,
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
import { applyCachePlanSql, openCache, wipeCacheSql } from "./sqlite-cache";
import { invalid, readRows, reduce } from "./sqlite-outbox";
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
    sql`SELECT lost_at FROM local_session WHERE lifetime=${lifetime} AND scope_key=${key}`,
  );
  if (row === undefined)
    return yield* StorageAborted.make({ reason: "SQLite scope handle expired" });
  return row;
});

const metadata = Effect.fn("SQLite.metadata")(function* (
  sql: SqlClient.SqlClient,
  lifetime: number,
  scope: StorageScope,
) {
  const row = yield* liveSession(sql, lifetime, scope);
  const lost = yield* Schema.decodeUnknownEffect(Schema.NullOr(EpochMillis))(row["lost_at"]).pipe(
    Effect.mapError(invalid),
  );
  return { lost: Option.fromNullishOr(lost) };
});

type Run = <A>(work: Effect.Effect<A, StorageError>) => Effect.Effect<A, StorageError>;

// ADR-0018: on quota, wipe the cache first so no reader sees a pre-mutation revision, retry
// without a checkpoint, and if that still hits quota settle the outbox alone.
const settleWithQuotaFallback = <A>({
  attempt,
  wipe,
  alone,
}: {
  readonly attempt: (stripCheckpoint: boolean) => Effect.Effect<A, StorageError>;
  readonly wipe: Effect.Effect<void, StorageError>;
  readonly alone: Effect.Effect<A, StorageError>;
}): Effect.Effect<A, StorageError> =>
  attempt(false).pipe(
    Effect.catchTag("StorageQuota", () =>
      wipe.pipe(
        Effect.andThen(attempt(true)),
        Effect.catchTag("StorageQuota", () => alone),
      ),
    ),
  );
const storage = Effect.fn("SQLite.storage")(function* (
  sql: SqlClient.SqlClient,
  lifetime: number,
  scope: StorageScope,
  run: Run,
) {
  const key = yield* scopeKey(scope).pipe(Effect.mapError(invalid));
  const current = metadata(sql, lifetime, scope);
  const atomic: Run = (work) => run(transaction(sql)(work));
  const checked: Run = (work) => current.pipe(Effect.andThen(work), atomic);
  const cache = yield* openCache(sql, scope, run, Effect.asVoid(liveSession(sql, lifetime, scope)));
  const settleTx =
    <A>(f: OutboxUpdate<A>, cachePlan: (result: A) => CachePlan | null) =>
    (stripCheckpoint: boolean): Effect.Effect<A, StorageError> =>
      checked(
        Effect.gen(function* () {
          const result = yield* reduce(sql, lifetime, scope, f);
          const plan = cachePlan(result);
          if (plan === null) return result;
          const raw = stripCheckpoint ? { ...plan, checkpoint: Option.none() } : plan;
          yield* applyCachePlanSql({ sql, scope: key, raw });
          return result;
        }),
      );
  const result: ScopeStorage = {
    ...cache,
    readOutbox: checked(readRows(sql, lifetime, scope)),
    updateOutbox: (f) => checked(reduce(sql, lifetime, scope, f)),
    settle: (f, cachePlan) => {
      const alone = checked(reduce(sql, lifetime, scope, f));
      if (cachePlan === undefined) return alone;
      const wipe = checked(wipeCacheSql({ sql, scope: key }));
      return settleWithQuotaFallback({ attempt: settleTx(f, cachePlan), wipe, alone });
    },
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
