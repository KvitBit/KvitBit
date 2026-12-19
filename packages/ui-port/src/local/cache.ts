/**
 * Pure cache planning (ADR-0014 "Confirmed state" and "Server read-sync contract"): which rows a
 * server reply or a change-feed page writes, and the compare-before-write rule every adapter
 * applies inside its transaction. A cached record is never replaced by a lower revision.
 */

import { PAGE_LIMIT_MAX } from "@kvitbit/api-contract";
import type { IsoDate } from "@kvitbit/domain/contract";
import { pragueDate } from "@kvitbit/domain/engines";
import * as Arr from "effect/Array";
import * as Option from "effect/Option";
import * as Order from "effect/Order";
import * as Rec from "effect/Record";
import * as Schema from "effect/Schema";

import { stringifyJson } from "../json";
import type { CacheCoverage, CachePlan, ChangesReply, ListReply } from "./ports";
import { Progress } from "./progress";
import {
  CachedCollection,
  type CachedList,
  type CachedRecord,
  type Checkpoint,
  type CollectionProgress,
  type LookupSnapshot,
  type SavedView,
} from "./schema";
import type { ListQuery } from "./specs";

export const SAVED_VIEW_MAX_COUNT = 32;
export const SAVED_VIEW_MAX_BYTES = 512 * 1024;

export const emptyPlan: CachePlan = {
  putRecords: [],
  deleteRecords: [],
  staleRecords: [],
  putLists: [],
  staleLists: [],
  dropListsWith: [],
  checkpoint: Option.none(),
  readAtCursor: Option.none(),
  checkpointAfter: Option.none(),
};

/**
 * The row to store for an incoming server record, or none to keep the cached one. Equal
 * revisions replace (bookkeeping writes change an entity without a bump, core-ports S8).
 */
const mergeRecord = (
  existing: Option.Option<CachedRecord>,
  incoming: CachedRecord,
): Option.Option<CachedRecord> =>
  Option.match(existing, {
    onNone: () => Option.some(incoming),
    onSome: (cached) =>
      incoming.revision >= cached.revision ? Option.some(incoming) : Option.none(),
  });

/** A cached record the feed reported newer: served offline, refetched online. */
const markStale = (record: CachedRecord): CachedRecord => ({ ...record, stale: true });

/** Whether a cached list is fresh: not marked stale, and still on its Prague date for documents. */
const isListFresh = (list: CachedList, now: number): boolean => {
  if (list.stale !== false) return false;
  if (list.collection === "documents") return list.validForDate === pragueDate(now);
  return true;
};

/** Whether a collection progress marker is fresh (not stale and still valid for today's Prague date). */
const isProgressFresh = (progress: CollectionProgress, now: number): boolean => {
  if (progress.stale) return false;
  if (progress.collection === "documents") return progress.validForDate === pragueDate(now);
  return true;
};

/** Whether a cached list still matches after a tombstone of `id`. */
const listHolds = (list: CachedList, id: string): boolean => list.ids.includes(id);

/** Bootstrap, projections and snapshots must agree on the same sequence of pages. */
const defaultQuery = (
  collection: CachedCollection,
  cursor: string | null = null,
): ListQuery<CachedCollection> => {
  if (collection === "priceListItems") return {};
  return cursor === null ? { limit: PAGE_LIMIT_MAX } : { limit: PAGE_LIMIT_MAX, cursor };
};

/** A stable key for a list query: defined fields, sorted by name. */
const listKey = <C extends CachedCollection>(query: ListQuery<C>): string =>
  stringifyJson(
    Arr.sort(
      Arr.filter(Rec.toEntries<string, unknown>({ ...query }), ([, value]) => value !== undefined),
      Order.mapInput(Order.String, ([name]: readonly [string, unknown]) => name),
    ),
  );

/** Collections whose list items are full records (the others list summaries). */
const LIST_HOLDS_RECORDS: ReadonlyArray<CachedCollection> = ["contacts", "priceListItems"];

