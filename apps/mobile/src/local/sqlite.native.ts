import * as SqliteClient from "@effect/sql-sqlite-react-native/SqliteClient";
import type { LocalCoordinationService } from "@kvitbit/ui-port/local";
import AsyncStorage from "@react-native-async-storage/async-storage";
import * as Effect from "effect/Effect";
import * as Reactivity from "effect/reactivity/Reactivity";
import { openCapture } from "../platform/capture/capture-sqlite";
import { collectReceiptFiles, validReceiptRef } from "../platform/capture/receipt-files";
import { sqliteLocks } from "../platform/sqlite-lock.native";
import { legacySource } from "./legacy-fence";
import { upgradePersistence } from "./sqlite-import";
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
  yield* openCapture(sql, {
    source: AsyncStorage,
    locks: sqliteLocks,
    valid: validReceiptRef,
    collect: collectReceiptFiles,
    run: SqliteClient.withAsyncQuery,
  });
  return {
    persistence,
    coordinate: (base: LocalCoordinationService): LocalCoordinationService => ({
      ...base,
      ...sqliteLocks,
    }),
  };
});
