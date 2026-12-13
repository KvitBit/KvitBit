/**
 * `LocalStore` and `LocalSession` over the five ports (ADR-0014). The layer forks its background
 * work into its own scope: other tabs' notices, reconnects, persistence events and a periodic
 * drain and sync of the Workspaces this tab read.
 */

import * as Arr from "effect/Array";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Ref from "effect/Ref";
import * as Reactivity from "effect/reactivity/Reactivity";
import * as Schedule from "effect/Schedule";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

import * as SubscriptionRef from "effect/SubscriptionRef";
import { UiError } from "../../api/errors";
import { allowsSite } from "../files";
import { type OnlineClient, touchedAggregates } from "../online";
import {
  KeyValue,
  LocalClock,
  LocalCoordination,
  LocalPersistence,
  LocalRemote,
  type PersistenceEvent,
  type StoreNotice,
} from "../ports";
import { type StorageScope, scopeFromDatabase } from "../schema";
import {
  type BackfillStatus,
  type LocalChange,
  LocalSession,
  type LocalSessionShape,
  LocalStore,
  type LocalStoreShape,
  type OutboxScope,
  type SyncStatus,
} from "../store";
import { Backfill } from "./backfill";
import { guardConfirmation } from "./confirmation";
import { type Engine, EngineContext } from "./context";
import type { Drained } from "./drain";
import { Intents } from "./intents";
import { Lookups } from "./lookups";
import { paymentDraft } from "./paymentDraft";
import { Push } from "./push";
import { Reads } from "./reads";
import { Revoke } from "./revoke";
import { Session } from "./session";
import { snapshot } from "./snapshot";
import { Sync } from "./sync";
import { Tracking } from "./tracking";
import { readView } from "./views";
import { Writes } from "./writes";

/** How often a tab retries its drains and follows the feed of the Workspaces it read. */
const SYNC_EVERY = "30 seconds";

const initialStatus = (locksAvailable: boolean): SyncStatus => ({
  mode: locksAvailable ? "queueing" : "readThrough",
  unsynced: 0,
  attention: 0,
  updatePending: false,
  needsSession: false,
});

/** Refresh after the guarded server operation commits, never from its preflight guard. */
const online = Effect.fn("LocalEngine.online")(function* <A, E>(
  engine: Engine,
  call: (client: OnlineClient) => Effect.Effect<A, E>,
) {
  const changed = new Set<string>();
  const client = engine.remote.online(
    (request) =>
      Effect.tap(guardConfirmation(engine, request), () =>
        Effect.sync(() => {
          const { workspaceId } = touchedAggregates(request);
          if (workspaceId !== null) changed.add(workspaceId);
        }),
      ),
    readView(engine),
  );
  const result = yield* call(client);
  for (const id of changed) yield* Effect.forkIn(Lookups.syncWorkspace(engine, id), engine.fibers);
  return result;
});

const confirmation = (engine: Engine) =>
  Effect.fn("LocalEngine.confirmation")(function* (scope: OutboxScope, intentId: string) {
    if (scope._tag !== "Workspace") return null;
    const owner = yield* EngineContext.workspaceScope(engine, scope.workspaceId);
    if (Option.isNone(owner)) return null;
    const read = Effect.gen(function* () {
      const current = yield* EngineContext.workspaceScope(engine, scope.workspaceId);
      if (Option.isNone(current) || current.value.userId !== owner.value.userId) return null;
      const storage = yield* EngineContext.openStorage(engine, current.value);
      const confirmations = yield* storage.readConfirmations;
      const ack = Option.getOrUndefined(
        Arr.findFirst(confirmations, (row) => row.intentId === intentId),
      );
      return ack === undefined ? null : { id: ack.id, revision: ack.revision };
    });
    return yield* EngineContext.withAdmission(engine, [owner.value], read).pipe(
      Effect.orElseSucceed(() => null),
    );
  });