const ListItems = Schema.Union([
  Schema.Array(Schema.Json),
  Schema.Struct({ items: Schema.Array(Schema.Json) }),
]);
const decodeItems = Schema.decodeUnknownOption(ListItems);

/** Encoded list items, in the order of the ids and revisions the remote read off them. */
const itemsOf = (body: Schema.Json): ReadonlyArray<Schema.Json> =>
  Option.match(decodeItems(body), {
    onNone: () => [],
    onSome: (items) => ("items" in items ? items.items : items),
  });

/** A fresh list response: the list row, and the records it carries when they are full views. */
const planList = (
  collection: CachedCollection,
  key: string,
  reply: Extract<ListReply, { _tag: "Fresh" }>,
  now: number,
): CachePlan => {
  const list: CachedList = {
    collection,
    key,
    tag: reply.tag,
    validForDate: collection === "documents" ? pragueDate(now) : null,
    body: reply.body,
    ids: reply.ids,
    stale: false,
    storedAt: now,
  };
  const items = itemsOf(reply.body);
  const records = LIST_HOLDS_RECORDS.includes(collection)
    ? Arr.getSomes(
        Arr.map(reply.ids, (id, index) =>
          Option.all({
            body: Arr.get(items, index),
            revision: Arr.get(reply.revisions, index),
          }).pipe(
            Option.map(
              ({ body, revision }): CachedRecord => ({
                collection,
                id,
                revision,
                body,
                stale: false,
                storedAt: now,
              }),
            ),
          ),
        ),
      )
    : [];
  return { ...emptyPlan, putLists: [list], putRecords: records };
};

/** One confirmed record (a `get`, or a queued write's reply). */
const planRecord = (
  collection: CachedCollection,
  id: string,
  revision: number,
  body: Schema.Json,
  now: number,
): CachePlan => ({
  ...emptyPlan,
  putRecords: [{ collection, id, revision, body, stale: false, storedAt: now }],
});

/** One versioned lookup snapshot update (generation-checked inside storage transactions). */
const planLookup = (
  id: string,
  generation: number,
  body: Schema.Json,
  now: number,
  validForDate: IsoDate | null = null,
): CachePlan => ({
  ...emptyPlan,
  putLookup: { id, generation, body, stale: false, validForDate, storedAt: now },
});

const planRemove = (collection: CachedCollection, id: string): CachePlan => ({
  ...emptyPlan,
  deleteRecords: [{ collection, id }],
  staleLists: [collection],
  dropListsWith: [{ collection, id }],
});

type ChangesPage = Extract<ChangesReply, { _tag: "Page" }>;

/**
 * One change-feed page with its new checkpoint, committed together so a crash cannot advance
 * the checkpoint past unapplied changes (read-sync contract item 2). Tombstones delete records
 * and the lists that hold them; upserts mark cached copies stale for a refetch after commit.
 */
const planChanges = (page: ChangesPage, after: string, now: number): CachePlan => {
  const deletes = Arr.filter(page.changes, (change) => change.op === "delete");
  const upserts = Arr.filter(page.changes, (change) => change.op === "upsert");
  const refs = (changes: typeof page.changes) =>
    Arr.map(changes, (change) => ({ collection: change.collection, id: change.id }));
  const checkpoint: Checkpoint = {
    cursor: page.nextCursor,
    tag: page.hasMore ? null : page.tag,
    viewTag: page.hasMore ? undefined : page.viewTag,
    syncedAt: now,
  };
  return {
    ...emptyPlan,
    deleteRecords: refs(deletes),
    dropListsWith: refs(deletes),
    staleRecords: refs(upserts),
    staleLists: Arr.dedupe(Arr.map(page.changes, (change) => change.collection)),
    checkpoint: Option.some(checkpoint),
    checkpointAfter: Option.some(after),
  };
};

