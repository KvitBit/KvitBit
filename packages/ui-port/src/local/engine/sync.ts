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

import type { UiError } from "../../api/errors";
import { CachePlanner } from "../cache";
import { OutboxReducer } from "../outbox";
import type { ChangesReply, ScopeStorage } from "../ports";
import { type CachedCollection, databaseName, type StorageScope } from "../schema";
import { Backfill } from "./backfill";
import { isGettable } from "./codecs";
import { type Engine, EngineContext } from "./context";
import { Revoke } from "./revoke";
import { Tracking } from "./tracking";

const { cacheStorage, publish, workspaceScope } = EngineContext;

const FEED_PAGE_LIMIT = 100;
/** Pages per sync run, so one sync never monopolises the connection. */
const MAX_FEED_PAGES = 50;

type FeedPage = Extract<ChangesReply, { _tag: "Page" }>;

type Workspace = StorageScope & { readonly _tag: "Workspace" };

/** A denial can arrive inside a send. Preserve its row until the drainer has settled it. */
const blockWorkspace = Effect.fn("LocalEngine.blockWorkspace")(function* (
  engine: Engine,
  scope: Workspace,
  preserve?: "InFlight",
) {
  if (!(yield* Tracking.pending(engine, scope))) return false;
  const opened = yield* EngineContext.openListed(engine, scope);
  if (Option.isSome(opened)) {
    const storage = opened.value;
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
    if (preserve !== undefined && inFlight) return true;
  }
  // Only a successful cleanup or a confirmed absent database releases the quarantine.
  yield* Tracking.clearPending(engine, scope);
  return false;
});

const finishCleanup = (engine: Engine, scope: Workspace, wait: boolean) => {
  const clean = EngineContext.withAdmission(engine, [scope], blockWorkspace(engine, scope));
  return (
    engine.coordination.locksAvailable
      ? engine.coordination.withLock(databaseName(scope), { wait }, clean)
      : Effect.asVoid(clean)
  ).pipe(Effect.ignore);
};

const retryCleanup = Effect.fn("LocalEngine.retryCleanup")(function* (
  engine: Engine,
  scope: StorageScope,
) {
  if (scope._tag === "Workspace" && (yield* Tracking.pending(engine, scope))) {
    yield* finishCleanup(engine, scope, false);
  }
});

const retryPending = Effect.fn("LocalEngine.retryPending")(function* (engine: Engine) {
  const scopes = yield* Revoke.originScopes(engine);
  for (const scope of scopes) yield* retryCleanup(engine, scope);
});

