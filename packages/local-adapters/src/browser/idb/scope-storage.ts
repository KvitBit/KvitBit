/**
 * `ScopeStorage` over one connection: every method is one transaction. Quota (invariant 4):
 * Backfill, saved views and lookup writes report quota to the engine. For other writes,
 * a cache commit that hits `QuotaExceededError` wipes the cache and retries once, because the
 * cache rehydrates; an outbox write fails with `StorageQuota`, because the outbox cannot. The
 * retry drops the plan's checkpoint: the wipe cleared the rows behind it, and a missing
 * checkpoint is what makes the engine rehydrate.
 */

import {
  type CachePlan,
  CachePlanner,
  type OutboxUpdate,
  type ScopeStorage,
  type StorageError,
} from "@kvitbit/ui-port/local";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import {
  Bodies,
  CACHE_READ,
  CACHE_WRITE,
  OUTBOX_READ,
  OUTBOX_WRITE,
  RETENTION_READ,
  RETENTION_WRITE,
  SETTLE_WRITE,
} from "./bodies";
import type { Connection } from "./connection";

const settleWithQuotaFallback = <A>(
  connection: Connection,
  wipeCache: Effect.Effect<void, StorageError>,
  f: OutboxUpdate<A>,
  cachePlan?: (result: A) => CachePlan | null,
): Effect.Effect<A, StorageError> =>
  cachePlan === undefined
    ? connection.run(OUTBOX_WRITE, Bodies.updateOutbox(f))
    : connection.run(SETTLE_WRITE, Bodies.settle(f, cachePlan)).pipe(
        // Preserve outbox durability under quota without leaving pre-mutation cache visible:
        // wipe cache first, retry settle without checkpoint, then fall back to outbox-only.
        Effect.catchTag("StorageQuota", () =>
          wipeCache.pipe(
            Effect.andThen(
              connection.run(
                SETTLE_WRITE,
                Bodies.settle(f, (result) => {
                  const plan = cachePlan(result);
                  return plan === null ? null : { ...plan, checkpoint: Option.none() };
                }),
              ),
            ),
            Effect.catchTag("StorageQuota", () =>
              connection.run(OUTBOX_WRITE, Bodies.updateOutbox(f)),
            ),
          ),
        ),
      );

export const scopeStorage = (connection: Connection): ScopeStorage => {
  const wipeCache = connection.run(CACHE_WRITE, Bodies.wipeCache);
  const commit = (plan: CachePlan) => connection.run(CACHE_WRITE, Bodies.commitCache(plan));
  return {
    readRecord: (collection, id) => connection.run(CACHE_READ, Bodies.readRecord(collection, id)),
    readList: (collection, key) => connection.run(CACHE_READ, Bodies.readList(collection, key)),
    readLookup: (id) => connection.run(CACHE_READ, Bodies.readLookup(id)),
    readProgress: (collection) => connection.run(CACHE_READ, Bodies.readProgress(collection)),
    readView: (key) => connection.run(CACHE_READ, Bodies.readView(key)),
    readCoverage: connection.run(CACHE_READ, Bodies.readCoverage),
    readCheckpoint: connection.run(CACHE_READ, Bodies.readCheckpoint),
    commitCache: (plan) =>
      CachePlanner.preserveOnQuota(plan)
        ? commit(plan)
        : commit(plan).pipe(
            Effect.catchTag("StorageQuota", () =>
              Effect.andThen(wipeCache, commit({ ...plan, checkpoint: Option.none() })),
            ),
          ),
    readOutbox: connection.run(OUTBOX_READ, Bodies.readOutbox),
    updateOutbox: (f) => connection.run(OUTBOX_WRITE, Bodies.updateOutbox(f)),
    settle: (f, cachePlan) => settleWithQuotaFallback(connection, wipeCache, f, cachePlan),
    wipeCache,
    readLostAt: connection.run(RETENTION_READ, Bodies.readLostAt),
    updateLostAt: (f) => connection.run(RETENTION_WRITE, Bodies.updateLostAt(f)),
  };
};
