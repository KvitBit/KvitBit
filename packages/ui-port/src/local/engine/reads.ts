/** Warm reads use committed rows. Only misses and explicit validation wait for HTTP. */
import { PAGE_LIMIT_DEFAULT } from "@kvitbit/api-contract";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Rec from "effect/Record";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";

import { UiError } from "../../api/errors";
import { CachePlanner } from "../cache";
import { baseKey, editBase } from "../editBase";
import type { ScopeStorage } from "../ports";
import { type ProjectedPages, projectList, projectPages } from "../projection";
import { LocalQuery } from "../query";
import {
  type CachedCollection,
  type CachedList,
  databaseName,
  type Intent,
  type StorageScope,
} from "../schema";
import { type GettableCollection, INTENT_SPECS } from "../specs";
import type { GetRequest, Got, Listed, ListRequest, ReadSource } from "../store";
import { decodeList, decodeRecord } from "./codecs";
import { type Engine, EngineContext } from "./context";
import { listSummaryOf } from "./delta";
import { Sync } from "./sync";
import { Tracking } from "./tracking";

const { cacheStorage, publish } = EngineContext;

/** Failures that mean "the server could not answer", so the cache may stand in. */
const isUnreachable = (error: UiError): boolean => {
  switch (error._tag) {
    case "Offline":
    case "Timeout":
    case "Unavailable":
    case "RateLimited":
      return true;
    case "Unexpected":
      return error.status === null || error.status >= 500;
    default:
      return false;
  }
};

const decodeFailure = () => UiError.unexpected();

/** Intents whose confirmed reply lands in `collection` (the pending overlay). */
const pendingOf = (storage: Option.Option<ScopeStorage>, matches: (intent: Intent) => boolean) =>
  Option.match(storage, {
    onNone: () => Effect.succeed<ReadonlyArray<Intent>>([]),
    onSome: (open) =>
      open.readOutbox.pipe(
        Effect.map((rows) => Arr.filter(rows, matches)),
        Effect.orElseSucceed((): ReadonlyArray<Intent> => []),
      ),
  });

const inCollection = (collection: CachedCollection) => (intent: Intent) =>
  INTENT_SPECS[intent.kind].collection === collection;

interface ReadContext {
  readonly owner: Option.Option<StorageScope>;
  readonly generation: number;
  readonly epoch: number;
  readonly opened: Opened;
}

// Bind the request and its background refresh to the session that began the read,
// even when the cache is inaccessible and only the server can answer.
const scopeStorage = Effect.fn("LocalEngine.scopeStorage")(function* (
  engine: Engine,
  workspaceId: string,
) {
  const generation = yield* Ref.get(engine.push.sessionGeneration);
  const epoch = yield* Tracking.epoch(engine);
  const owner = yield* EngineContext.requestScope(engine, workspaceId);
  const read: ReadContext = { owner, epoch, generation, opened: Option.none() };
  if (Option.isNone(owner) || (yield* Tracking.access(engine, owner.value)) !== "allowed")
    return read;
  yield* Tracking.track(engine, workspaceId);
  const storage = yield* Effect.option(cacheStorage(engine, owner.value));
  return { ...read, opened: Option.map(storage, (open) => [owner.value, open] as const) };
});

/** The checkpoint cursor before a read, so a feed page that lands meanwhile wins (staleness). */
const cursorBefore = (opened: Option.Option<readonly [StorageScope, ScopeStorage]>) =>
  Option.match(opened, {
    onNone: () => Effect.succeed<string | null>(null),
    onSome: ([, storage]) =>
      storage.readCheckpoint.pipe(
        Effect.map((checkpoint) =>
          checkpoint.pipe(
            Option.map((c) => c.cursor),
            Option.getOrNull,
          ),
        ),
        Effect.orElseSucceed((): string | null => null),
      ),
  });

type Opened = Option.Option<readonly [StorageScope, ScopeStorage]>;

const refresh = Effect.fn("LocalEngine.refresh")(function* (
  engine: Engine,
  opened: Opened,
  key: string,
  read: Effect.Effect<unknown, UiError>,
) {
  if (Option.isNone(opened)) return;
  const id = `${databaseName(opened.value[0])}/${key}`;
  const start = yield* Ref.modify(engine.refreshing, (keys) =>
    keys.has(id) ? [false, keys] : [true, new Set([...keys, id])],
  );
  if (!start) return;
  const release = Ref.update(engine.refreshing, (keys) => {
    const next = new Set(keys);
    next.delete(id);
    return next;
  });
  yield* Effect.forkIn(read.pipe(Effect.ignore, Effect.ensuring(release)), engine.fibers);
});

