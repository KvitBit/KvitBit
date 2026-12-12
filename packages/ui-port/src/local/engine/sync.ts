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

import type { UiError } from "../../api/errors";
import { CachePlanner } from "../cache";
import { OutboxReducer } from "../outbox";
import type { ChangesReply, ListReply, ScopeStorage, StorageError } from "../ports";
import { CachedCollection, databaseName, type StorageScope } from "../schema";
import type { ListQuery } from "../specs";
import { isGettable } from "./codecs";
import { type Engine, EngineContext } from "./context";
import { Revoke } from "./revoke";
import { Tracking } from "./tracking";

const { cacheStorage, publish, workspaceScope } = EngineContext;

export const FEED_PAGE_LIMIT = 100;
/** Pages per sync run, so one sync never monopolises the connection. */
const MAX_FEED_PAGES = 50;
/** Pages per collection a rehydration reads; later pages fill in on demand (read-through). */
const MAX_BOOTSTRAP_PAGES = 10;

type FeedPage = Extract<ChangesReply, { _tag: "Page" }>;

type Workspace = StorageScope & { readonly _tag: "Workspace" };

/** A denial can arrive inside a send. Preserve its row until the drainer has settled it. */
const blockWorkspace = (engine: Engine, scope: Workspace, epoch: number, preserve?: "InFlight") =>
  Revoke.withListed(
    engine,
    scope,
    Effect.fn("LocalEngine.blockWorkspace")(function* (storage: ScopeStorage) {
      if ((yield* Ref.get(engine.sessionAt)) !== epoch) return false;
      yield* storage.wipeCache;
      yield* publish(engine, { _tag: "Cache", scope, collections: [] });
      const inFlight = yield* storage.updateOutbox(
        (rows) =>
          [
            OutboxReducer.blockScope(rows, scope, preserve),
            Arr.some(rows, (row) => row.state._tag === "InFlight"),
          ] as const,
      );
      yield* publish(engine, { _tag: "Outbox", scope });
      return inFlight;
    }),
  );

const invalidateWorkspace = Effect.fn("LocalEngine.invalidateWorkspace")(
  function* (engine: Engine, scope: StorageScope) {
    if (scope._tag !== "Workspace") return;
    const user = yield* EngineContext.storedUser(engine);
    if (!Option.contains(user, scope.userId)) return;
    if ((yield* Ref.get(engine.push.revoked)).has(scope.workspaceId)) return;
    yield* Tracking.revoke(engine, scope.workspaceId);
    const database = databaseName(scope);
    const epoch = yield* Ref.get(engine.sessionAt);
    const pending = yield* blockWorkspace(engine, scope, epoch, "InFlight");
    if (Option.contains(pending, true)) {
      const finish = engine.coordination.withLock(
        database,
        { wait: true },
        blockWorkspace(engine, scope, epoch),
      );
      yield* Effect.forkIn(Effect.interruptible(finish), engine.fibers, { startImmediately: true });
    }
    yield* engine.coordination.notify({
      database,
      store: "accessLost",
      generation: yield* engine.clock.now,
      epoch,
    });
  },
  (effect) => Effect.uninterruptible(effect),
);

/** A failed access check invalidates the previously confirmed snapshot, even during polling. */
const invalidateAccess = Effect.fn("LocalEngine.invalidateAccess")(
  function* (engine: Engine, scope: StorageScope, error: UiError | StorageError) {
    if (error._tag === "Unauthorized") return yield* Revoke.sessionLost(engine);
    if (error._tag !== "NotFound" || error.entity !== "Workspace") return;
    yield* invalidateWorkspace(engine, scope);
  },
  (effect) => Effect.uninterruptible(effect),
);

const refetch = Effect.fn("LocalEngine.refetch")(
  function* (
    engine: Engine,
    scope: StorageScope & { readonly _tag: "Workspace" },
    storage: ScopeStorage,
    ref: { readonly collection: CachedCollection; readonly id: string },
    warm: boolean,
  ) {
    const collection = ref.collection;
    if (!isGettable(collection)) return;
    const cached = yield* storage.readRecord(collection, ref.id);
    if (Option.isSome(cached) ? !cached.value.stale : !warm) return;
    const checkpoint = yield* storage.readCheckpoint;
    if (warm && Option.isNone(checkpoint)) return;
    const readAt = Option.getOrNull(Option.map(checkpoint, (c) => c.cursor));
    const reply = yield* engine.remote
      .get(scope.workspaceId, collection, ref.id)
      .pipe(Effect.tapError((error) => invalidateAccess(engine, scope, error)));
    const now = yield* engine.clock.now;
    const plan =
      reply._tag === "Gone"
        ? CachePlanner.planRemove(collection, ref.id)
        : CachePlanner.readAt(
            CachePlanner.planRecord(collection, ref.id, reply.revision, reply.body, now),
            readAt,
          );
    yield* storage.commitCache(plan);
    yield* publish(engine, { _tag: "Cache", scope, collections: [collection] });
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
  const collections = Arr.dedupe(Arr.map(page.changes, (change) => change.collection));
  yield* publish(engine, { _tag: "Cache", scope, collections });
  const refs = CachePlanner.upsertedRefs(page);
  yield* Effect.forEach(refs, (ref) => refetch(engine, scope, storage, ref, false), {
    concurrency: 4,
    discard: true,
  });
});

