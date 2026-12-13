/**
 * `Sync` (core-ports 4.11): the Workspace change feed and collection tags over the store's
 * change log (rule S8). Reads only; the store records entries itself.
 */
import type {
  Action,
  Caller,
  ChangeEntry,
  ChangeFeedPage,
  ChangeFeedQuery,
  SyncCollection,
} from "@kvitbit/domain/contract";
import {
  CHANGE_FEED_LIMIT_DEFAULT,
  CHANGE_FEED_LIMIT_MAX,
  Invalid,
  SYNC_COLLECTIONS,
  Sync,
} from "@kvitbit/domain/contract";
import * as EffectArray from "effect/Array";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Str from "effect/String";
import { pragueDate } from "../../engines/calendar";
import { can } from "../../policy/can";
import { authorizeInWorkspace } from "../../policy/Policy";
import { orUnavailable } from "../../shared/errors";
import { CoreStore, type CoreStoreShape } from "../../store/CoreStore";

/** The read action that guards each collection (core-ports 2.3). */
export const SYNC_READ_ACTION = {
  contacts: "contact.read",
  priceListItems: "priceList.read",
  expenses: "expense.read",
  documents: "document.read",
} as const satisfies { readonly [C in SyncCollection]: Action };

export const makeSync: Effect.Effect<Sync["Service"], never, CoreStore> = Effect.map(
  CoreStore,
  (store) =>
    Sync.of({
      changes: Effect.fn("Sync.changes")(
        (caller: Caller, q?: ChangeFeedQuery) => readFeed(store, caller, q ?? {}),
        (_) => orUnavailable(_),
      ),
      collectionTag: Effect.fn("Sync.collectionTag")(
        (caller: Caller, collection: SyncCollection) =>
          readCollectionTag(store, caller, collection),
        (_) => orUnavailable(_),
      ),
    }),
);

/** `Sync` on CoreStore. */
export const SyncLive: Layer.Layer<Sync, never, CoreStore> = Layer.effect(Sync, makeSync);

const readFeed = Effect.fnUntraced(function* (
  store: CoreStoreShape,
  caller: Caller,
  q: ChangeFeedQuery,
) {
  const collections = effectiveCollections(caller, q.collections);
  const workspaceId = yield* authorizeCollections(caller, collections);
  const mask = collectionMask(collections);
  // The watermark first: every entry up to it is committed, so the page skips none.
  const watermark = yield* store.changes.watermark(workspaceId, collections);
  const after = yield* resumeAfter(q.cursor, mask, watermark);
  const limit = clampLimit(q.limit);
  if (limit === 0) return probePage(q.cursor === undefined ? watermark : after, mask, watermark);
  const rows = yield* store.changes.read(workspaceId, {
    after,
    upTo: watermark,
    collections,
    limit: limit + 1,
  });
  return toPage(rows, limit, mask, watermark);
});

const readCollectionTag = Effect.fnUntraced(function* (
  store: CoreStoreShape,
  caller: Caller,
  collection: SyncCollection,
) {
  const { workspaceId } = yield* authorizeInWorkspace(caller, SYNC_READ_ACTION[collection]);
  const watermark = yield* store.changes.watermark(workspaceId, [collection]);
  if (collection !== "documents") return `${watermark}`;
  return `${watermark}.${yield* pragueDay}`;
});

/** `limit: 0` (no rows) answers the head cursor. */
const toPage = (
  rows: ReadonlyArray<ChangeEntry>,
  limit: number,
  mask: number,
  watermark: number,
): ChangeFeedPage => {
  const hasMore = rows.length > limit;
  const changes = EffectArray.take(rows, limit);
  const last = hasMore ? EffectArray.last(changes) : Option.none();
  const nextSeq = Option.match(last, { onNone: () => watermark, onSome: (e) => e.seq });
  return { changes, nextCursor: encodeCursor(mask, nextSeq), hasMore, tag: `${watermark}.${mask}` };
};