/** The head cursor taken right after a wipe, so it commits only onto an empty checkpoint. */
const planCheckpoint = (
  cursor: string,
  tag: string | null,
  now: number,
  viewTag?: string,
): CachePlan => ({
  ...emptyPlan,
  checkpoint: Option.some({
    cursor,
    tag,
    syncedAt: now,
    viewTag,
  }),
  checkpointAfter: Option.some(null),
});

/** Ids the feed upserted in gettable collections, to refetch after the page commits. */
const upsertedRefs = (
  page: ChangesPage,
): ReadonlyArray<{ readonly collection: CachedCollection; readonly id: string }> =>
  Arr.dedupeWith(
    Arr.map(
      Arr.filter(page.changes, (change) => change.op === "upsert"),
      (change) => ({ collection: change.collection, id: change.id }),
    ),
    (a, b) => a.collection === b.collection && a.id === b.id,
  );

/** In-memory cache state, for `./memory` and trace replay. */
export interface CacheState {
  readonly records: ReadonlyMap<string, CachedRecord>;
  readonly lists: ReadonlyMap<string, CachedList>;
  readonly lookups: ReadonlyMap<string, LookupSnapshot>;
  readonly progress: ReadonlyMap<CachedCollection, CollectionProgress>;
  readonly views: ReadonlyMap<string, SavedView>;
  readonly checkpoint: Option.Option<Checkpoint>;
}

export const emptyCache: CacheState = {
  records: new Map(),
  lists: new Map(),
  lookups: new Map(),
  progress: new Map(),
  views: new Map(),
  checkpoint: Option.none(),
};

const recordKey = (collection: CachedCollection, id: string): string => `${collection}/${id}`;

const coverage = (state: CacheState): CacheCoverage => ({
  checkpoint: state.checkpoint,
  progress: Arr.getSomes(
    Arr.map(CachedCollection.literals, (collection) =>
      Option.fromNullishOr(state.progress.get(collection)),
    ),
  ),
});

const applyRecords = (
  records: ReadonlyMap<string, CachedRecord>,
  plan: CachePlan,
): ReadonlyMap<string, CachedRecord> => {
  const next = new Map(records);
  for (const record of plan.putRecords) {
    const key = recordKey(record.collection, record.id);
    Option.map(mergeRecord(Option.fromNullishOr(next.get(key)), record), (row) =>
      next.set(key, row),
    );
  }
  for (const ref of plan.staleRecords) {
    const key = recordKey(ref.collection, ref.id);
    Option.map(Option.fromNullishOr(next.get(key)), (row) => next.set(key, markStale(row)));
  }
  for (const ref of plan.deleteRecords) next.delete(recordKey(ref.collection, ref.id));
  return next;
};

/**
 * Without Web Locks two tabs can both refresh the same lookup snapshot. Neither response may
 * resurrect a field the other lost. Drop both on a generation race.
 */
const mergeLookup = (
  existing: Option.Option<LookupSnapshot>,
  incoming: LookupSnapshot,
): Option.Option<LookupSnapshot> => {
  const expected = Option.match(existing, { onNone: () => 1, onSome: (row) => row.generation + 1 });
  if (incoming.generation !== expected) {
    return Option.map(existing, (row) => ({ ...row, body: null, stale: true }));
  }
  return Option.some(incoming);
};

const applyLookups = (
  lookups: ReadonlyMap<string, LookupSnapshot>,
  plan: CachePlan,
): ReadonlyMap<string, LookupSnapshot> => {
  if (plan.putLookup === undefined && plan.deleteLookup === undefined) return lookups;
  const next = new Map(lookups);
  if (plan.putLookup !== undefined) {
    const merged = mergeLookup(Option.fromNullishOr(next.get(plan.putLookup.id)), plan.putLookup);
    Option.map(merged, (row) => next.set(row.id, row));
  }
  if (plan.deleteLookup !== undefined) next.delete(plan.deleteLookup);
  return next;
};

