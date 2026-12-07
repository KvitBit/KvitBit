import { expect, test } from "bun:test";
import { clusterStorageMigrationsLayer } from "@kvitbit/adapters/jobs";
import * as Arr from "effect/Array";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Runner from "effect/cluster/Runner";
import * as RunnerAddress from "effect/cluster/RunnerAddress";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as DurableClock from "effect/workflow/DurableClock";
import * as Workflow from "effect/workflow/Workflow";
import type * as WorkflowEngine from "effect/workflow/WorkflowEngine";
import { PgliteTestDatabase } from "../../src/persistence";
import {
  makeClusterClientRuntimeLayer,
  makeClusterWorkerRuntimeLayer,
  RUNNER_NOTIFY_TIMEOUT,
} from "../../src/runtime/runner";

// Production + one worker selects the 24h storage poll on both runtimes, so any delivery within
// seconds came from an HTTP push or the deliver_at wakeup, not from polling.
const PROD_SINGLE = { env: "production", runnerCount: 1 } as const;

const freePort = (): number => {
  const probe = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response() });
  const port = probe.port ?? 0;
  probe.stop(true);
  return port;
};

const Ping = Workflow.make("IdleWakeupPing", {
  payload: { id: Schema.String },
  idempotencyKey: ({ id }) => id,
});

const Nap = Workflow.make("IdleWakeupNap", {
  payload: { id: Schema.String },
  idempotencyKey: ({ id }) => id,
});

const NAP_MS = 6_000;
const WORKER_ADDRESS = /^127\.0\.0\.1:/;

const Database = clusterStorageMigrationsLayer.pipe(Layer.provideMerge(PgliteTestDatabase));

const runnerRows = (sql: SqlClient.SqlClient) =>
  sql<{ readonly address: string }>`SELECT address FROM cluster_runners ORDER BY address`;

const awaitRunnerRow = (sql: SqlClient.SqlClient, address: string) =>
  runnerRows(sql).pipe(
    Effect.flatMap((rows) =>
      Arr.some(rows, (row) => row.address === address)
        ? Effect.void
        : Effect.fail("not registered" as const),
    ),
    Effect.retry({ times: 100, schedule: Schedule.spaced("50 millis") }),
  );

const buildWorker = <A>(
  db: Context.Context<SqlClient.SqlClient>,
  port: number,
  handlers: Layer.Layer<A, never, WorkflowEngine.WorkflowEngine>,
) =>
  Layer.build(
    handlers.pipe(
      Layer.provideMerge(
        makeClusterWorkerRuntimeLayer({
          ...PROD_SINGLE,
          host: "127.0.0.1",
          port,
          listenHost: "127.0.0.1",
        }),
      ),
      Layer.provide(Layer.succeedContext(db)),
    ),
  );

test("a workflow sent from the client runtime reaches the idle worker by HTTP push, not polling", async () => {
  const elapsed = await Effect.runPromise(
    Effect.gen(function* () {
      const db = yield* Layer.build(Database);
      const sql = Context.get(db, SqlClient.SqlClient);
      const port = freePort();
      const ran = yield* Deferred.make<number>();
      yield* buildWorker(
        db,
        port,
        Ping.toLayer(() =>
          Clock.currentTimeMillis.pipe(Effect.flatMap((at) => Deferred.succeed(ran, at))),
        ),
      );
      yield* awaitRunnerRow(sql, `127.0.0.1:${port}`);
      // Let the worker's boot-time storage read finish so only a push can deliver the message.
      yield* Effect.sleep("1 second");
      // No test-side wait for discovery: the client build itself waits for it.

      const client = yield* Layer.build(
        makeClusterClientRuntimeLayer(PROD_SINGLE).pipe(Layer.provide(Layer.succeedContext(db))),
      );
      const sentAt = yield* Clock.currentTimeMillis;
      yield* Ping.execute({ id: "push-1" }, { discard: true }).pipe(Effect.provide(client));
      const ranAt = yield* Deferred.await(ran).pipe(Effect.timeout("15 seconds"));
      return ranAt - sentAt;
    }).pipe(Effect.scoped),
  );
  expect(elapsed).toBeLessThan(5_000);
}, 60_000);

