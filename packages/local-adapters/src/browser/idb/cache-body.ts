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
  CollectionProgress,
  LookupSnapshot,
  SavedView,
} from "@kvitbit/ui-port/local";
import * as Arr from "effect/Array";
import * as Option from "effect/Option";
import * as Order from "effect/Order";
import * as Schema from "effect/Schema";

import type { TxBody } from "./request";
import { CHECKPOINT_KEY, LISTS_BY_COLLECTION, STORES } from "./schema";

const decodeRecord = Schema.decodeUnknownOption(CachedRecord);
const decodeList = Schema.decodeUnknownOption(CachedList);
const decodeLookup = Schema.decodeUnknownOption(LookupSnapshot);
const decodeProgress = Schema.decodeUnknownOption(CollectionProgress);
const decodeView = Schema.decodeUnknownOption(SavedView);
const decodeCheckpoint = Schema.decodeUnknownOption(Checkpoint);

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

const touchedLookups = (plan: CachePlan): ReadonlyArray<string> =>
  Arr.dedupe([
    ...(plan.putLookup === undefined ? [] : [plan.putLookup.id]),
    ...(plan.deleteLookup === undefined ? [] : [plan.deleteLookup]),
  ]);

const touchedProgress = (plan: CachePlan): ReadonlyArray<CachedCollection> =>
  Arr.dedupe([
    ...(plan.progressAfter === undefined ? [] : [plan.progressAfter.collection]),
    ...(plan.putProgress === undefined ? [] : [plan.putProgress.collection]),
    ...plan.staleLists,
  ]);

/** Rows read in the first phase; an undecodable cached row counts as absent (cache is rebuildable). */
interface Snapshot {
  readonly records: Map<string, CachedRecord>;
  readonly lists: Map<string, CachedList>;
  readonly lookups: Map<string, LookupSnapshot>;
  readonly progress: Map<CachedCollection, CollectionProgress>;
  readonly views: Map<string, SavedView>;
  /** The stored checkpoint, which `guardPlan` compares with `readAtCursor` and `checkpointAfter`. */
  checkpoint: Option.Option<Checkpoint>;
}

const listKey = (list: CachedList): string => CachePlanner.recordKey(list.collection, list.key);

