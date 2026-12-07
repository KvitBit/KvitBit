import { expect, test } from "bun:test";
import * as Arr from "effect/Array";
import * as Runner from "effect/cluster/Runner";
import * as RunnerAddress from "effect/cluster/RunnerAddress";
import * as RunnerStorage from "effect/cluster/RunnerStorage";
import * as ShardingConfig from "effect/cluster/ShardingConfig";
import * as SqlRunnerStorage from "effect/cluster/SqlRunnerStorage";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import { PgliteTestDatabase } from "../../src/persistence";
import {
  clusterShardingOverridesForEnv,
  readOnlySqlRunnerStorageLayer,
} from "../../src/runtime/runner";

const toMillis = (input: Duration.Input | undefined) =>
  Duration.fromInputUnsafe(input ?? Duration.zero).pipe(Duration.toMillis);

test("clusterShardingOverridesForEnv enables 30m low-idle-wake polling only in production/staging", () => {
  for (const env of ["production", "staging"] as const) {
    const overrides = clusterShardingOverridesForEnv(env);
    expect(overrides.shardLockDisableAdvisory).toBe(true);
    expect(toMillis(overrides.shardLockRefreshInterval)).toBe(30 * 60_000);
    expect(toMillis(overrides.shardLockExpiration)).toBe(90 * 60_000);
    expect(toMillis(overrides.refreshAssignmentsInterval)).toBe(30 * 60_000);
    expect(toMillis(overrides.entityMessagePollInterval)).toBe(30 * 60_000);
    expect(toMillis(overrides.runnerHealthCheckInterval)).toBe(30 * 60_000);
  }

  for (const env of ["preview", "development", "test"] as const) {
    expect(clusterShardingOverridesForEnv(env)).toEqual({});
  }
});

test("readOnlySqlRunnerStorageLayer discovers active runners within shardLockExpiration and ignores expired ones", async () => {
  const shardingConfig = ShardingConfig.layer({
    shardLockExpiration: Duration.minutes(90),
  });
  const dbWithClusterTables = SqlRunnerStorage.layerMigrations({}).pipe(
    Layer.provideMerge(PgliteTestDatabase),
  );
  const storageLayer = readOnlySqlRunnerStorageLayer.pipe(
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

  expect(discovered).toEqual([{ address: "10.42.0.2:34431", healthy: true }]);
}, 30_000);
