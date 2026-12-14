import * as SqliteClient from "@effect/sql-sqlite-react-native/SqliteClient";
import * as Effect from "effect/Effect";
import * as Reactivity from "effect/reactivity/Reactivity";
import { checkVersion, initialize, statement, transaction } from "../src/local/sqlite-store";

// Use a separate open after timing to avoid warming the measured connection.
export const probe = Effect.gen(function* () {
  const reactivity = yield* Reactivity.make;
  const sql = yield* SqliteClient.make({ filename: "kvitbit-local.sqlite" }).pipe(
    Effect.provideService(Reactivity.Reactivity, reactivity),
  );
  yield* initialize(sql);
  const [version] = yield* statement(sql`SELECT sqlite_version() AS version`);
  const plan = yield* statement(
    sql`EXPLAIN QUERY PLAN SELECT payload, invalidated FROM cache_record WHERE scope_key='scope' AND collection='contacts' AND id='id'`,
  );
  return { version: version?.["version"], plan: plan[0]?.["detail"] };
}).pipe(SqliteClient.withAsyncQuery, Effect.scoped);

// Exercise the platform driver without filling the device or changing the measured database.
export const pressure = Effect.gen(function* () {
  const reactivity = yield* Reactivity.make;
  const sql = yield* SqliteClient.make({ filename: "pressure.sqlite" }).pipe(
    Effect.provideService(Reactivity.Reactivity, reactivity),
  );
  yield* initialize(sql);
  const future = yield* statement(sql`PRAGMA user_version=6`).pipe(
    Effect.andThen(checkVersion(sql)),
    transaction(sql),
    Effect.result,
  );
  if (future._tag !== "Failure" || future.failure._tag !== "StorageVersionChanged")
    return yield* Effect.fail("future-schema");
  yield* checkVersion(sql);
  yield* statement(sql`PRAGMA max_page_count=1`);
  const result = yield* sql`INSERT INTO local_scope(scope_key) VALUES (hex(zeroblob(524288)))`.pipe(
    statement,
    transaction(sql),
    Effect.result,
  );
  const [row] = yield* statement(sql`SELECT count(*) AS n FROM local_scope`);
  if (row?.["n"] !== 0 || result._tag !== "Failure") return yield* Effect.fail("partial-commit");
  return result.failure._tag;
}).pipe(SqliteClient.withAsyncQuery, Effect.scoped);