const makeStore = (engine: Engine): LocalStoreShape => ({
  online: (call) => online(engine, call),
  paymentDraft: (request) => paymentDraft(engine, request),
  recordForCapture: Effect.fn("LocalEngine.recordForCapture")(function* (
    request: Parameters<LocalStoreShape["recordForCapture"]>[0],
  ) {
    const requestKey = request.headers["idempotency-key"];
    if (requestKey === undefined) return yield* Effect.fail(UiError.unexpected());
    const before = yield* Ref.get(engine.user);
    yield* Intents.guard(engine, {
      group: "expenses",
      endpoint: "record",
      method: "POST",
      request,
    });
    const user = yield* Ref.get(engine.user);
    if (
      Option.isNone(user) ||
      Option.isNone(before) ||
      before.value !== user.value ||
      (yield* Ref.get(engine.paused))
    )
      return yield* UiError.signedOut;
    const { workspaceId } = request.params;
    const result = yield* Writes.sendDirect(
      engine,
      "expenses.record",
      { workspaceId, payload: request.payload, requestKey },
      { _tag: "Workspace", workspaceId, userId: user.value },
    );
    if (result._tag === "Confirmed") return result.value;
    return yield* Effect.fail(result._tag === "Rejected" ? result.error : UiError.unexpected());
  }),
  lookup: (request) => Lookups.lookup(engine, request),
  list: (request) => Reads.listThrough(engine, request),
  get: (request) => Reads.getThrough(engine, request),
  snapshot: (workspaceId) => snapshot(engine, workspaceId),
  write: (kind, input) => Writes.write(engine, kind, input),
  confirmation: confirmation(engine),
  outbox: (scope) => Intents.outbox(engine, scope),
  discard: (scope, intentId, previousKey) => Intents.discard(engine, scope, intentId, previousKey),
  resolve: (scope, intentId, revision, edit) =>
    Intents.resolve(engine, scope, intentId, revision, edit),
  site: (request) =>
    allowsSite(request) ? engine.remote.site(request) : Effect.fail(UiError.unexpected()),
  keyValue: engine.keyValue,
  changes: Stream.fromPubSub(engine.changes),
  deviceUnsynced: Revoke.deviceUnsynced(engine).pipe(Effect.orElseSucceed(() => false)),
});

const makeSession = (engine: Engine): LocalSessionShape => ({
  activate: (userId, options) =>
    engine.activation.withPermits(1)(Session.activate(engine, userId, options)),
  unsynced: Session.unsynced(engine),
  signOut: (mode) => Session.signOut(engine, mode),
  onSessionLost: Session.onSessionLost(engine),
  status: SubscriptionRef.changes(engine.status),
  sync: (workspaceId) =>
    Effect.all([Lookups.syncWorkspace(engine, workspaceId), Lookups.sync(engine)], {
      concurrency: 2,
      discard: true,
    }),
  export: Session.exportIntents(engine),
});

const onEviction = Effect.fn("LocalEngine.onEviction")(function* (
  engine: Engine,
  scope: StorageScope,
  reason: NonNullable<StoreNotice["eviction"]>,
) {
  if (scope._tag !== "Workspace") return;
  // A paused tab may resume the same user before storage recovers.
  if (reason === "quarantine") {
    const user = yield* Ref.get(engine.user);
    if (Option.contains(user, scope.userId)) yield* Tracking.rememberRedaction(engine, scope);
  }
  if (!(yield* EngineContext.mayCache(engine, scope))) return;
  const warning = reason === "quarantine" ? "interrupted" : reason;
  if (!(yield* Ref.get(engine.active)).has(scope.workspaceId)) return;
  if (!(yield* Tracking.snapshotsAllowed(engine, scope)))
    return yield* EngineContext.report(engine, scope.workspaceId, warning);
  // A delayed notice must not undo a successful rehydrate or reopen a dropped database.
  const listed = yield* EngineContext.withAdmission(
    engine,
    [scope],
    EngineContext.openListed(engine, scope),
  );
  if (Option.isNone(listed)) return;
  yield* EngineContext.report(
    engine,
    scope.workspaceId,
    warning,
    Effect.map(Backfill.complete(engine, listed.value, scope), (ready) => !ready),
  );
});

/** Another tab committed: refresh this tab's subscribers (the notice carries no data). */
const onNotice = Effect.fn("LocalEngine.onNotice")(
  function* (engine: Engine, notice: StoreNotice) {
    if (Session.isSessionNotice(notice)) return yield* Session.onSessionNotice(engine, notice);
    const scope = scopeFromDatabase(notice.database);
    if (scope === null) return;
    if (notice.store === "sseHealth" || notice.store === "accessLost") {
      if (scope._tag === "Workspace") yield* Push.hear(engine, scope, notice);
      return;
    }
    const change: LocalChange =
      notice.store === "outbox"
        ? { _tag: "Outbox", scope }
        : { _tag: "Cache", scope, collections: [] };
    if (notice.store === "cache" && notice.eviction !== undefined)
      yield* onEviction(engine, scope, notice.eviction).pipe(Effect.ignore);
    yield* EngineContext.announce(engine, change);
  },
  (effect) => Effect.ignore(effect),
);

const onPersistence = (engine: Engine, event: PersistenceEvent) => {
  switch (event._tag) {
    case "UpdatePending":
      return Ref.set(engine.updatePending, event.pending);
    case "ReadOnly":
      return Ref.set(engine.readOnly, true);
    case "Reopened":
      return EngineContext.announce(engine, { _tag: "Cache", scope: event.scope, collections: [] });
  }
};

/**
 * One periodic pass: drain what is queued, then follow the feeds of the read Workspaces. A
 * paused or signed-out tab only drops the outboxes whose lost-session retention ended.
 */
