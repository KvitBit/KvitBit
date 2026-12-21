/**
 * Shared confirmed-record cache landing and unified `LocalStore.online` interception (ADR-0018).
 * Both `Drainer` (`CacheWrite`) and write-through online mutations (`LOCAL_POLICY.*.confirms`)
 * build plans through `confirmedPlan` so revision monotonicity and `readAt` fencing stay uniform.
 */

import { WorkspaceId } from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";

import { toUiError } from "../../api/errors";
import { CachePlanner, emptyPlan } from "../cache";
import type { Intercept } from "../facade";
import type { OnlineCall } from "../online";
import type { ConfirmedView, ConfirmsDescriptor } from "../policy";
import type { CachePlan, ScopeStorage } from "../ports";
import type { CachedCollection, CachedRecord, StorageScope } from "../schema";
import { encodeConfirmedView } from "./codecs";
import { type Engine, EngineContext } from "./context";
import { type Dispatch, Sync } from "./sync";
import { Tracking } from "./tracking";
import { readView } from "./views";

export interface ConfirmedEntry {
  readonly collection: CachedCollection;
  readonly id: string;
  readonly revision: number;
  readonly body: Schema.Json;
}

/** Builds one `CachePlan` for one or more confirmed records, marking their lists stale and tagging `readAt`. */
export const confirmedPlan = ({
  entries,
  now,
  sentAt,
}: {
  readonly entries: ReadonlyArray<ConfirmedEntry>;
  readonly now: number;
  readonly sentAt: Option.Option<string | null>;
}): CachePlan => {
  const putRecords: ReadonlyArray<CachedRecord> = Arr.flatMap(
    entries,
    (entry) =>
      CachePlanner.planRecord(entry.collection, entry.id, entry.revision, entry.body, now)
        .putRecords,
  );
  const staleLists = Arr.dedupe(Arr.map(entries, (entry) => entry.collection));
  return EngineContext.tagRead({ ...emptyPlan, putRecords, staleLists }, sentAt);
};

const WorkspaceParams = Schema.decodeUnknownOption(
  Schema.Struct({ params: Schema.Struct({ workspaceId: WorkspaceId }) }),
);

const VersionedBody = Schema.decodeUnknownEffect(
  Schema.Struct({ id: Schema.String, revision: Schema.Int }),
);

const encodeConfirmed = Effect.fn("LocalEngine.encodeConfirmed")(function* (view: ConfirmedView) {
  const body = yield* encodeConfirmedView(view);
  const { id, revision } = yield* VersionedBody(body);
  return { collection: view.collection, id, revision, body } satisfies ConfirmedEntry;
});

interface PreparedConfirm {
  readonly scope: StorageScope & { readonly _tag: "Workspace" };
  readonly sent: Dispatch;
  readonly storage: Option.Option<ScopeStorage>;
  readonly sentAt: string | null;
}

const prepareConfirm = Effect.fn("LocalEngine.prepareConfirm")(function* (
  engine: Engine,
  call: OnlineCall,
) {
  if (!Predicate.isObject(call.request) || call.request["responseMode"] !== undefined) return null;
  const params = WorkspaceParams(call.request);
  if (Option.isNone(params)) return null;
  const state = yield* Ref.get(engine.session);
  if (state._tag !== "Active" || state.paused) return null;
  const scope = {
    _tag: "Workspace",
    userId: state.userId,
    workspaceId: params.value.params.workspaceId,
  } as const;
  const sent = yield* Sync.dispatch(engine, scope);
  if (!(yield* EngineContext.mayCache(engine, scope))) {
    return { scope, sent, storage: Option.none(), sentAt: null } satisfies PreparedConfirm;
  }
  const storage = yield* Effect.option(EngineContext.cacheStorage(engine, scope));
  if (Option.isNone(storage)) {
    return { scope, sent, storage: Option.none(), sentAt: null } satisfies PreparedConfirm;
  }
  const cursor = yield* EngineContext.cursorBefore(scope, storage.value);
  return {
    scope,
    sent,
    storage,
    sentAt: Option.getOrNull(cursor),
  } satisfies PreparedConfirm;
});

/**
 * Commits confirmed write-through views into storage when anchored and cacheable, or announces
 * in-tab invalidation (with no storage writes and no cross-tab notice) for ephemeral/unanchored
 * sessions so mounted screens still reload live.
 */
const landConfirmed = Effect.fn("LocalEngine.landConfirmed")(
  function* <A>(
    engine: Engine,
    prepared: PreparedConfirm,
    confirms: ConfirmsDescriptor,
    response: A,
  ) {
    const views = confirms.extract(response);
    if (views.length === 0) return;
    if (!(yield* Sync.stillCurrent(engine, prepared.sent))) return;
    const collections = Arr.dedupe(Arr.map(views, (view) => view.collection));
    const canCache =
      Option.isSome(prepared.storage) &&
      prepared.sentAt !== null &&
      (yield* EngineContext.mayCache(engine, prepared.scope));
    if (!canCache) {
      if ((yield* Tracking.access(engine, prepared.scope)) !== "allowed") return;
      return yield* EngineContext.announce(engine, {
        _tag: "Cache",
        scope: prepared.scope,
        collections,
      });
    }
    const entries = yield* Effect.forEach(views, encodeConfirmed, { concurrency: 1 });
    if (entries.length === 0) return;
    const now = yield* engine.clock.now;
    const plan = confirmedPlan({ entries, now, sentAt: Option.some(prepared.sentAt) });
    yield* prepared.storage.value.commitCache(plan);
    if (!(yield* EngineContext.mayCache(engine, prepared.scope))) return;
    for (const entry of entries) {
      yield* EngineContext.rememberWrite(engine, prepared.scope, entry.collection, entry.id, false);
    }
    yield* EngineContext.publish(engine, {
      _tag: "Cache",
      scope: prepared.scope,
      collections,
    });
  },
  (effect) => Effect.ignore(effect),
);

const interceptConfirm = Effect.fn("LocalEngine.interceptConfirm")(function* <A, E>(
  engine: Engine,
  call: OnlineCall,
  confirms: ConfirmsDescriptor,
  remote: Effect.Effect<A, E>,
) {
  const prepared = yield* prepareConfirm(engine, call);
  if (prepared === null) return yield* remote;
  const response = yield* remote.pipe(
    Effect.tapError((error) =>
      engine.activation.withPermits(1)(
        Sync.invalidateAccess(engine, prepared.sent, toUiError(error)),
      ),
    ),
  );
  yield* landConfirmed(engine, prepared, confirms, response);
  return response;
});

/** Unified online interceptor: saved views (`view`) and write-through confirmations (`confirms`). */
export const onlineIntercept = (engine: Engine): Intercept => {
  const view = readView(engine);
  return (call, decision, remote) => {
    if ("view" in decision) return view(call, remote);
    if (!("confirms" in decision) || decision.confirms === undefined) return remote;
    return interceptConfirm(engine, call, decision.confirms, remote);
  };
};