const applyLists = (
  lists: ReadonlyMap<string, CachedList>,
  plan: CachePlan,
): ReadonlyMap<string, CachedList> => {
  const next = new Map(lists);
  for (const list of plan.putLists) next.set(recordKey(list.collection, list.key), list);
  for (const [key, list] of next) {
    if (plan.staleLists.includes(list.collection)) next.set(key, { ...list, stale: true });
  }
  for (const [key, list] of next) {
    const dropped = Arr.some(
      plan.dropListsWith,
      (ref) => ref.collection === list.collection && listHolds(list, ref.id),
    );
    if (dropped) next.delete(key);
  }
  return next;
};

const applyProgress = (
  progress: ReadonlyMap<CachedCollection, CollectionProgress>,
  plan: CachePlan,
): ReadonlyMap<CachedCollection, CollectionProgress> => {
  if (plan.putProgress === undefined && plan.staleLists.length === 0) return progress;
  const next = new Map(progress);
  if (plan.putProgress !== undefined) next.set(plan.putProgress.collection, plan.putProgress);
  for (const collection of plan.staleLists) {
    const current = next.get(collection);
    if (current !== undefined) next.set(collection, Progress.invalidate(current, plan));
  }
  return next;
};

/** Bounded view set (at most 32 entries and 512 Ki UTF-16 code units), newest first. */
const boundViews = (
  existing: ReadonlyArray<SavedView>,
  incoming: SavedView,
): ReadonlyArray<SavedView> => {
  const candidates = [incoming, ...Arr.filter(existing, (row) => row.key !== incoming.key)];
  let remaining = SAVED_VIEW_MAX_BYTES;
  return Arr.take(
    Arr.filter(candidates, (row) => {
      const size = stringifyJson(row).length;
      if (size > remaining) return false;
      remaining -= size;
      return true;
    }),
    SAVED_VIEW_MAX_COUNT,
  );
};

/** Whether a committed checkpoint transition invalidates all saved views. */
const viewsClearedByCheckpoint = (
  current: Option.Option<Checkpoint>,
  next: Option.Option<Checkpoint>,
): boolean => {
  if (Option.isNone(next)) return false;
  if (Option.isNone(current)) return true;
  return current.value.cursor !== next.value.cursor || current.value.viewTag !== next.value.viewTag;
};

const applyViews = (
  views: ReadonlyMap<string, SavedView>,
  current: Option.Option<Checkpoint>,
  plan: CachePlan,
): ReadonlyMap<string, SavedView> => {
  if (plan.view !== undefined) {
    if (plan.view.value === null) return new Map();
    const bounded = boundViews(Array.from(views.values()), plan.view.value);
    return new Map(Arr.map(bounded, (row) => [row.key, row] as const));
  }
  if (viewsClearedByCheckpoint(current, plan.checkpoint)) return new Map();
  return views;
};

/**
 * Whether the checkpoint moved since the plan's read began (see `CachePlan.readAtCursor`). A read
 * that began with no checkpoint counts as moved: the head cursor a rehydrate commits later would
 * cover changes the read missed (formal/local-outbox/LocalCache.tla, CacheCovered).
 */
const movedSinceRead = (current: Option.Option<Checkpoint>, plan: CachePlan): boolean =>
  Option.match(plan.readAtCursor, {
    onNone: () => false,
    onSome: (cursor) =>
      cursor === null ||
      current.pipe(
        Option.map((c) => c.cursor),
        Option.getOrNull,
      ) !== cursor,
  });

