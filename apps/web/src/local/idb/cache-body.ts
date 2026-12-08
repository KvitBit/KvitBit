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
} from "@kvitbit/ui-port/local";
import * as Arr from "effect/Array";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import type { TxBody } from "./request";
import { CHECKPOINT_KEY, LISTS_BY_COLLECTION, STORES } from "./schema";

const decodeRecord = Schema.decodeUnknownOption(CachedRecord);
const decodeList = Schema.decodeUnknownOption(CachedList);

interface Ref {
  readonly collection: CachedCollection;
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
}

const listKey = (list: CachedList): string => CachePlanner.recordKey(list.collection, list.key);

const writeRecords = (store: IDBObjectStore, refs: ReadonlyArray<Ref>, after: Snapshot) => {
  for (const ref of refs) {
    const row = after.records.get(CachePlanner.recordKey(ref.collection, ref.id));
    if (row === undefined) store.delete([ref.collection, ref.id]);
    else store.put(row);
  }
};

const writeLists = (
  store: IDBObjectStore,
  candidates: ReadonlyArray<CachedList>,
  after: Snapshot,
) => {
  for (const list of candidates) {
    const kept = after.lists.get(listKey(list));
    if (kept === undefined) store.delete([list.collection, list.key]);
    else store.put(kept);
  }
};

const finish = (tx: IDBTransaction, plan: CachePlan, refs: ReadonlyArray<Ref>, read: Snapshot) => {
  const next = CachePlanner.applyCachePlan(
    { records: read.records, lists: read.lists, checkpoint: Option.none() },
    plan,
  );
  const after: Snapshot = { records: new Map(next.records), lists: new Map(next.lists) };
  writeRecords(tx.objectStore(STORES.records), refs, after);
  writeLists(tx.objectStore(STORES.lists), [...read.lists.values(), ...plan.putLists], after);
  Option.map(plan.checkpoint, (checkpoint) =>
    tx.objectStore(STORES.meta).put(checkpoint, CHECKPOINT_KEY),
  );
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

export const commitCacheBody =
  (plan: CachePlan): TxBody<void> =>
  (tx, settle) => {
    const refs = touchedRecords(plan);
    const collections = Arr.dedupe(Arr.map(plan.dropListsWith, (ref) => ref.collection));
    const read: Snapshot = { records: new Map(), lists: new Map() };
    let pending = refs.length + collections.length;
    const step = () => {
      pending -= 1;
      if (pending > 0) return;
      finish(tx, plan, refs, read);
      settle.ok(undefined);
    };
    readRecords(tx, refs, read, step);
    readLists(tx, collections, read, step);
    if (pending === 0) {
      pending = 1;
      step();
    }
  };
