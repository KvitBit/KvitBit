import { expect, test } from "bun:test";
import { clusterStorageMigrationsLayer } from "@kvitbit/adapters/jobs";
import * as Arr from "effect/Array";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as MachineId from "effect/cluster/MachineId";
import * as Snowflake from "effect/cluster/Snowflake";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as DurableClock from "effect/workflow/DurableClock";
import * as Workflow from "effect/workflow/Workflow";
import * as WorkflowEngine from "effect/workflow/WorkflowEngine";
import { PgliteTestDatabase } from "../../src/persistence";
import { makeClusterWorkerRuntimeLayer } from "../../src/runtime/runner";
import { pruneCompletedWorkflow } from "../../src/runtime/wakeRetention";

const freePort = (): number => {
  const probe = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response() });
  const port = probe.port ?? 0;
  probe.stop(true);
  return port;
};

const Done = Workflow.make("WakeRetentionDone", {
  payload: { id: Schema.String },
  success: Schema.Finite,
  idempotencyKey: ({ id }) => id,
});

const Sleeper = Workflow.make("WakeRetentionSleeper", {
  payload: { id: Schema.String },
  idempotencyKey: ({ id }) => id,
});

const Database = clusterStorageMigrationsLayer.pipe(Layer.provideMerge(PgliteTestDatabase));

const entityRows = (sql: SqlClient.SqlClient, entityType: string) =>
  sql<{ readonly cnt: string }>`
    SELECT count(*)::text AS cnt FROM cluster_messages WHERE entity_type = ${entityType}
  `.pipe(Effect.map((rows) => Number(rows[0]?.cnt ?? "0")));

test("pruning clears a settled workflow with its clock rows and keeps a suspended sleeper", async () => {
  const result = await Effect.runPromise(
    Effect.gen(function* () {
      const db = yield* Layer.build(Database);
      const sql = Context.get(db, SqlClient.SqlClient).withoutTransforms();
      const port = freePort();
      let runs = 0;
      const worker = yield* Layer.build(
        Layer.mergeAll(
          Done.toLayer(() =>
            DurableClock.sleep({ name: "short", duration: "1 millis", inMemoryThreshold: 0 }).pipe(
              Effect.andThen(
                Effect.sync(() => {
                  runs += 1;
                  return runs;
                }),
              ),
            ),
          ),
          Sleeper.toLayer(() =>
            DurableClock.sleep({ name: "long", duration: "1 hour", inMemoryThreshold: 0 }),
          ),
        ).pipe(
          Layer.provideMerge(
            makeClusterWorkerRuntimeLayer({
              env: "production",
              runnerCount: 1,
              host: "127.0.0.1",
              port,
              listenHost: "127.0.0.1",
            }),
          ),
          Layer.provide(Layer.succeedContext(db)),
        ),
      );
      const engine = Context.get(worker, WorkflowEngine.WorkflowEngine);
      const doneId = yield* Done.executionId({ id: "done-1" });
      const sleeperId = yield* Sleeper.executionId({ id: "sleeper-1" });

      yield* Done.execute({ id: "done-1" }).pipe(Effect.provide(worker));
      yield* Sleeper.execute({ id: "sleeper-1" }, { discard: true }).pipe(Effect.provide(worker));
      // Wait until the sleeper has suspended (its run request holds a final-kind reply).
      yield* engine.poll(Sleeper, sleeperId).pipe(
        Effect.flatMap((polled) =>
          Option.isSome(polled) ? Effect.void : Effect.fail("not suspended" as const),
        ),
        Effect.retry({ times: 100, schedule: Schedule.spaced("50 millis") }),
      );
      const before = {
        done: yield* entityRows(sql, "Workflow/WakeRetentionDone"),
        sleeper: yield* entityRows(sql, "Workflow/WakeRetentionSleeper"),
      };

      const future = (yield* Clock.currentTimeMillis) + 60_000;
      const prune = (completedBefore: number) =>
        Effect.all(
          [
            pruneCompletedWorkflow(Done, completedBefore),
            pruneCompletedWorkflow(Sleeper, completedBefore),
          ],
          { concurrency: 1 },
        ).pipe(Effect.provide(Context.merge(db, worker)));
      const notYet = yield* prune(future - 3_600_000);
      const pruned = yield* prune(future);

      const clocks = yield* sql<{ readonly entity_id: string }>`
        SELECT DISTINCT entity_id FROM cluster_messages WHERE entity_type = 'Workflow/-/DurableClock'
      `;
      const after = {
        done: yield* entityRows(sql, "Workflow/WakeRetentionDone"),
        sleeper: yield* entityRows(sql, "Workflow/WakeRetentionSleeper"),
      };
      const rerun = yield* Done.execute({ id: "done-1" }).pipe(Effect.provide(worker));
      return {
        before,
        notYet,
        pruned,
        after,
        clockIds: Arr.map(clocks, (row) => row.entity_id),
        doneId,
        sleeperId,
        rerun,
      };
    }).pipe(Effect.scoped),
  );
  expect(result.before.done).toBeGreaterThan(0);
  expect(result.before.sleeper).toBeGreaterThan(0);
  expect(result.notYet).toEqual([0, 0]);
  expect(result.pruned).toEqual([1, 0]);
  expect(result.after.done).toBe(0);
  expect(result.after.sleeper).toBe(result.before.sleeper);
  expect(result.clockIds).toEqual([result.sleeperId]);
  // A pruned key is a new request: it runs again, which is why every wake re-checks its row.
  expect(result.rerun).toBe(2);
}, 60_000);

