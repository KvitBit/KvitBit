/**
 * Effect Cluster runner and client layers (core-ports S5/S6, board #871/#908/#913):
 * - `SingleRunnerRuntimeLive`: self-hosted single process (`KVITBIT_RUNNER_MODE=single`),
 *   DML-only SQL message + runner storage via `selfHostedRunnerLayer` from `@kvitbit/adapters/jobs`.
 * - `ClusterClientRuntimeLive`: API server in cluster mode (`KVITBIT_RUNNER_MODE=cluster`),
 *   HTTP client-only with DML-only `SqlMessageStorage` + read-only `cluster_runners` discovery.
 * - `ClusterWorkerRuntimeLive`: standalone worker (`worker.ts`) with HTTP transport, DML-only SQL
 *   message storage with exact-time wakeups, `RunnerAddress = HOST:PORT`, listen `0.0.0.0:PORT`.
 *   Runner storage depends on `KVITBIT_RUNNER_COUNT`: one worker keeps runners and shard locks in
 *   memory and only writes `cluster_runners` at boot and shutdown; several use `SqlRunnerStorage`.
 */
import { BunClusterHttp } from "@effect/platform-bun";
import * as NodeClusterHttp from "@effect/platform-node/NodeClusterHttp";
import * as NodeHttpClient from "@effect/platform-node/NodeHttpClient";
import { type RunnerServices, selfHostedRunnerLayer } from "@kvitbit/adapters/jobs";
import * as Arr from "effect/Array";
import * as Config from "effect/Config";
import * as ClusterError from "effect/cluster/ClusterError";
import * as ClusterWorkflowEngine from "effect/cluster/ClusterWorkflowEngine";
import * as HttpRunner from "effect/cluster/HttpRunner";
import * as MachineId from "effect/cluster/MachineId";
import type * as Message from "effect/cluster/Message";
import * as MessageStorage from "effect/cluster/MessageStorage";
import * as Runner from "effect/cluster/Runner";
import * as RunnerAddress from "effect/cluster/RunnerAddress";
import * as RunnerServer from "effect/cluster/RunnerServer";
import * as RunnerStorage from "effect/cluster/RunnerStorage";
import * as Runners from "effect/cluster/Runners";
import * as Sharding from "effect/cluster/Sharding";
import * as ShardingConfig from "effect/cluster/ShardingConfig";
import * as SqlMessageStorage from "effect/cluster/SqlMessageStorage";
import * as SqlRunnerStorage from "effect/cluster/SqlRunnerStorage";
import * as Digest from "effect/crypto/Digest";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import type * as HttpServerError from "effect/http/HttpServerError";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import type * as Rpc from "effect/rpc/Rpc";
import type * as RpcClient from "effect/rpc/RpcClient";
import * as RpcClientError from "effect/rpc/RpcClientError";
import * as RpcSerialization from "effect/rpc/RpcSerialization";
import * as SqlClient from "effect/sql/SqlClient";
import { type KvitbitEnv, loadKvitbitEnv } from "../config-contract";
import {
  StorageWakeupLive,
  StorageWakeupPollLive,
  WakeupSqlMessageStorageLive,
} from "./deliverAtWakeup";

// Effect's Node HTTP layer uses Undici's Agent dispatcher, which Bun does not implement.
const ClusterHttp = process.versions.bun === undefined ? NodeClusterHttp : BunClusterHttp;
const ClusterHttpClient =
  process.versions.bun === undefined ? NodeHttpClient.layerUndici : FetchHttpClient.layer;

/** Default cluster worker RPC port (board #899/#908). */
const DEFAULT_WORKER_PORT = 34431;

type ShardingOverrides = Partial<ShardingConfig.ShardingConfig["Service"]>;

/** Number of cluster workers in the stack (`KVITBIT_RUNNER_COUNT`, Alchemy `runnerCount`). */
export const RunnerCountConfig: Config.Config<number> = Config.Int("KVITBIT_RUNNER_COUNT").pipe(
  Config.withDefault(1),
);

