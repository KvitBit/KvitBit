/**
 * `ScopeStorage` over one connection: every method is one transaction. Quota (invariant 4):
 * Backfill, saved views and lookup writes report quota to the engine. For other writes,
 * a cache commit that hits `QuotaExceededError` wipes the cache and retries once, because the
 * cache rehydrates; an outbox write fails with `StorageQuota`, because the outbox cannot. The
 * retry drops the plan's checkpoint: the wipe cleared the rows behind it, and a missing
 * checkpoint is what makes the engine rehydrate.
 */

import { type CachePlan, CachePlanner, type ScopeStorage } from "@kvitbit/ui-port/local";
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
} from "./bodies";
import type { Connection } from "./connection";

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
    wipeCache,
    readLostAt: connection.run(RETENTION_READ, Bodies.readLostAt),
    updateLostAt: (f) => connection.run(RETENTION_WRITE, Bodies.updateLostAt(f)),
  };
};