test("pruning treats a failed run exit as settled and keeps recent or suspended runs", async () => {
  const kept = await Effect.runPromise(
    Effect.gen(function* () {
      const db = yield* Layer.build(Database);
      const sql = Context.get(db, SqlClient.SqlClient).withoutTransforms();
      const now = yield* Clock.currentTimeMillis;
      const old = now - 2 * 86_400_000;
      const snowflake = (at: number, sequence: number) =>
        String(Snowflake.make({ timestamp: at, machineId: MachineId.make(0), sequence }));
      const runs = [
        { id: "failed", at: old, payload: '{"_tag":"Failure","cause":[]}' },
        { id: "complete", at: old, payload: '{"_tag":"Success","value":{"_tag":"Complete"}}' },
        { id: "suspended", at: old, payload: '{"_tag":"Success","value":{"_tag":"Suspended"}}' },
        { id: "recent", at: now, payload: '{"_tag":"Success","value":{"_tag":"Complete"}}' },
      ];
      for (const [index, run] of runs.entries()) {
        const messageId = snowflake(run.at, index * 2);
        const replyId = snowflake(run.at, index * 2 + 1);
        yield* sql`
          INSERT INTO cluster_messages
            (id, message_id, shard_id, entity_type, entity_id, kind, tag, processed, request_id, last_reply_id)
          VALUES (${messageId}::bigint, ${`run/${run.id}`}, 'default:1', 'Workflow/WakeRetentionDone',
            ${run.id}, 0, 'run', true, ${messageId}::bigint, ${replyId}::bigint)
        `;
        yield* sql`
          INSERT INTO cluster_replies (id, kind, request_id, payload, acked)
          VALUES (${replyId}::bigint, 0, ${messageId}::bigint, ${run.payload}, false)
        `;
      }
      const pruned = yield* pruneCompletedWorkflow(Done, now - 86_400_000).pipe(
        Effect.provide(Layer.succeedContext(db)),
      );
      const rows = yield* sql<{ readonly entity_id: string }>`
        SELECT entity_id FROM cluster_messages ORDER BY entity_id
      `;
      return { pruned, left: Arr.map(rows, (row) => row.entity_id) };
    }).pipe(Effect.scoped),
  );
  expect(kept).toEqual({ pruned: 2, left: ["recent", "suspended"] });
}, 30_000);
