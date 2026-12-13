/**
 * Exact-time storage wakeups for the Cluster worker (core-ports S6).
 *
 * With a long `entityMessagePollInterval`, nothing re-reads `cluster_messages` when a delayed
 * message (`deliver_at`: `DurableClock.sleep`, `ClusterCron` next runs) falls due, or when a
 * claimed but unanswered message becomes reclaimable. After every storage read this module finds
 * the earliest such instant for the read's shards and arms one in-process timer that calls
 * `Sharding.pollStorage` then. An idle worker with no future rows runs no periodic SQL.
 */
import * as Arr from "effect/Array";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as MessageStorage from "effect/cluster/MessageStorage";
import type * as ShardId from "effect/cluster/ShardId";
import * as Sharding from "effect/cluster/Sharding";
import type * as ShardingConfig from "effect/cluster/ShardingConfig";
import * as SqlMessageStorage from "effect/cluster/SqlMessageStorage";
import type * as Digest from "effect/crypto/Digest";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FiberHandle from "effect/FiberHandle";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as SqlClient from "effect/sql/SqlClient";

/** Floor for a timer, so a due row that cannot be delivered never hot-loops the read. */
export const MIN_WAKEUP_DELAY_MS = 5_000;
/** When the next-wakeup query fails, read again after this delay instead of parking. */
export const WAKEUP_RETRY_DELAY_MS = 60_000;

/**
 * One replaceable in-process timer that calls `Sharding.pollStorage` when it fires. The poll
 * effect is bound after `Sharding` is built, because `Sharding` depends on `MessageStorage`.
 */
export class StorageWakeup extends Context.Service<
  StorageWakeup,
  {
    /** Replaces the armed timer; `Option.none()` cancels it. */
    readonly arm: (delayMs: Option.Option<number>) => Effect.Effect<void>;
    readonly bindPoll: (poll: Effect.Effect<void>) => Effect.Effect<void>;
  }
>()("@kvitbit/server/runtime/deliverAtWakeup/StorageWakeup") {}

const makeStorageWakeup = Effect.gen(function* () {
  const timer = yield* FiberHandle.make<void>();
  const poll = yield* Deferred.make<Effect.Effect<void>>();
  const fire = Deferred.await(poll).pipe(Effect.flatten);
  const arm = Effect.fn("StorageWakeup.arm")(function* (delayMs: Option.Option<number>) {
    if (Option.isNone(delayMs)) return yield* FiberHandle.clear(timer);
    const delay = Duration.millis(Math.max(MIN_WAKEUP_DELAY_MS, delayMs.value));
    yield* fire.pipe(Effect.delay(delay), FiberHandle.run(timer));
  });
  const bindPoll = Effect.fn("StorageWakeup.bindPoll")(function* (effect: Effect.Effect<void>) {
    yield* Deferred.succeed(poll, effect);
  });
  return StorageWakeup.of({ arm, bindPoll });
});

/** Timer state, shared by the storage wrapper and the poll binding (provide it once). */
export const StorageWakeupLive: Layer.Layer<StorageWakeup> = Layer.effect(
  StorageWakeup,
  makeStorageWakeup,
);

/**
 * After a worker replacement, API servers keep the old address until their next runner discovery
 * (1 minute), and a push to it is dropped. One read after that window delivers what they stored.
 */
export const CATCH_UP_POLL_DELAY: Duration.Duration = Duration.minutes(2);

/** Binds the timer to `Sharding.pollStorage` and schedules the catch-up read; build after `Sharding`. */
export const StorageWakeupPollLive: Layer.Layer<never, never, StorageWakeup | Sharding.Sharding> =
  Layer.effectDiscard(
    Effect.gen(function* () {
      const sharding = yield* Sharding.Sharding;
      const wakeup = yield* StorageWakeup;
      yield* wakeup.bindPoll(sharding.pollStorage);
      yield* sharding.pollStorage.pipe(Effect.delay(CATCH_UP_POLL_DELAY), Effect.forkScoped);
    }),
  );

