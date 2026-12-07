import { expect, test } from "bun:test";
import * as Arr from "effect/Array";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Runner from "effect/cluster/Runner";
import * as RunnerAddress from "effect/cluster/RunnerAddress";
import * as RunnerStorage from "effect/cluster/RunnerStorage";
import * as ShardingConfig from "effect/cluster/ShardingConfig";
import * as SqlRunnerStorage from "effect/cluster/SqlRunnerStorage";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Order from "effect/Order";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import { PgliteTestDatabase } from "../../src/persistence";
import {
  clusterShardingOverridesForEnv,
  isSingleRunner,
  makeSendCounter,
  RunnerCountConfig,
  readOnlySqlRunnerStorageLayer,
} from "../../src/runtime/runner";

const toMillis = (input: Duration.Input | undefined) =>
  Duration.fromInputUnsafe(input ?? Duration.zero).pipe(Duration.toMillis);

const lowIdleWake = (overrides: ReturnType<typeof clusterShardingOverridesForEnv>) => ({
  shardLockDisableAdvisory: overrides.shardLockDisableAdvisory,
  shardLockRefreshInterval: toMillis(overrides.shardLockRefreshInterval),
  shardLockExpiration: toMillis(overrides.shardLockExpiration),
  refreshAssignmentsInterval: toMillis(overrides.refreshAssignmentsInterval),
  runnerHealthCheckInterval: toMillis(overrides.runnerHealthCheckInterval),
});

const LOW_IDLE_WAKE = {
  shardLockDisableAdvisory: true,
  shardLockRefreshInterval: 30 * 60_000,
  shardLockExpiration: 90 * 60_000,
  refreshAssignmentsInterval: 30 * 60_000,
  runnerHealthCheckInterval: 30 * 60_000,
};

test("clusterShardingOverridesForEnv polls every 24h with one worker and every 30m with several", () => {
  for (const env of ["production", "staging"] as const) {
    for (const runnerCount of [0, 1]) {
      const single = clusterShardingOverridesForEnv({ env, runnerCount });
      expect(lowIdleWake(single)).toEqual(LOW_IDLE_WAKE);
      expect(toMillis(single.entityMessagePollInterval)).toBe(24 * 60 * 60_000);
    }
    for (const runnerCount of [2, 10]) {
      const multi = clusterShardingOverridesForEnv({ env, runnerCount });
      expect(lowIdleWake(multi)).toEqual(LOW_IDLE_WAKE);
      expect(toMillis(multi.entityMessagePollInterval)).toBe(30 * 60_000);
    }
  }

  for (const env of ["preview", "development", "test"] as const) {
    for (const runnerCount of [1, 2]) {
      expect(clusterShardingOverridesForEnv({ env, runnerCount })).toEqual({});
    }
  }
});

test("RunnerCountConfig reads KVITBIT_RUNNER_COUNT and defaults to one worker", async () => {
  const read = (env: Record<string, string>) =>
    Effect.runPromise(RunnerCountConfig.parse(ConfigProvider.fromEnv({ env })));
  expect(await read({})).toBe(1);
  expect(await read({ KVITBIT_RUNNER_COUNT: "3" })).toBe(3);
  expect(isSingleRunner(1)).toBe(true);
  expect(isSingleRunner(2)).toBe(false);
});