/** One worker owns every shard, so it needs no shared lease locks or heartbeats. */
export const isSingleRunner = (runnerCount: number): boolean => runnerCount <= 1;

/**
 * Low-idle-wake overrides so Neon Postgres can reach its 5-minute scale-to-zero timeout.
 * Row-based lease locks (`shardLockDisableAdvisory: true`) survive Neon suspend cleanly;
 * live workflows still run immediately via HTTP push from `ClusterClientRuntimeLive`.
 */
const LOW_IDLE_WAKE_OVERRIDES: ShardingOverrides = {
  shardLockDisableAdvisory: true,
  shardLockRefreshInterval: Duration.minutes(30),
  shardLockExpiration: Duration.minutes(90),
  refreshAssignmentsInterval: Duration.minutes(30),
  entityMessagePollInterval: Duration.minutes(30),
  runnerHealthCheckInterval: Duration.minutes(30),
};

/**
 * Single-worker poll interval. Sharding also uses it as a retry spacing, so it must stay finite.
 * Due `deliver_at` rows are read at their time by the worker's storage wakeup instead.
 */
export const SINGLE_RUNNER_POLL_INTERVAL: Duration.Duration = Duration.hours(24);

/** Production/staging sharding overrides; other environments keep Effect's defaults. */
export const clusterShardingOverridesForEnv = ({
  env,
  runnerCount,
}: {
  readonly env: KvitbitEnv;
  readonly runnerCount: number;
}): ShardingOverrides => {
  if (env !== "production" && env !== "staging") return {};
  return isSingleRunner(runnerCount)
    ? { ...LOW_IDLE_WAKE_OVERRIDES, entityMessagePollInterval: SINGLE_RUNNER_POLL_INTERVAL }
    : LOW_IDLE_WAKE_OVERRIDES;
};

const encodeAddress = (address: RunnerAddress.RunnerAddress): string =>
  `${address.host}:${address.port}`;

interface RunnerRow {
  readonly runner: string;
  readonly healthy: boolean;
}

const discoveredRunners = (rows: ReadonlyArray<RunnerRow>) =>
  Arr.map(rows, (row) => [String(row.runner), Boolean(row.healthy)] as const);

const expirationSecondsOf = (config: ShardingConfig.ShardingConfig["Service"]): number =>
  Math.max(
    1,
    Math.ceil(Duration.fromInputUnsafe(config.shardLockExpiration).pipe(Duration.toMillis) / 1000),
  );

/**
 * Counts the client's persisted sends (each `saveRequest`/`saveEnvelope` on its message storage).
 * Single-worker discovery re-reads `cluster_runners` only after a send, so a warm but idle API
 * instance runs no SQL while a send to a stale address still heals at the next discovery tick.
 */
export interface SendCounter {
  readonly bump: Effect.Effect<void>;
  readonly current: Effect.Effect<number>;
}

export const makeSendCounter = Effect.map(
  Ref.make(0),
  (count): SendCounter => ({
    bump: Ref.update(count, (n) => n + 1),
    current: Ref.get(count),
  }),
);

/** `SqlMessageStorage` (DML only) that bumps `sends` after every persisted send. */
export const countingSqlMessageStorageLayer = (
  sends: SendCounter,
): Layer.Layer<
  MessageStorage.MessageStorage,
  never,
  SqlClient.SqlClient | ShardingConfig.ShardingConfig | Digest.Digest
> =>
  Layer.effect(
    MessageStorage.MessageStorage,
    Effect.map(MessageStorage.MessageStorage, (inner) =>
      MessageStorage.MessageStorage.of({
        ...inner,
        saveRequest: Effect.fn("CountingMessageStorage.saveRequest")(function* <R extends Rpc.Any>(
          message: Message.OutgoingRequest<R>,
        ) {
          const result = yield* inner.saveRequest(message);
          yield* sends.bump;
          return result;
        }),
        saveEnvelope: Effect.fn("CountingMessageStorage.saveEnvelope")(function* (
          message: Message.OutgoingEnvelope,
        ) {
          yield* inner.saveEnvelope(message);
          yield* sends.bump;
        }),
      }),
    ),
  ).pipe(Layer.provide(SqlMessageStorage.layerStorage({})));

