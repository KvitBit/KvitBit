import * as SqliteClient from "@effect/sql-sqlite-react-native/SqliteClient";
import type { LocalCoordinationShape } from "@kvitbit/ui-port/local";
import * as Effect from "effect/Effect";
import * as Reactivity from "effect/reactivity/Reactivity";
import { legacySource } from "./legacy-fence";
import { upgradePersistence } from "./sqlite-import";
import { sqliteLocks } from "./sqlite-lock.native";
import { storageFailure } from "./sqlite-store";

export const openNativeDatabase = Effect.fn("SQLite.open")(function* () {
  const reactivity = yield* Reactivity.make;
  const sql = yield* SqliteClient.make({ filename: "kvitbit-local.sqlite" }).pipe(
    Effect.provideService(Reactivity.Reactivity, reactivity),
    Effect.catchDefect((error) =>
      Effect.fail(storageFailure(error instanceof Error ? error : new Error("SQLite open failed"))),
    ),
  );
  if (!sqliteLocks.locksAvailable)
    return yield* storageFailure(new Error("Native locks unavailable"));
  const persistence = yield* upgradePersistence(
    sql,
    legacySource,
    sqliteLocks,
    SqliteClient.withAsyncQuery,
  );
  return {
    persistence,
    coordinate: (base: LocalCoordinationShape): LocalCoordinationShape => ({
      ...base,
      ...sqliteLocks,
    }),
  };
});