const invalidateWorkspace = Effect.fn("LocalEngine.invalidateWorkspace")(
  function* (engine: Engine, scope: StorageScope, epoch: number) {
    if (scope._tag !== "Workspace") return;
    const user = yield* EngineContext.storedUser(engine);
    if (!Option.contains(user, scope.userId)) return;
    // A peer may have repopulated storage since an earlier denial in this tab.
    const previous = (yield* Ref.get(engine.push.revoked)).get(scope.workspaceId);
    if (previous !== undefined && previous >= epoch) return yield* retryCleanup(engine, scope);
    yield* Tracking.revoke(engine, scope.workspaceId, epoch);
    yield* EngineContext.report(engine, scope.workspaceId, "denied");
    const database = databaseName(scope);
    yield* Tracking.markPending(engine, scope);
    const pending = yield* EngineContext.withAdmission(
      engine,
      [scope],
      blockWorkspace(engine, scope, "InFlight"),
    ).pipe(Effect.orElseSucceed(() => false));
    if (pending) {
      const finish = finishCleanup(engine, scope, true);
      yield* finish.pipe(
        Effect.interruptible,
        Effect.forkIn(engine.fibers, { startImmediately: true }),
      );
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

interface Boundary {
  readonly generation: number;
  readonly epoch: number;
}

export interface Dispatch extends Boundary {
  readonly scope: StorageScope;
  readonly started: { readonly userId: string; readonly epoch: number } | null;
  readonly origin: number;
}

const dispatch = Effect.fn("LocalEngine.dispatch")(function* (
  engine: Engine,
  scope: StorageScope,
  boundary?: Boundary,
) {
  const generation = boundary?.generation ?? (yield* Ref.get(engine.push.sessionGeneration));
  const epoch = boundary?.epoch ?? (yield* Tracking.epoch(engine));
  const started = yield* Revoke.resumed(engine);
  const origin = yield* Revoke.originEpoch(engine);
  return { scope, generation, epoch, started, origin: Math.max(epoch, origin) };
});

// A peer can finish sign-in before sending its notice. Receiving that notice
// during HTTP does not replace the session already observed at dispatch.
const stillCurrent = Effect.fn("LocalEngine.stillCurrent")(function* (
  engine: Engine,
  sent: Dispatch,
) {
  const {
    scope: { userId },
    started,
  } = sent;
  const state = yield* Ref.get(engine.session);
  if (state._tag !== "Active" || state.userId !== userId || state.paused) return false;
  if ((started?.userId ?? userId) !== userId) return false;
  const current = yield* Revoke.resumed(engine);
  if (
    current !== null &&
    (current.userId !== userId || current.epoch > (started?.epoch ?? sent.epoch))
  )
    return false;
  if (sent.generation === (yield* Ref.get(engine.push.sessionGeneration))) return true;
  return started !== null && started.epoch > sent.epoch && current?.epoch === started.epoch;
});

const deny = Effect.fn("LocalEngine.deny")(
  function* (engine: Engine, sent: Dispatch, reason: "Unauthorized" | "AccessLost") {
    if (!(yield* stillCurrent(engine, sent))) return;
    if (reason === "Unauthorized") return yield* Revoke.sessionLost(engine);
    yield* invalidateWorkspace(engine, sent.scope, sent.origin);
  },
  (effect) => Effect.uninterruptible(effect),
);

const invalidateAccess = Effect.fn("LocalEngine.invalidateAccess")(function* (
  engine: Engine,
  sent: Dispatch,
  error: UiError,
) {
  if (error._tag === "Unauthorized") return yield* deny(engine, sent, "Unauthorized");
  if (error._tag === "NotFound" && error.entity === "Workspace")
    yield* deny(engine, sent, "AccessLost");
});

// Bind every read, including feed pages and bootstrap refetches, before starting HTTP.
const request = Effect.fn("LocalEngine.request")(function* <A>(
  engine: Engine,
  scope: StorageScope,
  remote: Effect.Effect<A, UiError>,
  boundary?: Boundary,
) {
  const sent = yield* dispatch(engine, scope, boundary);
  return yield* remote.pipe(
    Effect.tapError((error) =>
      engine.activation.withPermits(1)(
        error._tag === "Forbidden"
          ? deny(engine, sent, "AccessLost")
          : invalidateAccess(engine, sent, error),
      ),
    ),
  );
});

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
    const key = `${databaseName(scope)}/${collection}/get/${ref.id}`;
    const claimed = yield* Ref.modify(engine.refreshing, (keys) =>
      keys.has(key) ? [false, keys] : [true, new Set([...keys, key])],
    );
    if (!claimed) return;
    const release = Ref.update(engine.refreshing, (keys) => {
      const next = new Set(keys);
      next.delete(key);
      return next;
    });
    yield* Effect.gen(function* () {
      const checkpoint = yield* storage.readCheckpoint;
      const readAt = checkpoint.pipe(
        Option.map((c) => c.cursor),
        Option.getOrNull,
      );
      const reply = yield* request(
        engine,
        scope,
        engine.remote.get(scope.workspaceId, collection, ref.id),
      );
      const now = yield* engine.clock.now;
      const plan =
        reply._tag === "Gone"
          ? CachePlanner.planRemove(collection, ref.id)
          : CachePlanner.readAt(
              CachePlanner.planRecord(collection, ref.id, reply.revision, reply.body, now),
              readAt,
            );
      yield* storage.commitCache(plan);
    }).pipe(Effect.ensuring(release));
  },
  (effect) => Effect.ignore(effect),
);

const collectionsOf = (
  changes: FeedPage["changes"],
  op: "upsert" | "delete",
): ReadonlyArray<CachedCollection> =>
  Arr.dedupe(
    Arr.map(
      Arr.filter(changes, (change) => change.op === op),
      (change) => change.collection,
    ),
  );

// Deletions are complete at commit time and wake subscribers before any slow refetch;
// upserts publish only after refetches commit so cached detail reads do not flash stale.
const applyPage = Effect.fn("LocalEngine.applyPage")(function* (
  engine: Engine,
  scope: StorageScope & { readonly _tag: "Workspace" },
  storage: ScopeStorage,
  page: FeedPage,
  after: string,
) {
  const now = yield* engine.clock.now;
  yield* storage.commitCache(CachePlanner.planChanges(page, after, now));
  if (page.changes.length === 0) {
    return yield* publish(engine, { _tag: "Cache", scope, collections: [] });
  }
  yield* EngineContext.report(engine, scope.workspaceId, "incomplete");
  const deleted = collectionsOf(page.changes, "delete");
  if (deleted.length > 0) yield* publish(engine, { _tag: "Cache", scope, collections: deleted });
  const upserted = collectionsOf(page.changes, "upsert");
  if (upserted.length === 0) return;
  const refs = CachePlanner.upsertedRefs(page);
  // Ensuring publish wakes subscribers even if interruption cuts a refetch short.
  yield* Effect.forEach(refs, (ref) => refetch(engine, scope, storage, ref), {
    concurrency: 4,
    discard: true,
  }).pipe(Effect.ensuring(publish(engine, { _tag: "Cache", scope, collections: upserted })));
});

const continueBackfill = Effect.fn("LocalEngine.continueBackfill")(function* (
  job: Backfill,
  head: string,
) {
  while (yield* Ref.get(job.engine.push.foreground)) {
    yield* Effect.sleep("50 millis");
    if (!(yield* Backfill.current(job))) return;
    if (!(yield* job.engine.coordination.online))
      return yield* EngineContext.report(job.engine, job.scope.workspaceId, "interrupted");
    const checkpoint = yield* job.storage.readCheckpoint.pipe(
      Effect.orElseSucceed(() => Option.none()),
    );
    if (!Option.exists(checkpoint, (value) => value.cursor === head)) return;
    if (!(yield* Backfill.batch(job, head))) return;
  }
});

const repair = Effect.fn("LocalEngine.repair")(function* (
  engine: Engine,
  scope: Workspace,
  storage: ScopeStorage,
  head: string,
) {
  const generation = yield* Ref.get(engine.push.sessionGeneration);
  const key = `${databaseName(scope)}/backfill/${generation}/${head}`;
  const start = yield* Ref.modify(engine.refreshing, (keys) =>
    keys.has(key) ? [false, keys] : [true, new Set([...keys, key])],
  );
  if (!start) return;
  const release = Ref.update(engine.refreshing, (keys) => {
    const next = new Set(keys);
    next.delete(key);
    return next;
  });
  const job: Backfill = {
    engine,
    scope,
    storage,
    generation,
    request: (remote) => request(engine, scope, remote),
  };
  const more = yield* Backfill.batch(job, head).pipe(Effect.onInterrupt(() => release));
  if (!more) return yield* release;
  yield* Effect.forkIn(continueBackfill(job, head).pipe(Effect.ensuring(release)), engine.fibers);
});

/**
 * Drops the cache, takes the head cursor, then reads full lists (read-sync contract item 2:
 * the starting cursor is taken before the list reads, so no change in between is missed).
 */
const rehydrate = Effect.fn("LocalEngine.rehydrate")(function* (
  engine: Engine,
  scope: StorageScope & { readonly _tag: "Workspace" },
  storage: ScopeStorage,
) {
  yield* EngineContext.report(engine, scope.workspaceId, "incomplete");
  yield* storage.wipeCache;
  const head = yield* request(
    engine,
    scope,
    engine.remote.changes(scope.workspaceId, null, 0, null),
  );
  if (head._tag !== "Page") return;
  const now = yield* engine.clock.now;
  yield* storage.commitCache(CachePlanner.planCheckpoint(head.nextCursor, null, now, head.viewTag));
  yield* repair(engine, scope, storage, head.nextCursor);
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
    const reply = yield* request(
      engine,
      scope,
      engine.remote.changes(scope.workspaceId, cursor, FEED_PAGE_LIMIT, tag),
    );
    if (reply._tag === "NotModified") return;
    if (reply._tag === "CursorMismatch") return yield* rehydrate(engine, scope, storage);
    yield* applyPage(engine, scope, storage, reply, cursor);
    if (!reply.hasMore) return;
  }
  // More pages remain. Push must retry even if no further nudge arrives.
  return false as const;
});

