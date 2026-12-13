import * as SqliteClient from "@effect/sql-sqlite-react-native/SqliteClient";
import type { StorageScope } from "@kvitbit/ui-port/local";
import * as Effect from "effect/Effect";
import * as Reactivity from "effect/reactivity/Reactivity";
import { openCache } from "./sqlite-cache";
import { initialize, storageFailure } from "./sqlite-store";

export const openNativeDatabase = Effect.fn("SQLite.open")(function* () {
  const reactivity = yield* Reactivity.make;
  const sql = yield* SqliteClient.make({ filename: "kvitbit-local.sqlite" }).pipe(
    Effect.provideService(Reactivity.Reactivity, reactivity),
    Effect.catchDefect((error) =>
      Effect.fail(storageFailure(error instanceof Error ? error : new Error("SQLite open failed"))),
    ),
  );
  const ensure = yield* SqliteClient.withAsyncQuery(initialize(sql));
  const ensureScope = (scope: StorageScope) => SqliteClient.withAsyncQuery(ensure(scope));
  return {
    ensureScope,
    openCache: (scope: StorageScope) =>
      Effect.andThen(ensureScope(scope), openCache(sql, scope, SqliteClient.withAsyncQuery)),
  };
});