type DiscoveredRunners = Array<readonly [runner: string, healthy: boolean]>;

/** Serves the last non-empty discovery until `sends` moves past the count it was read at. */
const cachedUntilNextSend = (
  read: Effect.Effect<DiscoveredRunners, ClusterError.PersistenceError>,
  sends: SendCounter,
) => {
  let cache: { readonly at: number; readonly runners: DiscoveredRunners } | undefined;
  const store = (at: number) => (runners: DiscoveredRunners) =>
    Effect.sync(() => {
      cache = Arr.isReadonlyArrayNonEmpty(runners) ? { at, runners } : undefined;
    });
  return Effect.flatMap(sends.current, (at) =>
    cache !== undefined && cache.at === at
      ? Effect.succeed(cache.runners)
      : Effect.tap(read, store(at)),
  );
};

/**
 * Pooled-endpoint-safe read-only `RunnerStorage` for `ClusterClientRuntimeLive` (`clientOnly: true`).
 * Discovers workers from `cluster_runners` without reserving a connection or taking session
 * advisory locks, so Cloud Run pushes workflows to `worker.ts` immediately over VPC HTTP.
 * A single worker never heartbeats, so its row is read regardless of `last_heartbeat`, and with
 * `sends` the read is skipped until the client has sent something since the last one.
 */
export const readOnlySqlRunnerStorageLayer = ({
  runnerCount,
  sends,
  onDiscovered = Effect.void,
}: {
  readonly runnerCount: number;
  readonly sends?: SendCounter | undefined;
  /** Runs after each read that found at least one runner. */
  readonly onDiscovered?: Effect.Effect<void> | undefined;
}): Layer.Layer<
  RunnerStorage.RunnerStorage,
  never,
  SqlClient.SqlClient | ShardingConfig.ShardingConfig
> =>
  Layer.effect(
    RunnerStorage.RunnerStorage,
    Effect.gen(function* () {
      const sql = (yield* SqlClient.SqlClient).withoutTransforms();
      const config = yield* ShardingConfig.ShardingConfig;
      const expirationSeconds = expirationSecondsOf(config);
      const single = isSingleRunner(runnerCount);
      const rows = single
        ? sql<RunnerRow>`SELECT runner, healthy FROM cluster_runners`
        : sql<RunnerRow>`
            SELECT runner, healthy
            FROM cluster_runners
            WHERE last_heartbeat > NOW() - (${expirationSeconds} * interval '1 second')
          `;
      const read = rows.pipe(
        ClusterError.PersistenceError.refail,
        Effect.map(discoveredRunners),
        Effect.tap((runners) =>
          Effect.when(
            onDiscovered,
            Effect.sync(() => Arr.isReadonlyArrayNonEmpty(runners)),
          ),
        ),
      );
      return RunnerStorage.makeEncoded({
        getRunners: single && sends !== undefined ? cachedUntilNextSend(read, sends) : read,
        register: () => Effect.succeed(0),
        unregister: () => Effect.void,
        setRunnerHealth: () => Effect.void,
        acquire: () => Effect.succeed([]),
        refresh: () => Effect.succeed([]),
        release: () => Effect.void,
        releaseAll: () => Effect.void,
      });
    }),
  );

const missingMachineId = () =>
  ClusterError.PersistenceError.make({ cause: "cluster_runners upsert returned no machine_id" });

/**
 * Single-worker `RunnerStorage`: in-memory runners and shard locks, plus one SQL write at
 * `register` (prune every other `cluster_runners` row, upsert self, take its `machine_id` for
 * Snowflake ids) and `unregister`. No heartbeats or lock queries, so an idle worker issues no SQL.
 */