const localList = Effect.fn("LocalEngine.localList")(
  function* <C extends CachedCollection>(
    engine: Engine,
    request: ListRequest<C>,
    opened: Opened,
    key: string,
    hasCreates: boolean,
  ) {
    if (Option.isNone(opened) || (request.localOffset ?? 0) > 0) return Option.none();
    const storage = opened.value[1];
    const exact = yield* storage.readList(request.collection, key);
    if (Option.isSome(exact)) return exact;
    const canonical = CachePlanner.listKey(CachePlanner.defaultQuery(request.collection));
    if (key === canonical) return Option.none();
    const page = yield* storage.readList(request.collection, canonical);
    const now = yield* engine.clock.now;
    const allowStaleCreateContinuity = hasCreates && isUnfilteredFirstPage(request);
    const usable = Option.filter(
      page,
      (list) => CachePlanner.isListFresh(list, now) || allowStaleCreateContinuity,
    );
    return Option.flatMap(usable, (list) =>
      Option.map(projectList(request.collection, request.query, list), (body) => ({
        ...list,
        body,
        stale:
          list.stale !== false ||
          Arr.some(
            Rec.toEntries<string, unknown>({ ...request.query }),
            ([field, value]) => field !== "limit" && value !== undefined,
          ),
        tag: list.tag,
      })),
    );
  },
  (effect) => effect.pipe(Effect.orElseSucceed(() => Option.none<CachedList>())),
);

interface ListAnswer {
  readonly stale?: boolean;
  readonly body: Schema.Json;
  readonly nextLocalOffset?: number;
  readonly source: ReadSource;
}

const localProjection = Effect.fn("LocalEngine.localProjection")(function* <
  C extends CachedCollection,
>(engine: Engine, request: ListRequest<C>, opened: Opened) {
  if (
    Option.isNone(opened) ||
    request.policy === "serverOnly" ||
    ("cursor" in request.query &&
      request.query.cursor !== undefined &&
      request.query.cursor !== null)
  )
    return Option.none();
  const [scope, storage] = opened.value;
  const chain = yield* LocalQuery.readCachedCollection(storage, request.collection);
  const now = yield* engine.clock.now;
  const version = Arr.map(
    chain.pages,
    (page) =>
      `${page.key}@${page.storedAt}:${page.tag ?? ""}:${page.stale === false ? "fresh" : "stale"}`,
  );
  const cacheKey = Arr.join([databaseName(scope), request.collection, ...version], "|");
  return projectPages(engine.queryIndexes, request.collection, request.query, chain.pages, {
    complete: chain.complete,
    offset: request.localOffset ?? 0,
    localAll: request.localAll ?? false,
    cacheKey,
    now,
  });
});

const readRemote = <A>(engine: Engine, read: ReadContext, request: Effect.Effect<A, UiError>) =>
  Effect.result(
    Option.isNone(read.owner) ? request : Sync.request(engine, read.owner.value, request, read),
  );

const fetchList = Effect.fn("LocalEngine.fetchList")(function* <C extends CachedCollection>(
  engine: Engine,
  request: ListRequest<C>,
  read: ReadContext,
): Effect.fn.Return<ListAnswer, UiError> {
  const { opened } = read;
  const key = listKeyOf(request);
  const hasCreates = yield* hasRecentCreates(engine, opened, request.collection);
  const exact = yield* localList(engine, request, opened, key, hasCreates);
  const now = yield* engine.clock.now;
  const { cached, fresh } = availablePage(exact, now, hasCreates);
  const projected = yield* maybeLocalProjection(engine, request, opened, fresh);
  if ((request.localOffset ?? 0) > 0) return yield* continuation(projected);
  if ((request.policy ?? "cacheFirst") === "cacheFirst") {
    const served = yield* serveCachedList(engine, request, read, key, cached, fresh, projected);
    if (Option.isSome(served)) return served.value;
  }
  const tag = requestTag(cached, fresh, key);
  return yield* requestList(engine, request, read, key, cached, tag, projected);
});

const hasRecentCreates = Effect.fn("LocalEngine.hasRecentCreates")(function* (
  engine: Engine,
  opened: Opened,
  collection: CachedCollection,
) {
  if (Option.isNone(opened)) return false;
  const bucket = (yield* Ref.get(engine.recentCreates)).get(
    EngineContext.createBucketKey(opened.value[0], collection),
  );
  return (bucket?.size ?? 0) > 0;
});

