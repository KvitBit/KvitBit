/**
 * Pure cache planning (ADR-0014 "Confirmed state" and "Server read-sync contract"): which rows a
 * server reply or a change-feed page writes, and the compare-before-write rule every adapter
 * applies inside its transaction. A cached record is never replaced by a lower revision.
 */

import { PAGE_LIMIT_MAX } from "@kvitbit/api-contract";
import * as Arr from "effect/Array";
import * as Option from "effect/Option";
import * as Order from "effect/Order";
import * as Rec from "effect/Record";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";

import { stringifyJson } from "../json";
import type { CacheCoverage, CachePlan, ChangesReply, ListReply } from "./ports";
import { CachedCollection, type CachedList, type CachedRecord, type Checkpoint } from "./schema";
import type { ListQuery } from "./specs";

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

/** A cached list whose collection had a feed upsert: served immediately, revalidated in background. */
const markListStale = (list: CachedList): CachedList => ({ ...list, stale: true });

const pragueDateFormat = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Europe/Prague",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

/** YYYYMMDD in Europe/Prague (matches server documents tag `${watermark}.${pragueDay}`). */
const pragueDay = (now: number): string => Str.replaceAll("-", "")(pragueDateFormat.format(now));

const PRAGUE_DAY_TAG = /\.(\d{8})"?$/;

/** Whether a cached list is fresh: not marked stale, and not past Prague midnight for documents. */
const isListFresh = (list: CachedList, now: number): boolean => {
  if (list.stale !== false) return false;
  if (list.collection === "documents" && list.tag !== null) {
    const match = PRAGUE_DAY_TAG.exec(list.tag);
    if (match !== null && match[1] !== pragueDay(now)) return false;
  }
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
  collection: CachedRecord["collection"],
  id: string,
  revision: number,
  body: Schema.Json,
  now: number,
): CachePlan => ({
  ...emptyPlan,
  putRecords: [{ collection, id, revision, body, stale: false, storedAt: now }],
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

/** The head cursor taken before full list reads (bootstrap, read-sync contract item 2). */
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
  readonly checkpoint: Option.Option<Checkpoint>;
}

export const emptyCache: CacheState = {
  records: new Map(),
  lists: new Map(),
  checkpoint: Option.none(),
};

const recordKey = (collection: CachedRecord["collection"], id: string): string =>
  `${collection}/${id}`;

const coverage = (state: CacheState, key: string): CacheCoverage => ({
  checkpoint: state.checkpoint,
  markers: Arr.getSomes(
    Arr.map(CachedCollection.literals, (collection) =>
      Option.fromNullishOr(state.lists.get(recordKey(collection, key))),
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
    // Without Web Locks two tabs can both refresh the same lookup snapshot. Neither
    // response may resurrect a field the other lost. Drop both on a generation race.
    if (record.collection === "lookups" && record.revision !== (next.get(key)?.revision ?? 0) + 1) {
      const current = next.get(key);
      if (current !== undefined) next.set(key, { ...current, body: null, stale: true });
      continue;
    }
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

const applyLists = (
  lists: ReadonlyMap<string, CachedList>,
  plan: CachePlan,
): ReadonlyMap<string, CachedList> => {
  const next = new Map(lists);
  for (const list of plan.putLists) next.set(recordKey(list.collection, list.key), list);
  for (const [key, list] of next) {
    if (plan.staleLists.includes(list.collection)) next.set(key, markListStale(list));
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

/** The reference semantics of `ScopeStorage.commitCache`: what every adapter must store. */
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

// All adapters compare and merge under the same transaction as the feed cursor.
// Bound the checkpoint because even an unrelated record read opens it.
const mergeView = (
  current: Option.Option<Checkpoint>,
  view: NonNullable<CachePlan["view"]>,
): CachePlan => {
  if (Option.isNone(current)) return emptyPlan;
  const checkpoint = current.value;
  if (checkpoint.cursor !== view.cursor || checkpoint.viewTag !== view.tag) return emptyPlan;
  const { value } = view;
  if (value === null)
    return {
      ...emptyPlan,
      checkpoint: Option.some({
        cursor: checkpoint.cursor,
        syncedAt: checkpoint.syncedAt,
        tag: null,
      }),
    };
  const views = [value, ...Arr.filter(checkpoint.views ?? [], (row) => row.key !== value.key)];
  let remaining = 512 * 1024;
  const bounded = Arr.take(
    Arr.filter(views, (row) => {
      const size = stringifyJson(row).length;
      if (size > remaining) return false;
      remaining -= size;
      return true;
    }),
    32,
  );
  return { ...emptyPlan, checkpoint: Option.some({ ...checkpoint, views: bounded }) };
};

// An unconditional check after bootstrap may confirm the very same cursor.
const preserveViews = (current: Option.Option<Checkpoint>, plan: CachePlan): CachePlan => {
  if (Option.isNone(current) || Option.isNone(plan.checkpoint)) return plan;
  const previous = current.value;
  const next = plan.checkpoint.value;
  if (
    previous.views === undefined ||
    next.cursor !== previous.cursor ||
    next.viewTag !== previous.viewTag
  )
    return plan;
  return { ...plan, checkpoint: Option.some({ ...next, views: previous.views }) };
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

/**
 * The plan as it may commit over `current`: reads that raced a feed page land stale, and a
 * checkpoint whose base cursor changed (a wipe or another tab's page) is not stored.
 */
const guardPlan = (current: Option.Option<Checkpoint>, plan: CachePlan): CachePlan => {
  if (plan.view !== undefined) return mergeView(current, plan.view);
  // Without a checkpoint we cannot distinguish first bootstrap from a workspace
  // wipe. Even a stale outbox reply would be visible to an offline reader.
  if (Option.isNone(current) && Option.isSome(plan.readAtCursor)) {
    return emptyPlan;
  }
  if (plan.backfill === "batch" && movedSinceRead(current, plan)) return emptyPlan;
  const read = movedSinceRead(current, plan)
    ? {
        ...plan,
        putRecords: Arr.map(plan.putRecords, (record) => ({
          ...markStale(record),
          raced: Option.isSome(current),
        })),
        putLists: [],
      }
    : plan;
  if (checkpointRaced(current, read)) return { ...read, checkpoint: Option.none() };
  return preserveViews(current, read);
};

const applyCachePlan = (state: CacheState, raw: CachePlan): CacheState => {
  const plan = guardPlan(state.checkpoint, raw);
  if (plan.progressAfter !== undefined) {
    const { collection, key, previous } = plan.progressAfter;
    const saved = state.lists.get(recordKey(collection, key)) ?? null;
    if (stringifyJson(saved) !== stringifyJson(previous)) return state;
  }
  return {
    records: applyRecords(state.records, plan),
    lists: applyLists(state.lists, plan),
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
  plan.backfill !== undefined ||
  plan.view !== undefined ||
  Arr.some(plan.putRecords, (row) => row.collection === "lookups");

export const CachePlanner = {
  coverage,
  preserveOnQuota,
  mergeRecord,
  markStale,
  isListFresh,
  listHolds,
  defaultQuery,
  listKey,
  planList,
  planRecord,
  planRemove,
  planChanges,
  planCheckpoint,
  upsertedRefs,
  recordKey,
  guardPlan,
  readAt,
  applyCachePlan,
} as const;