const guardView = (
  current: Option.Option<Checkpoint>,
  view: NonNullable<CachePlan["view"]>,
): CachePlan => {
  if (Option.isNone(current)) return emptyPlan;
  const checkpoint = current.value;
  if (checkpoint.cursor !== view.cursor || checkpoint.viewTag !== view.tag) return emptyPlan;
  if (view.value === null) {
    return {
      ...emptyPlan,
      view,
      checkpoint: Option.some({
        cursor: checkpoint.cursor,
        syncedAt: checkpoint.syncedAt,
        tag: null,
      }),
    };
  }
  return { ...emptyPlan, view };
};

const checkpointRaced = (current: Option.Option<Checkpoint>, plan: CachePlan): boolean =>
  Option.match(plan.checkpointAfter, {
    onNone: () => false,
    onSome: (cursor) =>
      current.pipe(
        Option.map((c) => c.cursor),
        Option.getOrNull,
      ) !== cursor,
  });

const stalePutLookup = (
  lookup: LookupSnapshot | undefined,
  raced: boolean,
): LookupSnapshot | undefined =>
  lookup === undefined ? undefined : { ...lookup, stale: true, raced };

/**
 * The plan as it may commit over `current`: reads that raced a feed page land stale, and a
 * checkpoint whose base cursor changed (a wipe or another tab's page) is not stored.
 */
const guardPlan = (current: Option.Option<Checkpoint>, plan: CachePlan): CachePlan => {
  if (plan.view !== undefined) return guardView(current, plan.view);
  // Without a checkpoint we cannot distinguish first bootstrap from a workspace
  // wipe. Even a stale outbox reply would be visible to an offline reader.
  if (Option.isNone(current) && Option.isSome(plan.readAtCursor)) {
    return emptyPlan;
  }
  if (plan.backfill === "batch" && movedSinceRead(current, plan)) return emptyPlan;
  const read: CachePlan = movedSinceRead(current, plan)
    ? {
        ...plan,
        putRecords: Arr.map(plan.putRecords, (record) => ({
          ...markStale(record),
          raced: Option.isSome(current),
        })),
        putLookup: stalePutLookup(plan.putLookup, Option.isSome(current)),
        putLists: [],
        putProgress: undefined,
      }
    : plan;
  if (checkpointRaced(current, read)) return { ...read, checkpoint: Option.none() };
  return read;
};

const applyCachePlan = (state: CacheState, raw: CachePlan): CacheState => {
  const plan = guardPlan(state.checkpoint, raw);
  if (plan.progressAfter !== undefined) {
    const saved = state.progress.get(plan.progressAfter.collection) ?? null;
    if (!Progress.sameProgress(saved, plan.progressAfter.previous)) return state;
  }
  return {
    records: applyRecords(state.records, plan),
    lists: applyLists(state.lists, plan),
    lookups: applyLookups(state.lookups, plan),
    progress: applyProgress(state.progress, plan),
    views: applyViews(state.views, state.checkpoint, plan),
    checkpoint: Option.orElse(plan.checkpoint, () => state.checkpoint),
  };
};

/** Tags a read's plan with the cursor seen before the read began. */
const readAt = (plan: CachePlan, cursor: string | null): CachePlan => ({
  ...plan,
  readAtCursor: Option.some(cursor),
});

// Saved views, lookup refreshes and backfill handle quota in the engine. A generic retry
// after clearing the cache would discard unrelated collection progress.
const preserveOnQuota = (plan: CachePlan) =>
  plan.backfill !== undefined || plan.view !== undefined || plan.putLookup !== undefined;

export const CachePlanner = {
  invalidateProgress: Progress.invalidate,
  sameProgress: Progress.sameProgress,
  coverage,
  preserveOnQuota,
  mergeRecord,
  mergeLookup,
  boundViews,
  viewsClearedByCheckpoint,
  markStale,
  isListFresh,
  isProgressFresh,
  listHolds,
  defaultQuery,
  listKey,
  planList,
  planRecord,
  planLookup,
  planRemove,
  planChanges,
  planCheckpoint,
  upsertedRefs,
  recordKey,
  guardPlan,
  readAt,
  applyCachePlan,
} as const;