const maybeLocalProjection = <C extends CachedCollection>(
  engine: Engine,
  request: ListRequest<C>,
  opened: Opened,
  fresh: boolean,
): Effect.Effect<Option.Option<ProjectedPages>> =>
  request.localAll === true || request.localOffset !== undefined || !fresh
    ? localProjection(engine, request, opened)
    : Effect.succeed(Option.none<ProjectedPages>());

const serveCachedList = Effect.fn("LocalEngine.serveCachedList")(function* <
  C extends CachedCollection,
>(
  engine: Engine,
  request: ListRequest<C>,
  read: ReadContext,
  key: string,
  cached: Option.Option<CachedList>,
  fresh: boolean,
  projected: Option.Option<ProjectedPages>,
): Effect.fn.Return<Option.Option<ListAnswer>> {
  if (Option.isSome(projected)) return Option.some({ ...projected.value, source: "cache" });
  if (Option.isNone(cached)) return Option.none();
  if (!fresh) {
    yield* refresh(
      engine,
      read.opened,
      `${request.collection}/list/${key}`,
      fetchList(engine, { ...request, policy: "networkFirst" }, read),
    );
  }
  return Option.some({ body: cached.value.body, source: "cache", stale: !fresh });
});

// Stale pages can show known records but cannot prove a query has no matches.
// A freshly confirmed create still provides a known record even when the prior page was empty.
const availablePage = (exact: Option.Option<CachedList>, now: number, hasCreates: boolean) => {
  const fresh = Option.exists(exact, (list) => CachePlanner.isListFresh(list, now));
  return {
    fresh,
    cached: Option.filter(exact, (list) => fresh || list.ids.length > 0 || hasCreates),
  };
};

const continuation = (
  projected: Option.Option<ProjectedPages>,
): Effect.Effect<ListAnswer, UiError> =>
  Option.isSome(projected)
    ? Effect.succeed({ ...projected.value, source: "cache" })
    : Effect.fail(UiError.offline);

const requestTag = (cached: Option.Option<CachedList>, fresh: boolean, key: string) =>
  fresh && Option.isSome(cached) && cached.value.key === key && cached.value.derived !== true
    ? cached.value.tag
    : null;

const listKeyOf = <C extends CachedCollection>(request: ListRequest<C>) =>
  request.collection === "priceListItems"
    ? CachePlanner.listKey(request.query)
    : CachePlanner.listKey({
        ...request.query,
        limit: ("limit" in request.query ? request.query.limit : undefined) ?? PAGE_LIMIT_DEFAULT,
      });

const requestList = <C extends CachedCollection>(
  engine: Engine,
  request: ListRequest<C>,
  read: ReadContext,
  key: string,
  cached: Option.Option<CachedList>,
  tag: string | null,
  projected: Option.Option<ProjectedPages>,
): Effect.Effect<ListAnswer, UiError> =>
  Effect.gen(function* () {
    const { opened } = read;
    const readAt = yield* cursorBefore(opened);
    const reply = yield* readRemote(
      engine,
      read,
      engine.remote.list(request.workspaceId, request.collection, request.query, tag),
    );
    if (reply._tag === "Failure") {
      if (
        request.policy !== "serverOnly" &&
        Option.isSome(projected) &&
        isUnreachable(reply.failure)
      ) {
        return { ...projected.value, source: "cache" };
      }
      if (
        request.policy !== "serverOnly" &&
        Option.isSome(cached) &&
        isUnreachable(reply.failure)
      ) {
        const now = yield* engine.clock.now;
        return {
          body: cached.value.body,
          source: "cache",
          stale: !CachePlanner.isListFresh(cached.value, now),
        };
      }
      return yield* Effect.fail(reply.failure);
    }
    if (reply.success._tag === "NotModified") {
      return Option.isSome(cached)
        ? { body: cached.value.body, source: "notModified" }
        : yield* Effect.fail(UiError.unexpected(304));
    }
    if (Option.isSome(opened) && readAt !== null) {
      const [scope, storage] = opened.value;
      const now = yield* engine.clock.now;
      const plan = CachePlanner.planList(request.collection, key, reply.success, now);
      yield* EngineContext.pruneCreates(engine, scope, request.collection, reply.success.ids);
      yield* storage
        .commitCache(CachePlanner.readAt(plan, readAt))
        .pipe(
          Effect.andThen(
            Effect.when(
              publish(engine, { _tag: "Cache", scope, collections: [request.collection] }),
              Effect.succeed(Option.isSome(cached)),
            ),
          ),
          Effect.ignore,
        );
    }
    return { body: reply.success.body, source: "server" };
  });

