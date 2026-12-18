/**
 * Isolated Neon scale-to-zero SQL boundary for Effect Cluster (`effect@4.2.1`).
 *
 * Effect Cluster's stock `SqlMessageStorage` and `SqlRunnerStorage` do not expose:
 *   1. Next due `deliver_at` / reclaimable-claim wakeup query (`cluster_messages`, `cluster_replies`)
 *      so an idle single worker can park without periodic SQL polling (`deliverAtWakeup.ts`).
 *   2. Settled-workflow retention pruning (`cluster_messages`, `cluster_replies`) excluding
 *      `Suspended` sleepers (`wakeRetention.ts`).
 *   3. Pooled-endpoint-safe `cluster_runners` discovery and single-worker boot/shutdown
 *      registration without advisory locks or periodic heartbeats (`runner.ts`).
 *
 * Version boundary (`EFFECT_CLUSTER_SCHEMA_BOUNDARY = "effect@4.2.1"`):
 *   - `cluster_messages(id, shard_id, entity_type, entity_id, tag, processed, deliver_at, last_read, request_id)`
 *   - `cluster_replies(id, request_id, kind, acked, payload)` where `kind = 0` is final reply
 *     and `payload::jsonb` encodes `Exit<Workflow.Result>` (`_tag: "Success"`, `value._tag: "Complete" | "Suspended"`)
 *   - `cluster_runners(machine_id, address, runner, last_heartbeat, healthy)`
 *
 * Re-audit this single file whenever upgrading `effect` past `4.2.1`.
 */

import * as Arr from "effect/Array";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as SqlClient from "effect/sql/SqlClient";
import type * as SqlError from "effect/sql/SqlError";

export const EFFECT_CLUSTER_SCHEMA_BOUNDARY = "effect@4.2.1" as const;

export interface WakeupDelayRow {
  readonly deliver_in_ms: number | string | null;
  readonly reclaim_in_ms: number | string | null;
}

export interface ClusterRunnerRow {
  readonly runner: string;
  readonly healthy: boolean;
}

export interface NeonClusterStorageService {
  /**
   * Finds the earliest unclaimed `deliver_at` or reclaimable `last_read + 10m` across `shards`
   * (mirroring `SqlMessageStorage.unprocessedMessages` in `effect@4.2.1`).
   */
  readonly nextWakeupRow: (
    shards: Arr.NonEmptyReadonlyArray<string>,
  ) => Effect.Effect<Option.Option<WakeupDelayRow>, SqlError.SqlError>;

  /**
   * Lists settled workflow `entity_id`s whose final reply (`kind = 0`) predates `boundSnowflake`
   * and is either failed or `Complete` (never `Suspended`).
   */
  readonly findSettledWorkflowExecutions: (params: {
    readonly entityType: string;
    readonly boundSnowflake: string;
    readonly limit: number;
  }) => Effect.Effect<ReadonlyArray<string>, SqlError.SqlError>;

  /** Deletes `cluster_replies` and `cluster_messages` for settled workflow + durable clock rows. */
  readonly deleteWorkflowExecutions: (params: {
    readonly entityType: string;
    readonly clockEntityType: string;
    readonly executionIds: Arr.NonEmptyReadonlyArray<string>;
  }) => Effect.Effect<void, SqlError.SqlError>;

  /**
   * Reads registered runners from `cluster_runners`. When `expirationSeconds` is omitted
   * (single-worker mode without heartbeats), returns all rows; otherwise filters by `last_heartbeat`.
   */
  readonly listRunners: (
    expirationSeconds?: number | undefined,
  ) => Effect.Effect<ReadonlyArray<ClusterRunnerRow>, SqlError.SqlError>;

  /** Atomically replaces `cluster_runners` with this single worker's row and returns its `machine_id`. */
  readonly upsertSingleRunner: (params: {
    readonly address: string;
    readonly runner: string;
    readonly healthy: boolean;
  }) => Effect.Effect<Option.Option<number>, SqlError.SqlError>;

  /** Deletes this single worker's row by `(address, machine_id)` on graceful shutdown. */
  readonly deleteSingleRunner: (params: {
    readonly address: string;
    readonly machineId: number;
  }) => Effect.Effect<void, SqlError.SqlError>;
}

export class NeonClusterStorage extends Context.Service<
  NeonClusterStorage,
  NeonClusterStorageService
>()("@kvitbit/server/runtime/neonClusterStorage") {}