/**
 * `limit: 0`: no entries. Without a cursor it returns the head (bootstrap); with one it echoes
 * the cursor and says whether entries follow it, so nothing is skipped.
 */
const probePage = (seq: number, mask: number, watermark: number): ChangeFeedPage => ({
  changes: [],
  nextCursor: encodeCursor(mask, seq),
  hasMore: seq < watermark,
  tag: `${watermark}.${mask}`,
});

const resumeAfter = (cursor: string | undefined, mask: number, watermark: number) =>
  cursor === undefined
    ? Effect.succeed(0)
    : decodeCursor(cursor, mask, watermark).pipe(
        Effect.fromOption,
        Effect.mapError(() => cursorMismatch),
      );

/** Bit `i` stands for `SYNC_COLLECTIONS[i]`. */
export const collectionMask = (collections: ReadonlyArray<SyncCollection>): number =>
  EffectArray.reduce(collections, 0, (mask, c) => mask | (1 << SYNC_COLLECTIONS.indexOf(c)));

/** Deduplicated, in `SYNC_COLLECTIONS` order. */
const normalize = (collections: ReadonlyArray<SyncCollection>): ReadonlyArray<SyncCollection> =>
  EffectArray.filter(SYNC_COLLECTIONS, (c) => collections.includes(c));

const cursorMismatch = Invalid.make({
  issues: [{ path: ["cursor"], code: "page.cursor_mismatch" }],
});

/** Cursor = `<collection mask>.<seq>`; opaque to clients. */
const encodeCursor = (mask: number, seq: number): string => `${mask}.${seq}`;

const CURSOR = /^([1-9]\d{0,3})\.(0|[1-9]\d{0,14})$/;

/**
 * The `seq` a cursor resumes after, if it was issued for `mask` and lies within the log
 * (`watermark`): a cursor from another collection set would skip entries of the new ones.
 */
const decodeCursor = (cursor: string, mask: number, watermark: number): Option.Option<number> => {
  const match = CURSOR.exec(cursor);
  if (match === null || Number(match[1]) !== mask) return Option.none();
  const seq = Number(match[2]);
  return seq <= watermark ? Option.some(seq) : Option.none();
};

/** The collections a feed reads: the requested ones, or every one the caller can read. */
const effectiveCollections = (
  caller: Caller,
  requested: ReadonlyArray<SyncCollection> | undefined,
): ReadonlyArray<SyncCollection> => {
  // Unknown names (untyped callers) drop out; nothing left means "every readable collection".
  const named = normalize(requested ?? []);
  return named.length > 0
    ? named
    : EffectArray.filter(SYNC_COLLECTIONS, (c) => can(caller, SYNC_READ_ACTION[c]));
};

/** Authorizes every collection (the first failing one is `Forbidden`) and returns the Workspace. */
const authorizeCollections = Effect.fnUntraced(function* (
  caller: Caller,
  collections: ReadonlyArray<SyncCollection>,
) {
  // An empty readable set fails on the first collection's action.
  const [first = "contacts", ...rest] = collections;
  const { workspaceId } = yield* authorizeInWorkspace(caller, SYNC_READ_ACTION[first]);
  yield* Effect.forEach(rest, (c) => authorizeInWorkspace(caller, SYNC_READ_ACTION[c]), {
    discard: true,
    concurrency: 1,
  });
  return workspaceId;
});

const clampLimit = (limit: number | undefined): number =>
  limit === undefined || !Number.isInteger(limit)
    ? CHANGE_FEED_LIMIT_DEFAULT
    : Math.min(Math.max(limit, 0), CHANGE_FEED_LIMIT_MAX);

/** `YYYYMMDD` of today's Prague date: `overdue` in document lists turns at Prague midnight. */
const pragueDay = Effect.map(Clock.currentTimeMillis, (now) =>
  Str.replaceAll("-", "")(pragueDate(now)),
);