const discover = async (runnerCount: number) => {
  const shardingConfig = ShardingConfig.layer({
    shardLockExpiration: Duration.minutes(90),
  });
  const dbWithClusterTables = SqlRunnerStorage.layerMigrations({}).pipe(
    Layer.provideMerge(PgliteTestDatabase),
  );
  const storageLayer = readOnlySqlRunnerStorageLayer({ runnerCount }).pipe(
    Layer.provideMerge(dbWithClusterTables),
    Layer.provide(shardingConfig),
  );

  const encodeRunner = Schema.encodeEffect(Schema.fromJsonString(Runner.Runner));
  const freshRunner = Runner.make({
    address: RunnerAddress.make("10.42.0.2", 34431),
    groups: ["default"],
    weight: 1,
  });
  const staleRunner = Runner.make({
    address: RunnerAddress.make("10.42.0.3", 34431),
    groups: ["default"],
    weight: 1,
  });

  const discovered = await Effect.runPromise(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const storage = yield* RunnerStorage.RunnerStorage;
      const freshJson = yield* encodeRunner(freshRunner);
      const staleJson = yield* encodeRunner(staleRunner);

      yield* sql`
        INSERT INTO cluster_runners (address, runner, healthy, last_heartbeat)
        VALUES
          ('10.42.0.2:34431', ${freshJson}, true, NOW() - interval '25 minutes'),
          ('10.42.0.3:34431', ${staleJson}, true, NOW() - interval '120 minutes')
      `;

      const runners = yield* storage.getRunners;
      return Arr.map(runners, ([runner, healthy]) => ({
        address: `${runner.address.host}:${runner.address.port}`,
        healthy,
      }));
    }).pipe(Effect.provide(storageLayer)),
  );

  return Arr.sort(
    discovered,
    Order.mapInput(Order.String, (runner: { readonly address: string }) => runner.address),
  );
};

test("readOnlySqlRunnerStorageLayer with several workers ignores runners past shardLockExpiration", async () => {
  expect(await discover(2)).toEqual([{ address: "10.42.0.2:34431", healthy: true }]);
}, 30_000);

test("readOnlySqlRunnerStorageLayer with one worker discovers it despite a stale heartbeat", async () => {
  expect(await discover(1)).toEqual([
    { address: "10.42.0.2:34431", healthy: true },
    { address: "10.42.0.3:34431", healthy: true },
  ]);
}, 30_000);

test("single-worker discovery reads cluster_runners only after a send, and never caches an empty read", async () => {
  const result = await Effect.runPromise(
    Effect.gen(function* () {
      const sends = yield* makeSendCounter;
      let discoveries = 0;
      const storageLayer = readOnlySqlRunnerStorageLayer({
        runnerCount: 1,
        sends,
        onDiscovered: Effect.sync(() => {
          discoveries += 1;
        }),
      }).pipe(
        Layer.provideMerge(
          SqlRunnerStorage.layerMigrations({}).pipe(Layer.provideMerge(PgliteTestDatabase)),
        ),
        Layer.provide(ShardingConfig.layer()),
      );
      return yield* Effect.gen(function* () {
        const sql = (yield* SqlClient.SqlClient).withoutTransforms();
        const storage = yield* RunnerStorage.RunnerStorage;
        const insert = (host: string) =>
          sql`
            INSERT INTO cluster_runners (address, runner, healthy, last_heartbeat)
            VALUES (${`${host}:34431`}, ${Runner.Runner.encodeSync(
              Runner.make({
                address: RunnerAddress.make(host, 34431),
                groups: ["default"],
                weight: 1,
              }),
            )}, true, NOW())
          `;
        const hosts = storage.getRunners.pipe(
          Effect.map(Arr.map(([runner]) => runner.address.host)),
        );
        const empty = yield* hosts;
        yield* insert("10.42.0.2");
        const first = yield* hosts;
        // The worker was replaced; an idle client keeps its cached address and runs no query.
        yield* sql`DELETE FROM cluster_runners`;
        yield* insert("10.42.0.7");
        const idle = yield* hosts;
        yield* sends.bump;
        const afterSend = yield* hosts;
        return { empty, first, idle, afterSend, discoveries };
      }).pipe(Effect.provide(storageLayer));
    }),
  );
  expect(result).toEqual({
    empty: [],
    first: ["10.42.0.2"],
    idle: ["10.42.0.2"],
    afterSend: ["10.42.0.7"],
    discoveries: 2,
  });
}, 30_000);