/** Failed redactions quarantine saved views and lookups without touching the outbox. */
const evictSnapshots = Effect.fn("LocalEngine.evictSnapshots")(
  function* (
    engine: Engine,
    sent: Dispatch,
    storage: ScopeStorage,
    reason: "quota" | "interrupted",
  ) {
    const { scope } = sent;
    // Activation can supersede the dispatch while retaining the same user's
    // database. Only the warning belongs to the old dispatch, not the cleanup.
    if (scope._tag !== "Workspace") return yield* storage.wipeCache;
    if (yield* stillCurrent(engine, sent))
      yield* EngineContext.report(engine, scope.workspaceId, reason);
    const wiped = yield* Effect.isSuccess(storage.wipeCache);
    // Serialize a new marker with the retry's wipe and removal. A prior retry
    // must not clear a marker for data written after its wipe.
    const mark = Tracking.markRedaction(engine, scope);
    const shared =
      wiped ||
      (yield* EngineContext.withAdmission(engine, [scope], mark).pipe(
        Effect.catch((error) =>
          Effect.logDebug("Redaction marker admission failed; marking directly", error).pipe(
            Effect.andThen(mark),
          ),
        ),
      ));
    if (yield* stillCurrent(engine, sent))
      yield* EngineContext.report(engine, scope.workspaceId, reason);
    yield* publish(
      engine,
      { _tag: "Cache", scope, collections: [] },
      shared ? reason : "quarantine",
    );
  },
  (effect) => Effect.uninterruptible(effect),
);