test("a persisted DurableClock sleep wakes the idle worker at its deliver_at, and boot prunes stale runners", async () => {
  const result = await Effect.runPromise(
    Effect.gen(function* () {
      const db = yield* Layer.build(Database);
      const sql = Context.get(db, SqlClient.SqlClient).withoutTransforms();
      const stale = Runner.make({
        address: RunnerAddress.make("10.42.0.9", 34431),
        groups: ["default"],
        weight: 1,
      });
      yield* sql`
          INSERT INTO cluster_runners (address, runner, healthy, last_heartbeat)
          VALUES ('10.42.0.9:34431', ${Runner.Runner.encodeSync(stale)}, true, NOW() - interval '3 days')
        `;

      const port = freePort();
      const woke = yield* Deferred.make<number>();
      const worker = yield* buildWorker(
        db,
        port,
        Nap.toLayer(() =>
          DurableClock.sleep({
            name: "nap",
            duration: `${NAP_MS} millis`,
            inMemoryThreshold: 0,
          }).pipe(
            Effect.andThen(Clock.currentTimeMillis),
            Effect.flatMap((at) => Deferred.succeed(woke, at)),
          ),
        ),
      );
      yield* awaitRunnerRow(sql, `127.0.0.1:${port}`);
      const runners = yield* runnerRows(sql);

      const startedAt = yield* Clock.currentTimeMillis;
      yield* Nap.execute({ id: "nap-1" }, { discard: true }).pipe(Effect.provide(worker));
      const wokeAt = yield* Deferred.await(woke).pipe(Effect.timeout("30 seconds"));
      const [clock] = yield* sql<{ readonly deliver_at: string }>`
          SELECT deliver_at::text AS deliver_at FROM cluster_messages WHERE deliver_at IS NOT NULL
        `;
      return { runners, clock, elapsed: wokeAt - startedAt };
    }).pipe(Effect.scoped),
  );
  expect(Arr.map(result.runners, (row) => row.address)).toEqual([
    expect.stringMatching(WORKER_ADDRESS),
  ]);
  expect(result.clock).toBeDefined();
  expect(result.elapsed).toBeGreaterThanOrEqual(NAP_MS);
  expect(result.elapsed).toBeLessThan(NAP_MS + 3_000);
}, 60_000);

test("a workflow sent to a runner that never answers is stored and returns within the notify bound", async () => {
  // Accepts the connection and never responds, like a blackholed or restarting worker VM.
  const stalled = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    idleTimeout: 0,
    fetch: () => Promise.withResolvers<Response>().promise,
  });
  const result = await Effect.runPromise(
    Effect.gen(function* () {
      const db = yield* Layer.build(Database);
      const sql = Context.get(db, SqlClient.SqlClient).withoutTransforms();
      const runner = Runner.make({
        address: RunnerAddress.make("127.0.0.1", stalled.port ?? 0),
        groups: ["default"],
        weight: 1,
      });
      yield* sql`
          INSERT INTO cluster_runners (address, runner, healthy, last_heartbeat)
          VALUES (${`127.0.0.1:${stalled.port}`}, ${Runner.Runner.encodeSync(runner)}, true, NOW())
        `;
      const client = yield* Layer.build(
        makeClusterClientRuntimeLayer(PROD_SINGLE).pipe(Layer.provide(Layer.succeedContext(db))),
      );
      const sentAt = yield* Clock.currentTimeMillis;
      yield* Ping.execute({ id: "stalled-1" }, { discard: true }).pipe(
        Effect.provide(client),
        Effect.timeout("20 seconds"),
      );
      const returnedAt = yield* Clock.currentTimeMillis;
      const stored = yield* sql<{ readonly entity_id: string }>`
          SELECT entity_id FROM cluster_messages WHERE entity_type = 'Workflow/IdleWakeupPing'
        `;
      return { elapsed: returnedAt - sentAt, stored: stored.length };
    }).pipe(Effect.scoped),
  ).finally(() => stalled.stop(true));
  expect(result.stored).toBe(1);
  expect(result.elapsed).toBeLessThan(Duration.toMillis(RUNNER_NOTIFY_TIMEOUT) + 1_500);
}, 60_000);