export const makeNeonClusterStorage = (rawSql: SqlClient.SqlClient): NeonClusterStorageService => {
  const sql = rawSql.withoutTransforms();

  return NeonClusterStorage.of({
    nextWakeupRow: Effect.fn("NeonClusterStorage.nextWakeupRow")(function* (
      shards: Arr.NonEmptyReadonlyArray<string>,
    ) {
      const now = yield* Clock.currentTimeMillis;
      const rows = yield* sql<WakeupDelayRow>`
        WITH pending AS (
          SELECT m.deliver_at, m.last_read
          FROM cluster_messages m
          WHERE ${sql.in("m.shard_id", shards)}
          AND m.processed = FALSE
          AND NOT EXISTS (
            SELECT 1 FROM cluster_replies r
            WHERE r.request_id = m.request_id
            AND (r.kind = 0 OR r.acked = FALSE)
          )
        )
        SELECT
          (SELECT (MIN(deliver_at) - ${now})::float8 FROM pending
            WHERE deliver_at IS NOT NULL AND last_read IS NULL)
            AS deliver_in_ms,
          (SELECT (EXTRACT(EPOCH FROM (MIN(last_read) + INTERVAL '10 minutes' - LOCALTIMESTAMP)) * 1000)::float8
            FROM pending WHERE last_read IS NOT NULL)
            AS reclaim_in_ms
      `;
      return Arr.head(rows);
    }),

    findSettledWorkflowExecutions: Effect.fn("NeonClusterStorage.findSettledWorkflowExecutions")(
      function* ({ entityType, boundSnowflake, limit }) {
        const rows = yield* sql<{ readonly entity_id: string }>`
          SELECT DISTINCT m.entity_id
          FROM cluster_messages m
          JOIN cluster_replies r ON r.request_id = m.id AND r.kind = 0
          WHERE m.entity_type = ${entityType}
          AND m.tag = 'run'
          AND m.processed = TRUE
          AND r.id < ${boundSnowflake}::bigint
          AND (
            r.payload::jsonb ->> '_tag' <> 'Success'
            OR r.payload::jsonb #>> '{value,_tag}' = 'Complete'
          )
          LIMIT ${limit}
        `;
        return Arr.map(rows, (row) => row.entity_id);
      },
    ),

    deleteWorkflowExecutions: Effect.fn("NeonClusterStorage.deleteWorkflowExecutions")(function* ({
      entityType,
      clockEntityType,
      executionIds,
    }) {
      yield* sql.withTransaction(
        sql`
          DELETE FROM cluster_replies WHERE request_id IN (
            SELECT id FROM cluster_messages
            WHERE entity_type IN (${entityType}, ${clockEntityType})
            AND ${sql.in("entity_id", executionIds)}
          )
        `.pipe(
          Effect.andThen(sql`
            DELETE FROM cluster_messages
            WHERE entity_type IN (${entityType}, ${clockEntityType})
            AND ${sql.in("entity_id", executionIds)}
          `),
        ),
      );
    }),

    listRunners: Effect.fn("NeonClusterStorage.listRunners")(function* (
      expirationSeconds?: number | undefined,
    ) {
      if (expirationSeconds === undefined) {
        return yield* sql<ClusterRunnerRow>`SELECT runner, healthy FROM cluster_runners`;
      }
      return yield* sql<ClusterRunnerRow>`
        SELECT runner, healthy
        FROM cluster_runners
        WHERE last_heartbeat > NOW() - (${expirationSeconds} * interval '1 second')
      `;
    }),

    upsertSingleRunner: Effect.fn("NeonClusterStorage.upsertSingleRunner")(function* ({
      address,
      runner,
      healthy,
    }) {
      const rows = yield* sql.withTransaction(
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
      return Option.map(Arr.head(rows), (row) => Number(row.machine_id));
    }),

    deleteSingleRunner: Effect.fn("NeonClusterStorage.deleteSingleRunner")(function* ({
      address,
      machineId,
    }) {
      yield* sql`
        DELETE FROM cluster_runners
        WHERE address = ${address} AND machine_id = ${machineId}
      `;
    }),
  });
};

/** Resolves `NeonClusterStorage` from context or constructs it from the active `SqlClient`. */
export const resolveNeonClusterStorage: Effect.Effect<
  NeonClusterStorageService,
  never,
  SqlClient.SqlClient
> = Effect.serviceOption(NeonClusterStorage).pipe(
  Effect.flatMap((opt) =>
    Option.isSome(opt)
      ? Effect.succeed(opt.value)
      : Effect.map(SqlClient.SqlClient, makeNeonClusterStorage),
  ),
);

/** Live `NeonClusterStorage` layer backed by `SqlClient`. */
export const NeonClusterStorageLive: Layer.Layer<NeonClusterStorage, never, SqlClient.SqlClient> =
  SqlClient.SqlClient.pipe(Effect.map(makeNeonClusterStorage), Layer.effect(NeonClusterStorage));