const retryRedaction = Effect.fn("LocalEngine.retryRedaction")(function* (
  engine: Engine,
  scope: StorageScope,
  storage: ScopeStorage,
) {
  const pending = yield* Tracking.redaction(engine, scope);
  if (!Option.contains(pending, true)) return;
  yield* EngineContext.withAdmission(
    engine,
    [scope],
    Effect.gen(function* () {
      const current = yield* Tracking.redaction(engine, scope);
      if (!Option.contains(current, true)) return;
      yield* storage.wipeCache;
      yield* Tracking.clearRedaction(engine, scope);
    }),
  );
  yield* publish(engine, { _tag: "Cache", scope, collections: [] }, "interrupted");
});

/** Calls `navigator.storage.persist()` once, after the first successful sync (invariant 4). */
const persistOnce = (engine: Engine) =>
  engine.persisted.pipe(
    Ref.getAndSet(true),
    Effect.flatMap((done) => (done ? Effect.void : engine.persistence.persist)),
  );

/** Only a completed pull with a committed cursor can anchor a push subscription. */
const pull = Effect.fn("LocalEngine.pull")(
  function* (engine: Engine, workspaceId: string, maintenance?: "poll" | "repair") {
    const scope = yield* scopeForPull(engine, workspaceId);
    if (scope === null) return null;
    const storage = yield* cacheStorage(engine, scope);
    yield* retryRedaction(engine, scope, storage);
    const anchored = maintenance === "repair" ? yield* storage.readCheckpoint : Option.none();
    if (Option.isNone(anchored)) {
      const completed = yield* followFeed(engine, scope, storage);
      if (completed === false) return null;
    }
    if (maintenance !== undefined) {
      const current = yield* storage.readCheckpoint;
      if (Option.isSome(current)) yield* repair(engine, scope, storage, current.value.cursor);
    }
    yield* persistOnce(engine);
    const checkpoint = yield* storage.readCheckpoint;
    return checkpoint.pipe(
      Option.map((value) => value.cursor),
      Option.getOrNull,
    );
  },
  (effect, engine, workspaceId, _maintenance?: "poll" | "repair") =>
    effect.pipe(
      Effect.tapError((error) =>
        EngineContext.report(engine, workspaceId, Backfill.failure(error)),
      ),
      engine.syncGate.withPermits(1),
      Effect.orElseSucceed(() => null),
    ),
);

const scopeForPull = Effect.fn("LocalEngine.scopeForPull")(function* (
  engine: Engine,
  workspaceId: string,
) {
  const user = yield* EngineContext.storedUser(engine);
  if (Option.isNone(user)) return null;
  yield* retryCleanup(engine, { _tag: "Workspace", workspaceId, userId: user.value });
  const found = yield* workspaceScope(engine, workspaceId);
  if (Option.isNone(found) || found.value._tag !== "Workspace") return null;
  yield* Tracking.track(engine, workspaceId);
  if (!(yield* Ref.get(engine.coverage)).has(workspaceId))
    yield* EngineContext.report(engine, workspaceId, "incomplete");
  return found.value;
});

const syncWorkspace = (engine: Engine, workspaceId: string, maintenance?: "poll" | "repair") =>
  Effect.asVoid(pull(engine, workspaceId, maintenance));

export const Sync = {
  evictSnapshots,
  retryCleanup,
  retryPending,
  pull,
  syncWorkspace,
  invalidateAccess,
  request,
  dispatch,
  stillCurrent,
  deny,
} as const;