interface WakeupRow {
  readonly deliver_in_ms: number | string | null;
  readonly reclaim_in_ms: number | string | null;
}

const toDelay = (value: number | string | null): Option.Option<number> =>
  value === null ? Option.none() : Option.some(Number(value));

/**
 * Claims are usually still open right after a read because the entity is processing them. Rechecking
 * soon (while Postgres is awake anyway) lets a finished burst park the timer instead of waking the
 * database 10 minutes later; a claim still open is rechecked until it is reclaimable.
 */
export const CLAIM_RECHECK_DELAY_MS = 30_000;

/** Earliest delay of either candidate; `none` when neither exists. */
export const earliestDelay = (row: WakeupRow): Option.Option<number> => {
  const recheck = Option.map(toDelay(row.reclaim_in_ms), (ms) =>
    Math.min(ms, CLAIM_RECHECK_DELAY_MS),
  );
  const delays = Arr.getSomes([toDelay(row.deliver_in_ms), recheck]);
  return Arr.isArrayNonEmpty(delays) ? Option.some(Math.min(...delays)) : Option.none();
};

/**
 * Mirrors the claim filter of `SqlMessageStorage.unprocessedMessages` (pg dialect, default
 * `cluster_` tables): the earliest `deliver_at` of an unclaimed row (one that fell due between the
 * read and this query is already due, so the 5s floor applies), or a claim that turns reclaimable
 * 10 minutes after `last_read`. Both delays are milliseconds from now.
 */
const makeNextWakeupQuery = (sql: SqlClient.SqlClient) =>
  Effect.fn("StorageWakeup.nextDelay")(function* (shards: Arr.NonEmptyReadonlyArray<string>) {
    const now = yield* Clock.currentTimeMillis;
    const rows = yield* sql<WakeupRow>`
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
    return Option.flatMap(Arr.head(rows), earliestDelay);
  });

type UnprocessedOptions = Parameters<
  MessageStorage.MessageStorage["Service"]["unprocessedMessages"]
>[1];

const makeWakeupMessageStorage = Effect.gen(function* () {
  const inner = yield* MessageStorage.MessageStorage;
  const sql = (yield* SqlClient.SqlClient).withoutTransforms();
  const wakeup = yield* StorageWakeup;
  const nextDelay = makeNextWakeupQuery(sql);
  const rearm = (shards: ReadonlyArray<string>) =>
    Arr.isReadonlyArrayNonEmpty(shards)
      ? nextDelay(shards).pipe(
          Effect.flatMap(wakeup.arm),
          Effect.catchCause((cause) =>
            Effect.logWarning("Could not schedule the next cluster storage wakeup", cause).pipe(
              Effect.andThen(wakeup.arm(Option.some(WAKEUP_RETRY_DELAY_MS))),
            ),
          ),
        )
      : wakeup.arm(Option.none());
  const unprocessedMessages = Effect.fn("WakeupMessageStorage.unprocessedMessages")(function* (
    shardIds: Iterable<ShardId.ShardId>,
    options?: UnprocessedOptions,
  ) {
    const ids = Array.from(shardIds);
    const messages = yield* inner.unprocessedMessages(ids, options);
    yield* rearm(Arr.map(ids, String));
    return messages;
  });
  return MessageStorage.MessageStorage.of({ ...inner, unprocessedMessages });
});

/**
 * DML-only `SqlMessageStorage` that re-arms the wakeup timer after every unprocessed-message read.
 * Wakeup failures log a warning and never fail the read.
 */
export const WakeupSqlMessageStorageLive: Layer.Layer<
  MessageStorage.MessageStorage,
  never,
  SqlClient.SqlClient | StorageWakeup | ShardingConfig.ShardingConfig | Digest.Digest
> = Layer.effect(MessageStorage.MessageStorage, makeWakeupMessageStorage).pipe(
  Layer.provide(SqlMessageStorage.layerStorage({})),
);
