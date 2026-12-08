/**
 * Read-through cache (ADR-0014 "Confirmed state"): ask the server first, with the collection tag
 * for lists, store what it confirms, and answer from the cache only when the server cannot be
 * reached. Without a signed-in user, reads are network-only.
 */

import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import type * as Schema from "effect/Schema";

import { UiError } from "../../api/errors";
import { CachePlanner } from "../cache";
import type { ScopeStorage } from "../ports";
import type { CachedCollection, Intent, StorageScope } from "../schema";
import { type GettableCollection, INTENT_SPECS } from "../specs";
import type { GetRequest, Got, Listed, ListRequest, ReadSource } from "../store";
import { decodeList, decodeRecord } from "./codecs";
import { type Engine, EngineContext } from "./context";

const { cacheStorage, publish, workspaceScope } = EngineContext;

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

const markActive = (engine: Engine, workspaceId: string) =>
  Ref.update(engine.active, (active) => new Set([...active, workspaceId]));

/** The scope's storage, or none when signed out or storage is unusable (reads go network-only). */
const scopeStorage = Effect.fn("LocalEngine.scopeStorage")(function* (
  engine: Engine,
  workspaceId: string,
) {
  const scope = yield* workspaceScope(engine, workspaceId);
  if (Option.isNone(scope)) return Option.none<readonly [StorageScope, ScopeStorage]>();
  yield* markActive(engine, workspaceId);
  const storage = yield* Effect.option(cacheStorage(engine, scope.value));
  return Option.map(storage, (open) => [scope.value, open] as const);
});

/** The checkpoint cursor before a read, so a feed page that lands meanwhile wins (staleness). */
const cursorBefore = (opened: Option.Option<readonly [StorageScope, ScopeStorage]>) =>
  Option.match(opened, {
    onNone: () => Effect.succeed<string | null>(null),
    onSome: ([, storage]) =>
      storage.readCheckpoint.pipe(
        Effect.map((checkpoint) => Option.getOrNull(Option.map(checkpoint, (c) => c.cursor))),
        Effect.orElseSucceed((): string | null => null),
      ),
  });

interface ListAnswer {
  readonly body: Schema.Json;
  readonly source: ReadSource;
}

const fetchList = <C extends CachedCollection>(
  engine: Engine,
  request: ListRequest<C>,
  opened: Option.Option<readonly [StorageScope, ScopeStorage]>,
): Effect.Effect<ListAnswer, UiError> =>
  Effect.gen(function* () {
    const key = CachePlanner.listKey(request.query);
    const cached = yield* Option.match(opened, {
      onNone: () => Effect.succeedNone,
      onSome: ([, storage]) =>
        storage.readList(request.collection, key).pipe(Effect.orElseSucceed(() => Option.none())),
    });
    const tag = Option.getOrNull(Option.flatMapNullishOr(cached, (list) => list.tag));
    const readAt = yield* cursorBefore(opened);
    const reply = yield* Effect.result(
      engine.remote.list(request.workspaceId, request.collection, request.query, tag),
    );
    if (reply._tag === "Failure") {
      if (Option.isSome(cached) && isUnreachable(reply.failure)) {
        return { body: cached.value.body, source: "cache" };
      }
      return yield* Effect.fail(reply.failure);
    }
    if (reply.success._tag === "NotModified") {
      return Option.isSome(cached)
        ? { body: cached.value.body, source: "notModified" }
        : yield* Effect.fail(UiError.unexpected(304));
    }
    if (Option.isSome(opened)) {
      const [scope, storage] = opened.value;
      const now = yield* engine.clock.now;
      const plan = CachePlanner.planList(request.collection, key, reply.success, now);
      yield* storage
        .commitCache(CachePlanner.readAt(plan, readAt))
        .pipe(
          Effect.andThen(
            publish(engine, { _tag: "Cache", scope, collections: [request.collection] }),
          ),
          Effect.ignore,
        );
    }
    return { body: reply.success.body, source: "server" };
  });

const listThrough = <C extends CachedCollection>(
  engine: Engine,
  request: ListRequest<C>,
): Effect.Effect<Listed<C>, UiError> =>
  Effect.gen(function* () {
    const opened = yield* scopeStorage(engine, request.workspaceId);
    const answer = yield* fetchList(engine, request, opened);
    const value = yield* decodeList[request.collection](answer.body).pipe(
      Effect.mapError(decodeFailure),
    );
    const storage = Option.map(opened, ([, open]) => open);
    const pending = yield* pendingOf(storage, inCollection(request.collection));
    return { value, source: answer.source, pending };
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
        Effect.andThen(publish(engine, { _tag: "Cache", scope, collections: [collection] })),
        Effect.ignore,
      ),
  });

const fetchRecord = <C extends GettableCollection>(
  engine: Engine,
  request: GetRequest<C>,
  opened: Option.Option<readonly [StorageScope, ScopeStorage]>,
): Effect.Effect<RecordAnswer, UiError> =>
  Effect.gen(function* () {
    const cached = yield* Option.match(opened, {
      onNone: () => Effect.succeedNone,
      onSome: ([, storage]) =>
        storage
          .readRecord(request.collection, request.id)
          .pipe(Effect.orElseSucceed(() => Option.none())),
    });
    const readAt = yield* cursorBefore(opened);
    const reply = yield* Effect.result(
      engine.remote.get(request.workspaceId, request.collection, request.id),
    );
    if (reply._tag === "Failure") {
      if (Option.isSome(cached) && isUnreachable(reply.failure)) {
        return { body: cached.value.body, source: "cache" };
      }
      return yield* Effect.fail(reply.failure);
    }
    if (reply.success._tag === "Gone") {
      yield* commitRecord(engine, opened, request.collection, request.id, null, readAt);
      return yield* Effect.fail(reply.success.error);
    }
    yield* commitRecord(engine, opened, request.collection, request.id, reply.success, readAt);
    return { body: reply.success.body, source: "server" };
  });

const targets = (id: string) => (intent: Intent) =>
  intent.target?._tag === "Server" && intent.target.id === id;

const getThrough = <C extends GettableCollection>(
  engine: Engine,
  request: GetRequest<C>,
): Effect.Effect<Got<C>, UiError> =>
  Effect.gen(function* () {
    const opened = yield* scopeStorage(engine, request.workspaceId);
    const answer = yield* fetchRecord(engine, request, opened);
    const value = yield* decodeRecord[request.collection](answer.body).pipe(
      Effect.mapError(decodeFailure),
    );
    const storage = Option.map(opened, ([, open]) => open);
    const pending = yield* pendingOf(storage, targets(request.id));
    return { value, source: answer.source, pending };
  });

export const Reads = { isUnreachable, listThrough, getThrough } as const;