const writeRecords = (
  store: IDBObjectStore,
  refs: ReadonlyArray<Ref>,
  after: ReadonlyMap<string, CachedRecord>,
) => {
  for (const ref of refs) {
    const row = after.get(CachePlanner.recordKey(ref.collection, ref.id));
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
  after: ReadonlyMap<string, CachedList>,
) => {
  for (const list of read.lists.values()) {
    const kept = after.get(listKey(list));
    if (kept === undefined) store.delete([list.collection, list.key]);
    else store.put(kept);
  }
  for (const list of puts) {
    const key = listKey(list);
    const kept = after.get(key);
    if (kept !== undefined && !read.lists.has(key)) store.put(kept);
  }
};

const writeLookups = (
  store: IDBObjectStore,
  ids: ReadonlyArray<string>,
  after: ReadonlyMap<string, LookupSnapshot>,
) => {
  for (const id of ids) {
    const row = after.get(id);
    if (row === undefined) store.delete(id);
    else store.put(row);
  }
};

const writeProgress = (
  store: IDBObjectStore,
  collections: ReadonlyArray<CachedCollection>,
  after: ReadonlyMap<CachedCollection, CollectionProgress>,
) => {
  for (const collection of collections) {
    const row = after.get(collection);
    if (row !== undefined) store.put(row);
  }
};

const writeViews = (
  store: IDBObjectStore,
  read: Snapshot,
  guarded: CachePlan,
  after: ReadonlyMap<string, SavedView>,
) => {
  if (guarded.view !== undefined) {
    if (guarded.view.value === null) {
      store.clear();
      return;
    }
    for (const key of read.views.keys()) if (!after.has(key)) store.delete(key);
    const saved = after.get(guarded.view.value.key);
    if (saved !== undefined) store.put(saved);
    return;
  }
  if (CachePlanner.viewsClearedByCheckpoint(read.checkpoint, guarded.checkpoint)) store.clear();
};

const finish = (
  tx: IDBTransaction,
  plan: CachePlan,
  refs: ReadonlyArray<Ref>,
  lookupIds: ReadonlyArray<string>,
  progressCollections: ReadonlyArray<CachedCollection>,
  read: Snapshot,
) => {
  const guarded = CachePlanner.guardPlan(read.checkpoint, plan);
  if (guarded.progressAfter !== undefined) {
    const saved = read.progress.get(guarded.progressAfter.collection) ?? null;
    if (!CachePlanner.sameProgress(saved, guarded.progressAfter.previous)) return;
  }
  const next = CachePlanner.applyCachePlan(
    {
      records: read.records,
      lists: read.lists,
      lookups: read.lookups,
      progress: read.progress,
      views: read.views,
      checkpoint: read.checkpoint,
    },
    plan,
  );
  writeRecords(tx.objectStore(STORES.records), refs, next.records);
  writeLists(tx.objectStore(STORES.lists), read, plan.putLists, next.lists);
  writeLookups(tx.objectStore(STORES.lookups), lookupIds, next.lookups);
  writeProgress(tx.objectStore(STORES.progress), progressCollections, next.progress);
  writeViews(tx.objectStore(STORES.views), read, guarded, next.views);
  // the guarded checkpoint: a plan whose base cursor changed (checkpointAfter) stores none
  Option.map(guarded.checkpoint, (checkpoint) =>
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

const readLookups = (
  tx: IDBTransaction,
  ids: ReadonlyArray<string>,
  into: Snapshot,
  step: () => void,
) => {
  const store = tx.objectStore(STORES.lookups);
  for (const id of ids) {
    const request = store.get(id);
    request.onsuccess = () => {
      Option.map(decodeLookup(request.result), (row) => into.lookups.set(row.id, row));
      step();
    };
  }
};

const readProgress = (
  tx: IDBTransaction,
  collections: ReadonlyArray<CachedCollection>,
  into: Snapshot,
  step: () => void,
) => {
  const store = tx.objectStore(STORES.progress);
  for (const collection of collections) {
    const request = store.get(collection);
    request.onsuccess = () => {
      Option.map(decodeProgress(request.result), (row) => into.progress.set(row.collection, row));
      step();
    };
  }
};

const newestFirst = Order.mapInput(Order.flip(Order.Number), (view: SavedView) => view.savedAt);

const readViews = (tx: IDBTransaction, into: Snapshot, step: () => void) => {
  const request = tx.objectStore(STORES.views).getAll();
  request.onsuccess = () => {
    const rows: ReadonlyArray<unknown> = request.result;
    const decoded = Arr.sort(Arr.getSomes(Arr.map(rows, (row) => decodeView(row))), newestFirst);
    for (const view of decoded) into.views.set(view.key, view);
    step();
  };
};

const emptySnapshot = (): Snapshot => ({
  records: new Map(),
  lists: new Map(),
  lookups: new Map(),
  progress: new Map(),
  views: new Map(),
  checkpoint: Option.none(),
});

const readCacheInputs = (
  tx: IDBTransaction,
  plan: CachePlan,
  read: Snapshot,
  onDone: (
    refs: ReadonlyArray<Ref>,
    lookupIds: ReadonlyArray<string>,
    progressCollections: ReadonlyArray<CachedCollection>,
  ) => void,
): void => {
  const refs = touchedRecords(plan);
  const collections = Arr.dedupe([
    ...Arr.map(plan.dropListsWith, (ref) => ref.collection),
    ...plan.staleLists,
  ]);
  const lookupIds = touchedLookups(plan);
  const progressCollections = touchedProgress(plan);
  const needsViews = plan.view !== undefined && plan.view.value !== null;
  let pending =
    1 +
    refs.length +
    collections.length +
    lookupIds.length +
    progressCollections.length +
    (needsViews ? 1 : 0);
  const step = () => {
    pending -= 1;
    if (pending === 0) onDone(refs, lookupIds, progressCollections);
  };
  readCheckpoint(tx, read, step);
  readRecords(tx, refs, read, step);
  readLists(tx, collections, read, step);
  readLookups(tx, lookupIds, read, step);
  readProgress(tx, progressCollections, read, step);
  if (needsViews) readViews(tx, read, step);
};

export const applyCommitCacheInTx = ({
  tx,
  plan,
  onDone,
}: {
  readonly tx: IDBTransaction;
  readonly plan: CachePlan;
  readonly onDone: () => void;
}): void => {
  const read = emptySnapshot();
  readCacheInputs(tx, plan, read, (refs, lookupIds, progressCollections) => {
    finish(tx, plan, refs, lookupIds, progressCollections, read);
    onDone();
  });
};

export const commitCacheBody =
  (plan: CachePlan): TxBody<void> =>
  (tx, settle) => {
    applyCommitCacheInTx({ tx, plan, onDone: () => settle.ok(undefined) });
  };
