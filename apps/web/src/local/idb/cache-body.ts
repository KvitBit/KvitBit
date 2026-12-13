/**
 * `commitCache` as one transaction body: read every row the plan touches, apply the ui-port
 * reference semantics (`CachePlanner.applyCachePlan`) to them, then write the difference, all
 * from request callbacks of the same transaction. The compare happens on the rows as stored at
 * that moment, so a put never lowers a cached revision even when another tab wrote in between.
 */

import {
  type CachedCollection,
  CachedList,
  CachedRecord,
  type CachePlan,
  CachePlanner,
  Checkpoint,
} from "@kvitbit/ui-port/local";
import * as Arr from "effect/Array";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import type { TxBody } from "./request";
import { CHECKPOINT_KEY, LISTS_BY_COLLECTION, STORES } from "./schema";

const decodeRecord = Schema.decodeUnknownOption(CachedRecord);
const decodeList = Schema.decodeUnknownOption(CachedList);
const decodeCheckpoint = Schema.decodeUnknownOption(Checkpoint);

interface Ref {
  readonly collection: CachedRecord["collection"];
  readonly id: string;
}

const touchedRecords = (plan: CachePlan): ReadonlyArray<Ref> =>
  Arr.map(
    Arr.dedupeWith(
      [...plan.putRecords, ...plan.staleRecords, ...plan.deleteRecords],
      (a, b) => a.collection === b.collection && a.id === b.id,
    ),
    (ref) => ({ collection: ref.collection, id: ref.id }),
  );

/** Rows read in the first phase; an undecodable cached row counts as absent (cache is rebuildable). */
interface Snapshot {
  readonly records: Map<string, CachedRecord>;
  readonly lists: Map<string, CachedList>;
  /** The stored checkpoint, which `guardPlan` compares with `readAtCursor` and `checkpointAfter`. */
  checkpoint: Option.Option<Checkpoint>;
}

const listKey = (list: CachedList): string => CachePlanner.recordKey(list.collection, list.key);

const writeRecords = (store: IDBObjectStore, refs: ReadonlyArray<Ref>, after: Snapshot) => {
  for (const ref of refs) {
    const row = after.records.get(CachePlanner.recordKey(ref.collection, ref.id));
    if (row === undefined) store.delete([ref.collection, ref.id]);
    else store.put(row);
  }
};

/**
 * Lists read in the first phase are kept or deleted as `after` says; a put list is written
 * only if it survived (a guarded plan or a tombstone may drop it), never deleted, because a
 * stored list of an unread collection must stay.
 */
const writeLists = (
  store: IDBObjectStore,
  read: Snapshot,
  puts: ReadonlyArray<CachedList>,
  after: Snapshot,
) => {
  for (const list of read.lists.values()) {
    const kept = after.lists.get(listKey(list));
    if (kept === undefined) store.delete([list.collection, list.key]);
    else store.put(kept);
  }
  for (const list of puts) {
    const key = listKey(list);
    const kept = after.lists.get(key);
    if (kept !== undefined && !read.lists.has(key)) store.put(kept);
  }
};

const finish = (tx: IDBTransaction, plan: CachePlan, refs: ReadonlyArray<Ref>, read: Snapshot) => {
  const next = CachePlanner.applyCachePlan(
    { records: read.records, lists: read.lists, checkpoint: read.checkpoint },
    plan,
  );
  const after: Snapshot = {
    records: new Map(next.records),
    lists: new Map(next.lists),
    checkpoint: next.checkpoint,
  };
  writeRecords(tx.objectStore(STORES.records), refs, after);
  writeLists(tx.objectStore(STORES.lists), read, plan.putLists, after);
  // the guarded checkpoint: a plan whose base cursor changed (checkpointAfter) stores none
  Option.map(CachePlanner.guardPlan(read.checkpoint, plan).checkpoint, (checkpoint) =>
    tx.objectStore(STORES.meta).put(checkpoint, CHECKPOINT_KEY),
  );
};

const readCheckpoint = (tx: IDBTransaction, into: Snapshot, step: () => void) => {
  const request = tx.objectStore(STORES.meta).get(CHECKPOINT_KEY);
  request.onsuccess = () => {
    into.checkpoint = decodeCheckpoint(request.result);
    step();
  };
};

const readRecords = (
  tx: IDBTransaction,
  refs: ReadonlyArray<Ref>,
  into: Snapshot,
  step: () => void,
) => {
  const store = tx.objectStore(STORES.records);
  for (const ref of refs) {
    const request = store.get([ref.collection, ref.id]);
    request.onsuccess = () => {
      Option.map(decodeRecord(request.result), (row) =>
        into.records.set(CachePlanner.recordKey(row.collection, row.id), row),
      );
      step();
    };
  }
};

const readLists = (
  tx: IDBTransaction,
  collections: ReadonlyArray<CachedCollection>,
  into: Snapshot,
  step: () => void,
) => {
  const index = tx.objectStore(STORES.lists).index(LISTS_BY_COLLECTION);
  for (const collection of collections) {
    const request = index.getAll(collection);
    request.onsuccess = () => {
      const rows: ReadonlyArray<unknown> = request.result;
      for (const row of rows)
        Option.map(decodeList(row), (list) => into.lists.set(listKey(list), list));
      step();
    };
  }
};

const readProgress = (
  tx: IDBTransaction,
  progress: NonNullable<CachePlan["progressAfter"]>,
  read: Snapshot,
  step: () => void,
) => {
  const request = tx.objectStore(STORES.lists).get([progress.collection, progress.key]);
  request.onsuccess = () => {
    Option.map(decodeList(request.result), (row) => read.lists.set(listKey(row), row));
    step();
  };
};

export const commitCacheBody =
  (plan: CachePlan): TxBody<void> =>
  (tx, settle) => {
    const refs = touchedRecords(plan);
    const collections = Arr.dedupe([
      ...Arr.map(plan.dropListsWith, (ref) => ref.collection),
      ...plan.staleLists,
    ]);
    const read: Snapshot = { records: new Map(), lists: new Map(), checkpoint: Option.none() };
    const progress = plan.progressAfter;
    let pending = refs.length + collections.length + (progress === undefined ? 1 : 2);
    const step = () => {
      pending -= 1;
      if (pending > 0) return;
      finish(tx, plan, refs, read);
      settle.ok(undefined);
    };
    if (progress !== undefined) readProgress(tx, progress, read, step);
    readCheckpoint(tx, read, step);
    readRecords(tx, refs, read, step);
    readLists(tx, collections, read, step);
  };
