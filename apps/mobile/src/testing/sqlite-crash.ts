import * as Sqlite from "@effect/sql-sqlite-bun/SqliteClient";
import { OutboxReducer as reducer } from "@kvitbit/ui-port/local";
import * as Effect from "effect/Effect";
import * as Reactivity from "effect/reactivity/Reactivity";
import { sqlitePersistence } from "../local/sqlite-persistence";

// Run only inside the disposable process started by the recovery test.
export const replay = Effect.fnUntraced(function* (
  filename: string,
  phase: string,
  crash: () => never,
) {
  const reactivity = yield* Reactivity.make;
  const sql = yield* Sqlite.make({ filename, disableWAL: true }).pipe(
    Effect.provideService(Reactivity.Reactivity, reactivity),
  );
  const persistence = yield* sqlitePersistence(sql);
  const scope = { _tag: "Workspace", userId: "user", workspaceId: "workspace" } as const;
  const db = yield* persistence.open(scope);
  if (phase === "enqueue") {
    yield* db.updateOutbox((rows) => [
      reducer.enqueue(
        rows,
        {
          scope,
          id: "create",
          kind: "contacts.create",
          requestKey: "stable",
          aggregate: null,
          target: null,
          payload: { name: "Sample" },
          expectedRevision: null,
        },
        500,
      ).outbox,
      undefined,
    ]);
  } else if (phase === "claim") {
    yield* db.updateOutbox((rows) => [reducer.begin(rows, "create", 600), undefined]);
  } else {
    const reply = { _tag: "Ok", id: "server", revision: 1, body: null } as const;
    yield* db.updateOutbox((rows) => {
      const settled = reducer.settle(rows, "create", reply, 700);
      if (phase === "ack") crash();
      return [settled.outbox, undefined];
    });
  }
  crash();
});