export const singleRunnerStorageLayer: Layer.Layer<
  RunnerStorage.RunnerStorage,
  never,
  SqlClient.SqlClient
> = Layer.effect(
  RunnerStorage.RunnerStorage,
  Effect.gen(function* () {
    const memory = yield* RunnerStorage.makeMemory;
    const sql = (yield* SqlClient.SqlClient).withoutTransforms();
    const upsertSelf = (address: string, runner: string, healthy: boolean) =>
      sql.withTransaction(
        Effect.andThen(
          sql`DELETE FROM cluster_runners WHERE address <> ${address}`,
          sql<{ readonly machine_id: number }>`
            INSERT INTO cluster_runners (address, runner, last_heartbeat, healthy)
            VALUES (${address}, ${runner}, NOW(), ${healthy})
            ON CONFLICT (address) DO UPDATE
            SET runner = EXCLUDED.runner,
                last_heartbeat = EXCLUDED.last_heartbeat,
                healthy = EXCLUDED.healthy
            RETURNING machine_id
          `,
        ),
      );
    // Only this process's row: a restarted worker on the same address must keep its fresh row.
    let registeredMachineId: number | undefined;
    const register = Effect.fn("SingleRunnerStorage.register")(function* (
      runner: Runner.Runner,
      healthy: boolean,
    ) {
      const address = encodeAddress(runner.address);
      const rows = yield* ClusterError.PersistenceError.refail(
        upsertSelf(address, Runner.Runner.encodeSync(runner), healthy),
      );
      const row = yield* Effect.fromOption(Arr.head(rows)).pipe(Effect.mapError(missingMachineId));
      yield* memory.register(runner, healthy);
      registeredMachineId = Number(row.machine_id);
      return MachineId.make(registeredMachineId);
    });
    const unregister = Effect.fn("SingleRunnerStorage.unregister")(function* (
      address: RunnerAddress.RunnerAddress,
    ) {
      yield* ClusterError.PersistenceError.refail(
        sql`
          DELETE FROM cluster_runners
          WHERE address = ${encodeAddress(address)} AND machine_id = ${registeredMachineId ?? -1}
        `,
      );
      yield* memory.unregister(address);
    });
    return RunnerStorage.RunnerStorage.of({ ...memory, register, unregister });
  }),
);

/**
 * Self-hosted single-node runner (`KVITBIT_RUNNER_MODE=single`).
 * Uses DML-only SQL cluster storage (migrations run explicitly in `migrate.ts`, rule S5).
 */
export const SingleRunnerRuntimeLive: Layer.Layer<
  RunnerServices,
  Config.ConfigError,
  SqlClient.SqlClient
> = selfHostedRunnerLayer({ migrations: "deploy" });

export interface ClusterClientOptions {
  readonly env: KvitbitEnv;
  readonly runnerCount: number;
  /** Applied last, for tests. */
  readonly shardingOverrides?: ShardingOverrides | undefined;
}

const FIRST_DISCOVERY_TIMEOUT = Duration.seconds(10);
const ASSIGNMENT_SETTLE = Duration.millis(50);

/**
 * Holds the client build until its first runner discovery. A persisted send with no known shard
 * owner is only stored, and an idle single worker would not read it until its 24h poll.
 */
const awaitFirstDiscovery = (discovered: Deferred.Deferred<void>) =>
  Layer.effectDiscard(
    Effect.gen(function* () {
      yield* Sharding.Sharding;
      const found = yield* Deferred.await(discovered).pipe(
        Effect.timeoutOption(FIRST_DISCOVERY_TIMEOUT),
      );
      if (Option.isNone(found)) {
        return yield* Effect.logWarning("Cluster client started before discovering a worker");
      }
      // Sharding publishes shard assignments on its own fiber right after the read returns.
      yield* Effect.sleep(ASSIGNMENT_SETTLE);
    }),
  );

/**
 * Bound on the client's `Notify` push to a runner. Effect sends it with no timeout, and a
 * persisted send stores its row before the push, so the push only wakes the runner. A runner
 * address that drops packets would otherwise hold the API request for the TCP connect timeout.
 */