const JsonArray = Schema.decodeUnknownOption(Schema.Array(Schema.Json));
const JsonPage = Schema.decodeUnknownOption(
  Schema.Struct({ items: Schema.Array(Schema.Json), nextCursor: Schema.NullOr(Schema.String) }),
);

const idOfItem = (item: Schema.Json): string | null =>
  Predicate.isReadonlyObject(item) && Predicate.isString(Reflect.get(item, "id"))
    ? String(Reflect.get(item, "id"))
    : null;

const isUnfilteredFirstPage = <C extends CachedCollection>(request: ListRequest<C>): boolean => {
  if ((request.localOffset ?? 0) > 0) return false;
  for (const [field, value] of Rec.toEntries<string, unknown>({ ...request.query })) {
    if (field !== "limit" && value !== undefined) return false;
  }
  return true;
};

/**
 * Keeps freshly confirmed creates visible in cached list reads until the refreshed server list
 * includes their permanent id (ADR-0018 Decision 2 create-to-list continuity).
 */
const mergeRecentCreates = Effect.fn("LocalEngine.mergeRecentCreates")(function* <
  C extends CachedCollection,
>(engine: Engine, request: ListRequest<C>, opened: Opened, answer: ListAnswer) {
  if (Option.isNone(opened) || answer.source !== "cache" || !isUnfilteredFirstPage(request)) {
    return answer.body;
  }
  const [scope, storage] = opened.value;
  const bucket = (yield* Ref.get(engine.recentCreates)).get(
    EngineContext.createBucketKey(scope, request.collection),
  );
  if (bucket === undefined || bucket.size === 0) return answer.body;
  const existing =
    request.collection === "priceListItems"
      ? Option.map(JsonArray(answer.body), (items) => ({ items, nextCursor: null }))
      : JsonPage(answer.body);
  if (Option.isNone(existing)) return answer.body;
  const present = new Set(
    Arr.getSomes(Arr.map(existing.value.items, (item) => Option.fromNullishOr(idOfItem(item)))),
  );
  const missingIds = Arr.filter([...bucket], (id) => !present.has(id));
  if (missingIds.length === 0) return answer.body;
  const added: Array<Schema.Json> = [];
  for (const id of missingIds) {
    const cached = yield* storage
      .readRecord(request.collection, id)
      .pipe(Effect.orElseSucceed(() => Option.none()));
    if (Option.isNone(cached)) continue;
    const item = listSummaryOf(cached.value);
    if (item !== undefined) added.push(item);
  }
  if (added.length === 0) return answer.body;
  const merged = [...added, ...existing.value.items];
  return request.collection === "priceListItems"
    ? merged
    : { items: merged, nextCursor: existing.value.nextCursor ?? null };
});

const listThrough = <C extends CachedCollection>(
  engine: Engine,
  request: ListRequest<C>,
): Effect.Effect<Listed<C>, UiError> =>
  Effect.gen(function* () {
    const read = yield* scopeStorage(engine, request.workspaceId);
    const storage = Option.map(read.opened, ([, open]) => open);
    // Outbox before cache (ADR-0018 OverlayMonotone): prevents observing an absent intent with pre-mutation cache.
    const pending = yield* pendingOf(storage, inCollection(request.collection));
    const answer = yield* fetchList(engine, request, read);
    const body = yield* mergeRecentCreates(engine, request, read.opened, answer);
    const value = yield* decodeList[request.collection](body).pipe(Effect.mapError(decodeFailure));
    const listed = { value, source: answer.source, pending, stale: answer.stale === true };
    return answer.nextLocalOffset === undefined
      ? listed
      : { ...listed, nextLocalOffset: answer.nextLocalOffset };
  });

interface RecordAnswer {
  readonly body: Schema.Json;
  readonly source: ReadSource;
}

const commitRecord = (
  engine: Engine,
  opened: Option.Option<readonly [StorageScope, ScopeStorage]>,
  collection: GettableCollection,
  id: string,
  found: { readonly revision: number; readonly body: Schema.Json } | null,
  readAt: string | null,
  notify: boolean,
) =>
  Option.match(opened, {
    onNone: () => Effect.void,
    onSome: ([scope, storage]) =>
      Effect.flatMap(engine.clock.now, (now) =>
        storage.commitCache(
          found === null
            ? CachePlanner.planRemove(collection, id)
            : CachePlanner.readAt(
                CachePlanner.planRecord(collection, id, found.revision, found.body, now),
                readAt,
              ),
        ),
      ).pipe(
        Effect.andThen(
          Effect.when(
            publish(engine, { _tag: "Cache", scope, collections: [collection] }),
            Effect.succeed(notify && readAt !== null),
          ),
        ),
        Effect.ignore,
      ),
  });