const tick = Effect.fn("LocalEngine.tick")(function* (engine: Engine) {
  yield* Sync.retryPending(engine);
  const paused = yield* Ref.get(engine.paused);
  const user = yield* Ref.get(engine.user);
  if (paused || Option.isNone(user)) return yield* Revoke.sweepExpired(engine);
  if (!(yield* engine.coordination.online)) return;
  yield* Session.drainAll(engine);
  if (!(yield* Ref.get(engine.push.foreground))) return;
  yield* Lookups.sync(engine);
  const active = yield* Ref.get(engine.active);
  yield* Effect.forEach(
    active,
    (workspaceId) =>
      Effect.flatMap(Push.live(engine, workspaceId), (live) =>
        Lookups.syncWorkspace(engine, workspaceId, live ? "repair" : "poll"),
      ),
    {
      concurrency: 1,
      discard: true,
    },
  );
});

// A 304 validates the stored response, but mounted screens may still show an offline
// notice or lack a live-only secondary read. Wake this client once per reconnect.
const reconnect = Effect.fn("LocalEngine.reconnect")(function* (engine: Engine) {
  yield* Tracking.restart(engine);
  yield* tick(engine);
  const active = yield* Ref.get(engine.active);
  for (const id of active) {
    const scope = yield* EngineContext.workspaceScope(engine, id);
    if (Option.isSome(scope))
      yield* EngineContext.announce(engine, { _tag: "Cache", scope: scope.value, collections: [] });
  }
});

const background = (engine: Engine) =>
  Effect.all(
    [
      Stream.runForEach(engine.coordination.notices, (notice) => onNotice(engine, notice)),
      Push.run(engine),
      Stream.runForEach(engine.coordination.foreground ?? Stream.empty, (visible) =>
        engine.push.foreground.pipe(Ref.set(visible), Effect.andThen(Tracking.restart(engine))),
      ),
      Stream.runForEach(engine.coordination.reconnects, () => reconnect(engine)),
      Stream.runForEach(engine.persistence.events, (event) =>
        onPersistence(engine, event).pipe(
          Effect.andThen(EngineContext.refreshStatus(engine)),
          Effect.ignore,
        ),
      ),
      tick(engine).pipe(Effect.repeat(Schedule.spaced(SYNC_EVERY))),
    ],
    { concurrency: "unbounded", discard: true },
  );

/** The engine state over the ports; `layer` wraps it. Exposed for tests and trace replay. */
const makeEngine = Effect.gen(function* () {
  const coordination = yield* LocalCoordination;
  const fibers = yield* Scope.Scope;
  const engine: Engine = {
    persistence: yield* LocalPersistence,
    coordination,
    push: yield* Tracking.make(coordination.foreground === undefined),
    remote: yield* LocalRemote,
    keyValue: yield* KeyValue,
    clock: yield* LocalClock,
    reactivity: yield* Effect.serviceOption(Reactivity.Reactivity),
    user: yield* Ref.make(Option.none<string>()),
    ephemeral: yield* Ref.make(false),
    sessionAt: yield* Ref.make(Number.NEGATIVE_INFINITY),
    paused: yield* Ref.make(false),
    readOnly: yield* Ref.make(false),
    updatePending: yield* Ref.make(false),
    persisted: yield* Ref.make(false),
    generation: yield* Ref.make(0),
    refreshing: yield* Ref.make<ReadonlySet<string>>(new Set()),
    queryIndexes: new Map(),
    coverage: yield* Ref.make<ReadonlyMap<string, BackfillStatus>>(new Map()),
    active: yield* Ref.make<ReadonlySet<string>>(new Set()),
    settled: yield* Ref.make<ReadonlyMap<string, Drained>>(new Map()),
    changes: yield* PubSub.unbounded<LocalChange>(),
    status: yield* SubscriptionRef.make(initialStatus(coordination.locksAvailable)),
    activation: yield* Semaphore.make(1),
    drainGate: yield* Semaphore.make(1),
    syncGate: yield* Semaphore.make(1),
    fibers,
  };
  return engine;
});

/** `LocalStore` and `LocalSession` over the ports; `Reactivity` is used when provided. */
const layer: Layer.Layer<
  LocalStore | LocalSession,
  never,
  LocalPersistence | LocalCoordination | LocalRemote | KeyValue | LocalClock
> = makeEngine.pipe(
  Effect.tap((engine) => Effect.forkIn(background(engine), engine.fibers)),
  Effect.map((engine) =>
    Context.make(LocalStore, makeStore(engine)).pipe(
      Context.add(LocalSession, makeSession(engine)),
    ),
  ),
  Layer.effectContext,
);

/** The engine pieces, for tests and the Phase 3 trace replay (no browser, no fibers needed). */
export const LocalEngine = {
  layer,
  makeEngine,
  makeStore,
  makeSession,
  drainAll: Session.drainAll,
  guard: Intents.guard,
  onNotice,
  background,
  tick,
} as const;