export const RUNNER_NOTIFY_TIMEOUT: Duration.Duration = Duration.seconds(2);

const boundNotify = (
  address: RunnerAddress.RunnerAddress,
  protocol: RpcClient.Protocol["Service"],
): RpcClient.Protocol["Service"] => ({
  ...protocol,
  send: (clientId, request, transferables) => {
    const sent = protocol.send(clientId, request, transferables);
    if (request._tag !== "Request" || request.tag !== "Notify") return sent;
    return Effect.timeoutOrElse(sent, {
      duration: RUNNER_NOTIFY_TIMEOUT,
      orElse: () =>
        Effect.logWarning("Runner notify timed out; the message stays stored", {
          runner: encodeAddress(address),
        }).pipe(
          Effect.andThen(
            Effect.fail(
              RpcClientError.RpcClientError.make({
                reason: RpcClientError.RpcClientDefect.make({
                  message: "Runner notify timed out",
                  cause: undefined,
                }),
              }),
            ),
          ),
        ),
    });
  },
});

const BoundedNotifyProtocol = Layer.effect(
  Runners.RpcClientProtocol,
  Effect.gen(function* () {
    const inner = yield* Runners.RpcClientProtocol;
    return Runners.RpcClientProtocol.of({
      codecFor: inner.codecFor,
      make: Effect.fn("BoundedNotifyProtocol.make")(function* (address) {
        const protocol = yield* inner.make(address);
        return boundNotify(address, protocol);
      }),
    });
  }),
);

/**
 * `ClusterHttp.layer({ transport: "http", clientOnly: true, storage: "byo" })` with
 * `BoundedNotifyProtocol` in front of its HTTP runner protocol.
 */
const clusterClientHttpLayer = (shardingOverrides: ShardingOverrides) =>
  RunnerServer.layerClientOnly.pipe(
    Layer.provide(
      BoundedNotifyProtocol.pipe(
        Layer.provide(HttpRunner.layerClientProtocolHttpDefault),
        Layer.provide(ClusterHttpClient),
      ),
    ),
    Layer.provide(ShardingConfig.layerFromEnv(shardingOverrides)),
    Layer.provide(RpcSerialization.layerSchemaBinary()),
  );

/** Client-only cluster runtime for the API server; `ClusterClientRuntimeLive` reads its options. */
export const makeClusterClientRuntimeLayer = (
  options: ClusterClientOptions,
): Layer.Layer<RunnerServices, Config.ConfigError, SqlClient.SqlClient> => {
  const shardingOverrides: ShardingOverrides = {
    ...clusterShardingOverridesForEnv(options),
    // Discovery ticks every minute; with one worker it reads SQL only after a send (SendCounter).
    refreshAssignmentsInterval: Duration.minutes(1),
    ...options.shardingOverrides,
  };
  const shardingConfig = ShardingConfig.layerFromEnv(shardingOverrides);
  return Layer.unwrap(
    Effect.map(
      Effect.all([Deferred.make<void>(), makeSendCounter], { concurrency: 1 }),
      ([discovered, sends]) =>
        Layer.merge(ClusterWorkflowEngine.layer, awaitFirstDiscovery(discovered)).pipe(
          Layer.provideMerge(clusterClientHttpLayer(shardingOverrides)),
          Layer.provideMerge(countingSqlMessageStorageLayer(sends)),
          Layer.provide([
            readOnlySqlRunnerStorageLayer({
              runnerCount: options.runnerCount,
              sends,
              onDiscovered: Effect.asVoid(Deferred.succeed(discovered, undefined)),
            }).pipe(Layer.provide(shardingConfig)),
            shardingConfig,
            Digest.layerWebCrypto,
          ]),
        ),
    ),
  );
};

const loadEnvOrDevelopment = loadKvitbitEnv.pipe(
  Effect.orElseSucceed(() => "development" as const),
);

