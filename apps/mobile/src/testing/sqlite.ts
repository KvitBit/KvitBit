import * as BunServices from "@effect/platform-bun/BunServices";
import * as Sqlite from "@effect/sql-sqlite-bun/SqliteClient";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Reactivity from "effect/reactivity/Reactivity";
import * as SqlClient from "effect/sql/SqlClient";

export const database = <E>(
  exercise: (
    a: SqlClient.SqlClient,
    b: SqlClient.SqlClient,
    payloadCount: () => number,
  ) => Effect.Effect<void, E>,
) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const directory = yield* fs.makeTempDirectoryScoped();
    let payloads = 0;
    const open = Sqlite.make({
      filename: `${directory}/test.sqlite`,
      busyTimeout: 250,
      disableWAL: true,
      transformResultNames: (name) => {
        if (name === "payload") payloads++;
        return name;
      },
    });
    const a = yield* open;
    const b = yield* open;
    // Match the native driver's deferred default. The writer must override it.
    yield* exercise(a, b, () => payloads).pipe(
      Effect.provideService(SqlClient.BeginTransaction, "BEGIN"),
    );
  }).pipe(Effect.scoped, Effect.provide([BunServices.layer, Reactivity.layer]), Effect.runPromise);