const fetchRecord = <C extends GettableCollection>(
  engine: Engine,
  request: GetRequest<C>,
  read: ReadContext,
): Effect.Effect<RecordAnswer, UiError> =>
  Effect.gen(function* () {
    const { opened } = read;
    const cached = yield* Option.match(opened, {
      onNone: () => Effect.succeedNone,
      onSome: ([, storage]) =>
        storage.readRecord(request.collection, request.id).pipe(
          Effect.map(Option.filter((record) => record.raced !== true)),
          Effect.orElseSucceed(() => Option.none()),
        ),
    });
    if (Option.isSome(cached) && (request.policy ?? "cacheFirst") === "cacheFirst") {
      if (cached.value.stale)
        yield* refresh(
          engine,
          opened,
          `${request.collection}/get/${request.id}`,
          fetchRecord(engine, { ...request, policy: "networkFirst" }, read),
        );
      return { body: cached.value.body, source: "cache" };
    }
    const readAt = yield* cursorBefore(opened);
    const reply = yield* readRemote(
      engine,
      read,
      engine.remote.get(request.workspaceId, request.collection, request.id),
    );
    if (reply._tag === "Failure") {
      if (
        request.policy !== "serverOnly" &&
        Option.isSome(cached) &&
        isUnreachable(reply.failure)
      ) {
        return { body: cached.value.body, source: "cache" };
      }
      return yield* Effect.fail(reply.failure);
    }
    if (reply.success._tag === "Gone") {
      if (Option.isSome(cached))
        yield* commitRecord(engine, opened, request.collection, request.id, null, readAt, true);
      return yield* Effect.fail(reply.success.error);
    }
    // Without a checkpoint there is no way to distinguish a late reply from a new
    // session after a wipe. Only anchored foreground reads may populate storage.
    if (readAt !== null)
      yield* commitRecord(
        engine,
        opened,
        request.collection,
        request.id,
        reply.success,
        readAt,
        Option.isSome(cached),
      );
    return { body: reply.success.body, source: "server" };
  });

const targets = (collection: CachedCollection, id: string) => (intent: Intent) =>
  inCollection(collection)(intent) && intent.target?._tag === "Server" && intent.target.id === id;

// Keep recent editor starts in this tab only. A feed refresh may replace the cached
// record before Save. Eviction falls back to explicit review with unknown history.
const rememberStart = Effect.fn("LocalEngine.rememberStart")(function* (
  engine: Engine,
  read: ReadContext,
  request: GetRequest<GettableCollection>,
  revision: number,
  body: Schema.Json,
) {
  if (
    Option.isNone(read.opened) ||
    (request.collection !== "contacts" && request.collection !== "documents")
  )
    return;
  const [scope] = read.opened.value;
  const key = baseKey(scope)(request.collection, request.id, revision);
  const kind = request.collection === "contacts" ? "contacts.update" : "documents.editDraft";
  if (
    (yield* Tracking.access(engine, scope)) !== "allowed" ||
    (yield* Ref.get(engine.session)).paused ||
    read.generation !== (yield* Ref.get(engine.push.sessionGeneration))
  )
    return;
  yield* Ref.update(engine.push.editBases, (bases) => {
    const next = new Map(bases);
    next.set(key, editBase(kind)(body));
    if (next.size > 16) next.delete(next.keys().next().value ?? "");
    return next;
  });
});

const getThrough = <C extends GettableCollection>(
  engine: Engine,
  request: GetRequest<C>,
): Effect.Effect<Got<C>, UiError> =>
  Effect.gen(function* () {
    const read = yield* scopeStorage(engine, request.workspaceId);
    const storage = Option.map(read.opened, ([, open]) => open);
    // Outbox before cache (ADR-0018 OverlayMonotone): pairs with atomic settle to eliminate B -> A -> B.
    const pending = yield* pendingOf(storage, targets(request.collection, request.id));
    const answer = yield* fetchRecord(engine, request, read);
    const value = yield* decodeRecord[request.collection](answer.body).pipe(
      Effect.mapError(decodeFailure),
    );
    yield* rememberStart(engine, read, request, value.revision, answer.body);
    return { value, source: answer.source, pending };
  });

export const Reads = { isUnreachable, listThrough, getThrough } as const;
