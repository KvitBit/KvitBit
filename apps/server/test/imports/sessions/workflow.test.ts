/** The durable worker: it finishes a session on its own and backs off while something is away. */
import { expect, test } from "bun:test";
import type { ImportSessionWake } from "@kvitbit/core";
import { Documents, Unavailable } from "@kvitbit/domain/contract";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";
import * as WorkflowEngine from "effect/workflow/WorkflowEngine";
import {
  ImportSessionWorkflow,
  ImportSessionWorkflowLive,
} from "../../../src/runtime/importSessionWorkflow";
import { ImportSessionJobsLive } from "../../../src/wiring/workflows";
import { ACME, invoices, runSessions, world } from "./support";

const T = 30_000;

/** The real handler and starter on one memory engine; the first `failures` saves cannot finish. */
const workflows = (failures: number) => {
  let left = failures;
  const documents = Layer.effect(
    Documents,
    Documents.pipe(
      Effect.map((live) => ({
        ...live,
        importHistorical: (caller, input, options) =>
          Effect.suspend(() => {
            left -= 1;
            return left >= 0
              ? Unavailable.make({ dependency: "exchange_rates" })
              : live.importHistorical(caller, input, options);
          }),
      })),
    ),
  );
  return Layer.mergeAll(ImportSessionWorkflowLive, ImportSessionJobsLive).pipe(
    Layer.provideMerge(Layer.merge(WorkflowEngine.layerMemory, documents)),
  );
};

/** Moves the clock until the wake completes; answers with its result and the minutes it took. */
const finished = Effect.fn("test.finished")(function* (wake: ImportSessionWake) {
  const executionId = yield* ImportSessionWorkflow.executionId(wake);
  for (let minutes = 0; minutes < 600; minutes += 1) {
    for (let look = 0; look < 40; look += 1) {
      const result = yield* ImportSessionWorkflow.poll(executionId);
      if (Option.isSome(result) && result.value._tag === "Complete")
        return { exit: result.value.exit, minutes };
      yield* Effect.promise(() => Bun.sleep(minutes === 0 ? 10 : 2));
    }
    yield* TestClock.adjust("1 minute");
  }
  return yield* Effect.die("the workflow did not finish");
});

const wakeOf = Effect.fn("test.wakeOf")(function* () {
  const sql = yield* SqlClient.SqlClient;
  const { caller, start, view } = yield* world;
  const { id } = yield* start([ACME, invoices({ id: "10", number: "A-1" })]);
  const [row] = yield* sql<{ readonly wake: number }>`select wake from import_sessions`;
  const wake: ImportSessionWake = {
    workspaceId: caller.workspaceId,
    sessionId: id,
    wake: row?.wake ?? -1,
  };
  return { wake, shown: view(id), sql };
});

test(
  "starting a session runs it to the end without anybody watching",
  () =>
    runSessions(
      Effect.gen(function* () {
        const { wake, shown } = yield* wakeOf();
        const { exit, minutes } = yield* finished(wake);
        expect(exit).toMatchObject({ _tag: "Success", value: "done" });
        expect(minutes).toBe(0);
        const done = yield* shown;
        expect(done).toMatchObject({ state: "completed", settled: 2 });
      }).pipe(Effect.provide(workflows(0))),
    ),
  T,
);

test(
  "a dependency that comes back is tried again with growing pauses",
  () =>
    runSessions(
      Effect.gen(function* () {
        const { wake, shown, sql } = yield* wakeOf();
        const { exit, minutes } = yield* finished(wake);
        expect(exit).toMatchObject({ _tag: "Success", value: "done" });
        // 5, 10, 20, 40 and 80 seconds.
        expect(minutes).toBeGreaterThanOrEqual(3);
        const done = yield* shown;
        expect(done).toMatchObject({ state: "completed", settled: 2 });
        const stopped = yield* sql`select id from import_attempts where state='stopped'`;
        expect(stopped.length).toBe(5);
      }).pipe(Effect.provide(workflows(5))),
    ),
  T,
);