const NextCursor = Schema.Struct({ nextCursor: Schema.NullOr(Schema.String) });
const decodeNextCursor = Schema.decodeUnknownOption(NextCursor);

/** Cursors are opaque. Ask for the common shorter first pages only when a slice needs one. */
const warmFirstPage = Effect.fn("LocalEngine.warmFirstPage")(
  function* (
    engine: Engine,
    scope: Workspace,
    storage: ScopeStorage,
    collection: CachedCollection,
    head: string,
    ids: ReadonlyArray<string>,
  ) {
    if (collection === "priceListItems") return;
    for (const limit of [25, 50]) {
      if (ids.length <= limit) continue;
      const query = { limit };
      const reply = yield* engine.remote
        .list(scope.workspaceId, collection, query, null)
        .pipe(Effect.tapError((error) => invalidateAccess(engine, scope, error)));
      if (reply._tag !== "Fresh") continue;
      const now = yield* engine.clock.now;
      const plan = CachePlanner.planList(collection, CachePlanner.listKey(query), reply, now);
      yield* storage.commitCache(CachePlanner.readAt(plan, head));
    }
    // Summary bodies cannot populate a detail editor. Bound speculative reads on large workspaces.
    if (collection === "documents" || collection === "expenses") {
      yield* Effect.forEach(
        Arr.take(ids, 5),
        (id) => refetch(engine, scope, storage, { collection, id }, true),
        { concurrency: 2, discard: true },
      );
    }
  },
  (effect) => Effect.ignore(effect),
);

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
      const query: ListQuery<typeof collection> = CachePlanner.defaultQuery(collection, cursor);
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
      if (page === 0) {
        yield* publish(engine, { _tag: "Cache", scope, collections: [collection] });
        yield* warmFirstPage(engine, scope, storage, collection, head, reply.ids);
      }
      const next: Option.Option<string> = Option.flatMapNullishOr(
        decodeNextCursor(reply.body),
        (body) => body.nextCursor,
      );
      if (Option.isNone(next)) return;
      cursor = next.value;
    }
  },
  (effect, engine, scope) =>
    effect.pipe(
      Effect.tapError((error) => invalidateAccess(engine, scope, error)),
      Effect.ignore,
    ),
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
  // More pages remain. Push must retry even if no further nudge arrives.
  return false as const;
});

/**
 * A feed can be current while an interrupted bootstrap or a failed refetch left stale pages.
 * Repair those snapshots on a tick even after a 304. In particular a reconnect may have no
 * new changes with which to wake an already mounted view.
 */
const repair = Effect.fn("LocalEngine.repair")(function* (
  engine: Engine,
  scope: Workspace,
  storage: ScopeStorage,
) {
  const checkpoint = yield* storage.readCheckpoint;
  if (Option.isNone(checkpoint)) return;
  const now = yield* engine.clock.now;
  for (const collection of CachedCollection.literals) {
    const key = CachePlanner.listKey(CachePlanner.defaultQuery(collection));
    const page = yield* storage.readList(collection, key);
    if (Option.isSome(page) && CachePlanner.isListFresh(page.value, now)) continue;
    yield* rehydrateCollection(engine, scope, storage, collection, checkpoint.value.cursor);
  }
});

/** Calls `navigator.storage.persist()` once, after the first successful sync (invariant 4). */
const persistOnce = (engine: Engine) =>
  Effect.flatMap(Ref.getAndSet(engine.persisted, true), (done) =>
    done ? Effect.void : engine.persistence.persist,
  );

/** Only a completed pull with a committed cursor can anchor a push subscription. */
const pull = Effect.fn("LocalEngine.pull")(
  function* (engine: Engine, workspaceId: string, maintenance?: "poll" | "repair") {
    const found = yield* workspaceScope(engine, workspaceId);
    if (Option.isNone(found) || found.value._tag !== "Workspace") return null;
    yield* Tracking.track(engine, workspaceId);
    const scope = found.value;
    const storage = yield* cacheStorage(engine, scope);
    const anchored = maintenance === "repair" ? yield* storage.readCheckpoint : Option.none();
    if (Option.isNone(anchored)) {
      const completed = yield* followFeed(engine, scope, storage).pipe(
        Effect.tapError((error) => invalidateAccess(engine, scope, error)),
      );
      if (completed === false) return null;
    }
    if (maintenance !== undefined) yield* repair(engine, scope, storage);
    yield* persistOnce(engine);
    const checkpoint = yield* storage.readCheckpoint;
    return Option.getOrNull(Option.map(checkpoint, (value) => value.cursor));
  },
  (effect, engine) =>
    effect.pipe(
      engine.syncGate.withPermits(1),
      Effect.orElseSucceed(() => null),
    ),
);

const syncWorkspace = (engine: Engine, workspaceId: string, maintenance?: "poll" | "repair") =>
  Effect.asVoid(pull(engine, workspaceId, maintenance));

export const Sync = { pull, syncWorkspace, invalidateAccess, invalidateWorkspace } as const;
