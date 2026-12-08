/**
 * Cache sync over the Workspace change feed (ADR-0014 "Server read-sync contract",
 * http-mcp-contracts 3.5.5). Each feed page commits with its checkpoint in one transaction;
 * refetches of upserted records run after that commit, outside any transaction. A cursor the
 * server no longer knows (`422 page.cursor_mismatch`) drops the cache and rehydrates.
 */

import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";

import { CachePlanner } from "../cache";
import type { ChangesReply, ListReply, ScopeStorage } from "../ports";
import { CachedCollection, type StorageScope } from "../schema";
import type { ListQuery } from "../specs";
import { isGettable } from "./codecs";
import { type Engine, EngineContext } from "./context";

const { cacheStorage, publish, workspaceScope } = EngineContext;

export const FEED_PAGE_LIMIT = 100;
/** Pages per sync run, so one sync never monopolises the connection. */
const MAX_FEED_PAGES = 50;
/** Pages per collection a rehydration reads; later pages fill in on demand (read-through). */
const MAX_BOOTSTRAP_PAGES = 10;

type FeedPage = Extract<ChangesReply, { _tag: "Page" }>;

const refetch = Effect.fn("LocalEngine.refetch")(
  function* (
    engine: Engine,
    scope: StorageScope & { readonly _tag: "Workspace" },
    storage: ScopeStorage,
    ref: { readonly collection: CachedCollection; readonly id: string },
  ) {
    const collection = ref.collection;
    if (!isGettable(collection)) return;
    const cached = yield* storage.readRecord(collection, ref.id);
    if (Option.isNone(cached) || !cached.value.stale) return;
    const checkpoint = yield* storage.readCheckpoint;
    const readAt = Option.getOrNull(Option.map(checkpoint, (c) => c.cursor));
    const reply = yield* engine.remote.get(scope.workspaceId, collection, ref.id);
    const now = yield* engine.clock.now;
    const plan =
      reply._tag === "Gone"
        ? CachePlanner.planRemove(collection, ref.id)
        : CachePlanner.readAt(
            CachePlanner.planRecord(collection, ref.id, reply.revision, reply.body, now),
            readAt,
          );
    yield* storage.commitCache(plan);
  },
  (effect) => Effect.ignore(effect),
);

const applyPage = Effect.fn("LocalEngine.applyPage")(function* (
  engine: Engine,
  scope: StorageScope & { readonly _tag: "Workspace" },
  storage: ScopeStorage,
  page: FeedPage,
  after: string,
) {
  const now = yield* engine.clock.now;
  yield* storage.commitCache(CachePlanner.planChanges(page, after, now));
  const refs = CachePlanner.upsertedRefs(page);
  yield* Effect.forEach(refs, (ref) => refetch(engine, scope, storage, ref), {
    concurrency: 4,
    discard: true,
  });
  const collections = Arr.dedupe(Arr.map(page.changes, (change) => change.collection));
  yield* publish(engine, { _tag: "Cache", scope, collections });
});

const NextCursor = Schema.Struct({ nextCursor: Schema.NullOr(Schema.String) });
const decodeNextCursor = Schema.decodeUnknownOption(NextCursor);

const defaultQuery = <C extends CachedCollection>(collection: C, cursor: string | null) => {
  const paging = cursor === null ? { limit: FEED_PAGE_LIMIT } : { limit: FEED_PAGE_LIMIT, cursor };
  return collection === "priceListItems" ? {} : paging;
};

/**
 * One collection's full list read, page by page, into the cache. Each page is tagged with the
 * head cursor: when another tab's feed page moved the checkpoint meanwhile, it lands stale.
 */
const rehydrateCollection = Effect.fn("LocalEngine.rehydrateCollection")(
  function* (
    engine: Engine,
    scope: StorageScope & { readonly _tag: "Workspace" },
    storage: ScopeStorage,
    collection: CachedCollection,
    head: string,
  ) {
    let cursor: string | null = Option.getOrNull(Option.none<string>());
    for (let page = 0; page < MAX_BOOTSTRAP_PAGES; page++) {
      const query: ListQuery<typeof collection> = defaultQuery(collection, cursor);
      const reply: ListReply = yield* engine.remote.list(
        scope.workspaceId,
        collection,
        query,
        null,
      );
      if (reply._tag !== "Fresh") return;
      const now = yield* engine.clock.now;
      const key = CachePlanner.listKey(query);
      yield* storage.commitCache(
        CachePlanner.readAt(CachePlanner.planList(collection, key, reply, now), head),
      );
      const next: Option.Option<string> = Option.flatMapNullishOr(
        decodeNextCursor(reply.body),
        (body) => body.nextCursor,
      );
      if (Option.isNone(next)) return;
      cursor = next.value;
    }
  },
  (effect) => Effect.ignore(effect),
);

/**
 * Drops the cache, takes the head cursor, then reads full lists (read-sync contract item 2:
 * the starting cursor is taken before the list reads, so no change in between is missed).
 */
const rehydrate = Effect.fn("LocalEngine.rehydrate")(function* (
  engine: Engine,
  scope: StorageScope & { readonly _tag: "Workspace" },
  storage: ScopeStorage,
) {
  yield* storage.wipeCache;
  const head = yield* engine.remote.changes(scope.workspaceId, null, 0, null);
  if (head._tag !== "Page") return;
  const now = yield* engine.clock.now;
  yield* storage.commitCache(CachePlanner.planCheckpoint(head.nextCursor, null, now));
  yield* Effect.forEach(
    CachedCollection.literals,
    (collection) => rehydrateCollection(engine, scope, storage, collection, head.nextCursor),
    { concurrency: 1, discard: true },
  );
  yield* publish(engine, { _tag: "Cache", scope, collections: [] });
});

const followFeed = Effect.fn("LocalEngine.followFeed")(function* (
  engine: Engine,
  scope: StorageScope & { readonly _tag: "Workspace" },
  storage: ScopeStorage,
) {
  for (let page = 0; page < MAX_FEED_PAGES; page++) {
    const checkpoint = yield* storage.readCheckpoint;
    if (Option.isNone(checkpoint)) return yield* rehydrate(engine, scope, storage);
    const { cursor, tag } = checkpoint.value;
    const reply = yield* engine.remote.changes(scope.workspaceId, cursor, FEED_PAGE_LIMIT, tag);
    if (reply._tag === "NotModified") return;
    if (reply._tag === "CursorMismatch") return yield* rehydrate(engine, scope, storage);
    yield* applyPage(engine, scope, storage, reply, cursor);
    if (!reply.hasMore) return;
  }
});

/** Calls `navigator.storage.persist()` once, after the first successful sync (invariant 4). */
const persistOnce = (engine: Engine) =>
  Effect.flatMap(Ref.getAndSet(engine.persisted, true), (done) =>
    done ? Effect.void : engine.persistence.persist,
  );

/** One sync of a Workspace's cache; failures leave the cache as it was, to retry later. */
const syncWorkspace = Effect.fn("LocalEngine.syncWorkspace")(
  function* (engine: Engine, workspaceId: string) {
    const found = yield* workspaceScope(engine, workspaceId);
    if (Option.isNone(found) || found.value._tag !== "Workspace") return;
    const scope = found.value;
    const storage = yield* cacheStorage(engine, scope);
    yield* followFeed(engine, scope, storage);
    yield* persistOnce(engine);
  },
  (effect, engine) => effect.pipe(engine.syncGate.withPermits(1), Effect.ignore),
);

export const Sync = { syncWorkspace } as const;
