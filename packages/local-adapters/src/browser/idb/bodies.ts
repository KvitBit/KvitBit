/**
 * Transaction bodies of the scope database besides `commitCache` (see `cache-body.ts`). Outbox
 * rows decode synchronously inside the transaction; a row that does not decode aborts the
 * transaction instead of being dropped, because the outbox holds user input that exists
 * nowhere else.
 */

import {
  type CacheCoverage,
  CachedList,
  CachedRecord,
  type CachePlan,
  Checkpoint,
  CollectionProgress,
  Intent,
  LookupSnapshot,
  type OutboxUpdate,
  SavedView,
} from "@kvitbit/ui-port/local";
import * as Arr from "effect/Array";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";
import * as Order from "effect/Order";
import * as Schema from "effect/Schema";

import { applyCommitCacheInTx, commitCacheBody } from "./cache-body";
import type { TxBody } from "./request";
import { CACHE_STORES, CHECKPOINT_KEY, LOST_AT_KEY, STORES, type StoreName } from "./schema";

const decodeIntents = Schema.decodeUnknownExit(Schema.Array(Intent));
const decodeProgress = Schema.decodeUnknownOption(CollectionProgress);
const LostAt = Schema.Finite;
const bySeq = Order.mapInput(Order.Number, (intent: Intent) => intent.seq);

/** Undecodable cache rows read as absent: the cache rehydrates from the server. */
const readOne =
  <A>(store: StoreName, key: IDBValidKey, schema: Schema.Decoder<A>): TxBody<Option.Option<A>> =>
  (tx, settle) => {
    const decode = Schema.decodeUnknownOption(schema);
    const request = tx.objectStore(store).get(key);
    request.onsuccess = () => settle.ok(decode(request.result));
  };

const readRecord = (collection: string, id: string) =>
  readOne(STORES.records, [collection, id], CachedRecord);

const readList = (collection: string, key: string) =>
  readOne(STORES.lists, [collection, key], CachedList);

const readLookup = (id: string) => readOne(STORES.lookups, id, LookupSnapshot);

const readProgress = (collection: string) =>
  readOne(STORES.progress, collection, CollectionProgress);

const readView = (key: string) => readOne(STORES.views, key, SavedView);

const readCheckpoint = readOne(STORES.meta, CHECKPOINT_KEY, Checkpoint);

// IndexedDB delivers results in request order. Read the checkpoint last so
// the progress rows and feed head all belong to the same readonly transaction.
const readCoverage: TxBody<CacheCoverage> = (tx, settle) => {
  const progress: CollectionProgress[] = [];
  const request = tx.objectStore(STORES.progress).getAll();
  request.onsuccess = () => {
    const rows: ReadonlyArray<unknown> = request.result;
    for (const row of rows) Option.map(decodeProgress(row), (item) => progress.push(item));
  };
  readCheckpoint(tx, {
    abort: settle.abort,
    ok: (checkpoint) => settle.ok({ checkpoint, progress }),
  });
};

/** Reads and decodes every intent, in creation order; `onIntents` runs inside the transaction. */
const withIntents =
  <A>(onIntents: (store: IDBObjectStore, intents: ReadonlyArray<Intent>) => A): TxBody<A> =>
  (tx, settle) => {
    const store = tx.objectStore(STORES.outbox);
    const request = store.getAll();
    request.onsuccess = () =>
      Exit.match(decodeIntents(request.result), {
        onFailure: () => settle.abort("an outbox row does not decode"),
        onSuccess: (intents) => settle.ok(onIntents(store, Arr.sort(intents, bySeq))),
      });
  };

const readOutbox: TxBody<ReadonlyArray<Intent>> = withIntents((_, intents) => intents);

const writeOutboxDiff = (
  store: IDBObjectStore,
  current: ReadonlyArray<Intent>,
  next: ReadonlyArray<Intent>,
): void => {
  const kept = new Set(Arr.map(next, (intent) => intent.id));
  for (const intent of current) if (!kept.has(intent.id)) store.delete(intent.id);
  for (const intent of next) store.put(intent);
};

const updateOutbox = <A>(f: OutboxUpdate<A>): TxBody<A> =>
  withIntents((store, current) => {
    const [next, result] = f(current);
    writeOutboxDiff(store, current, next);
    return result;
  });

const settleTx =
  <A>(f: OutboxUpdate<A>, cachePlan?: (result: A) => CachePlan | null): TxBody<A> =>
  (tx, done) => {
    const store = tx.objectStore(STORES.outbox);
    const request = store.getAll();
    request.onsuccess = () =>
      Exit.match(decodeIntents(request.result), {
        onFailure: () => done.abort("an outbox row does not decode"),
        onSuccess: (intents) => {
          const current = Arr.sort(intents, bySeq);
          const [next, result] = f(current);
          const plan = cachePlan?.(result) ?? null;
          writeOutboxDiff(store, current, next);
          if (plan === null) return done.ok(result);
          applyCommitCacheInTx({ tx, plan, onDone: () => done.ok(result) });
        },
      });
  };

/** An undecodable stamp reads as absent: the next lost-session boot stamps it again. */
const readLostAt = readOne(STORES.retention, LOST_AT_KEY, LostAt);

/** Runs `f` on the stored stamp and writes its result, in the same transaction. */
const updateLostAt =
  (f: (current: Option.Option<number>) => Option.Option<number>): TxBody<Option.Option<number>> =>
  (tx, settle) => {
    const store = tx.objectStore(STORES.retention);
    const request = store.get(LOST_AT_KEY);
    request.onsuccess = () => {
      const next = f(Schema.decodeUnknownOption(LostAt)(request.result));
      Option.match(next, {
        onNone: () => store.delete(LOST_AT_KEY),
        onSome: (lostAt) => store.put(lostAt, LOST_AT_KEY),
      });
      settle.ok(next);
    };
  };

const wipeCache: TxBody<void> = (tx, settle) => {
  for (const store of CACHE_STORES) tx.objectStore(store).clear();
  settle.ok(undefined);
};

export const CACHE_READ = {
  stores: CACHE_STORES,
  mode: "readonly",
  durability: "default",
} as const;
export const CACHE_WRITE = {
  stores: CACHE_STORES,
  mode: "readwrite",
  durability: "default",
} as const;
export const OUTBOX_READ = {
  stores: [STORES.outbox],
  mode: "readonly",
  durability: "default",
} as const;
export const OUTBOX_WRITE = {
  stores: [STORES.outbox],
  mode: "readwrite",
  durability: "strict",
} as const;
export const SETTLE_WRITE = {
  stores: [STORES.outbox, ...CACHE_STORES],
  mode: "readwrite",
  durability: "strict",
} as const;

export const RETENTION_READ = {
  stores: [STORES.retention],
  mode: "readonly",
  durability: "default",
} as const;
export const RETENTION_WRITE = {
  stores: [STORES.retention],
  mode: "readwrite",
  durability: "strict",
} as const;

/** Every transaction body of a scope database, by `ScopeStorage` method. */
export const Bodies = {
  readRecord,
  readList,
  readLookup,
  readProgress,
  readView,
  readCheckpoint,
  readCoverage,
  readOutbox,
  updateOutbox,
  settle: settleTx,
  wipeCache,
  readLostAt,
  updateLostAt,
  commitCache: commitCacheBody,
} as const;