/**
 * API server cluster client (`KVITBIT_RUNNER_MODE=cluster`, core-ports S6).
 * Dispatches workflows to remote runners via `SqlMessageStorage` + read-only `cluster_runners`
 * discovery (pooled endpoint safe: no reserved connection or session advisory locks).
 */
export const ClusterClientRuntimeLive: Layer.Layer<
  RunnerServices,
  Config.ConfigError,
  SqlClient.SqlClient
> = Layer.unwrap(
  Effect.gen(function* () {
    const runnerCount = yield* RunnerCountConfig;
    const env = yield* loadEnvOrDevelopment;
    return makeClusterClientRuntimeLayer({ env, runnerCount });
  }),
);

export interface ClusterWorkerOptions {
  /** Advertised runner host (internal IP on GCE, e.g. `HOST`). */
  readonly host: string;
  /** Advertised and listen port (default 34431, e.g. `PORT`). */
  readonly port: number;
  /** Bind interface (default `0.0.0.0`). */
  readonly listenHost?: string | undefined;
  /** Runtime environment for sharding poll-interval tuning. */
  readonly env: KvitbitEnv;
  /** Workers in the stack; one selects in-memory runner storage. */
  readonly runnerCount: number;
  /** Applied last, for tests. */
  readonly shardingOverrides?: ShardingOverrides | undefined;
}

/**
 * Standalone cluster worker (`worker.ts`, board #908/#913): plain Effect Cluster runner over HTTP
 * with DML-only SQL message storage plus storage wakeups, advertising `HOST:PORT`.
 */
export const makeClusterWorkerRuntimeLayer = (
  options: ClusterWorkerOptions,
): Layer.Layer<
  RunnerServices,
  HttpServerError.ServeError | Config.ConfigError,
  SqlClient.SqlClient
> => {
  const listenHost = options.listenHost ?? "0.0.0.0";
  const shardingOverrides: ShardingOverrides = {
    ...clusterShardingOverridesForEnv(options),
    runnerAddress: Option.some(RunnerAddress.make(options.host, options.port)),
    runnerListenAddress: Option.some(RunnerAddress.make(listenHost, options.port)),
    ...options.shardingOverrides,
  };
  const runnerStorage = isSingleRunner(options.runnerCount)
    ? singleRunnerStorageLayer
    : SqlRunnerStorage.layerStorage({});

  // StorageWakeupLive is provided once, so the storage wrapper and the poll binding share it.
  return Layer.merge(ClusterWorkflowEngine.layer, StorageWakeupPollLive).pipe(
    Layer.provideMerge(
      ClusterHttp.layer({
        transport: "http",
        storage: "byo",
        shardingConfig: shardingOverrides,
      }),
    ),
    Layer.provideMerge(Layer.merge(WakeupSqlMessageStorageLive, runnerStorage)),
    Layer.provide([
      ShardingConfig.layerFromEnv(shardingOverrides),
      Digest.layerWebCrypto,
      StorageWakeupLive,
    ]),
  );
};

const WorkerAddressConfig = Config.all({
  host: Config.String("HOST").pipe(Config.withDefault("127.0.0.1")),
  port: Config.Int("PORT").pipe(Config.withDefault(DEFAULT_WORKER_PORT)),
  listenHost: Config.String("LISTEN_HOST").pipe(Config.withDefault("0.0.0.0")),
  runnerCount: RunnerCountConfig,
});

/**
 * Live cluster worker runtime reading `HOST`, `PORT` (default 34431), `LISTEN_HOST` (`0.0.0.0`),
 * and `KVITBIT_RUNNER_COUNT` (default 1).
 */
export const ClusterWorkerRuntimeLive: Layer.Layer<
  RunnerServices,
  HttpServerError.ServeError | Config.ConfigError,
  SqlClient.SqlClient
> = Layer.unwrap(
  Effect.gen(function* () {
    const options = yield* WorkerAddressConfig;
    const env = yield* loadEnvOrDevelopment;
    return makeClusterWorkerRuntimeLayer({ ...options, env });
  }),
);
