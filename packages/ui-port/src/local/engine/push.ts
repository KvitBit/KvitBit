/** A Web Lock covers one connection, including catch-up. Retry sleeps never hold it. */
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Random from "effect/Random";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";

import type { RemotePushEvent, StoreNotice } from "../ports";
import { databaseName, type StorageScope } from "../schema";
import { type Engine, EngineContext } from "./context";
import { type Dispatch, Sync } from "./sync";
import { Tracking } from "./tracking";

type Workspace = StorageScope & { readonly _tag: "Workspace" };
const TTL = 45_000;
const lock = (scope: Workspace) => `sse:${databaseName(scope)}`;

const health = (engine: Engine, id: string, at: number) =>
  Ref.update(engine.push.health, (entries) => new Map(entries).set(id, at));

const advertise = Effect.fn("LocalEngine.advertise")(function* (
  engine: Engine,
  scope: Workspace,
  at: number,
) {
  yield* health(engine, scope.workspaceId, at);
  yield* engine.coordination.notify({
    database: databaseName(scope),
    store: "sseHealth",
    generation: at,
    epoch: yield* Tracking.epoch(engine),
  });
});

const hear = Effect.fn("LocalEngine.hearPush")(function* (
  engine: Engine,
  scope: Workspace,
  notice: StoreNotice,
) {
  const user = yield* EngineContext.storedUser(engine);
  if (!Option.contains(user, scope.userId)) return;
  const epoch = yield* Tracking.epoch(engine);
  if (notice.epoch !== undefined && notice.epoch < epoch) return;
  if (notice.store === "accessLost") {
    yield* Tracking.revoke(engine, scope.workspaceId, notice.epoch ?? epoch);
    return yield* EngineContext.report(engine, scope.workspaceId, "denied");
  }
  if (!(engine.remote.subscribeChanges !== undefined && engine.coordination.locksAvailable)) return;
  if (!(yield* Ref.get(engine.push.foreground)) || (yield* Ref.get(engine.session)).paused) return;
  yield* health(engine, scope.workspaceId, notice.generation);
});

/** A queued contender takes over on release. Also check the lock before skipping a fallback pull. */
const live = Effect.fn("LocalEngine.live")(function* (engine: Engine, id: string) {
  const at = (yield* Ref.get(engine.push.health)).get(id);
  if (at === undefined || at === 0) return false;
  const age = (yield* engine.clock.now) - at;
  if (age < 0 || age >= TTL) return false;
  const scope = yield* EngineContext.workspaceScope(engine, id);
  if (Option.isNone(scope) || scope.value._tag !== "Workspace") return false;
  const probe = yield* engine.coordination.withLock(
    lock(scope.value),
    { wait: false },
    Effect.void,
  );
  return probe._tag === "Busy";
});

const event = Effect.fn("LocalEngine.pushEvent")(function* (
  engine: Engine,
  scope: Workspace,
  dirty: Queue.Queue<void>,
  message: RemotePushEvent,
  sent: Dispatch,
  revision: number,
) {
  if (revision !== (yield* Ref.get(engine.push.revision))) return false;
  switch (message._tag) {
    case "Reconnect":
      return false;
    case "Unauthorized":
    case "AccessLost":
      yield* engine.activation.withPermits(1)(Sync.deny(engine, sent, message._tag));
      return false;
    case "Heartbeat":
    case "Nudge": {
      if (message._tag === "Nudge") yield* Queue.offer(dirty, undefined);
      const now = yield* engine.clock.now;
      const last = (yield* Ref.get(engine.push.health)).get(scope.workspaceId) ?? 0;
      if (message._tag === "Heartbeat" || last === 0 || now - last >= 20_000)
        yield* advertise(engine, scope, now);
      return true;
    }
  }
});

/** The reader remains responsive to revocation during a pull. Only one rerun can queue. */
const consume = Effect.fn("LocalEngine.consumePush")(function* (
  engine: Engine,
  id: string,
  dirty: Queue.Queue<void>,
) {
  while (true) {
    yield* Queue.take(dirty);
    if ((yield* Sync.pull(engine, id)) === null) return;
  }
});

const connect = Effect.fn("LocalEngine.connectPush")(function* (
  engine: Engine,
  scope: Workspace,
  revision: number,
) {
  const subscribe = engine.remote.subscribeChanges;
  if (!(subscribe !== undefined && (yield* engine.coordination.online))) return;
  const id = scope.workspaceId;
  if (revision !== (yield* Ref.get(engine.push.revision))) return;
  yield* advertise(engine, scope, 0);
  const cursor = yield* Sync.pull(engine, id);
  if (cursor === null || revision !== (yield* Ref.get(engine.push.revision))) return;
  const dirty = yield* Queue.sliding<void>(1);
  const sent = yield* Sync.dispatch(engine, scope);
  const reader = subscribe(id, cursor).pipe(
    Stream.timeout(TTL),
    Stream.runForEachWhile((message) => event(engine, scope, dirty, message, sent, revision)),
    Effect.catch((error) =>
      Sync.invalidateAccess(engine, sent, error).pipe(
        engine.activation.withPermits(1),
        Effect.when(
          engine.push.revision.pipe(
            Ref.get,
            Effect.map((current) => current === revision),
          ),
        ),
      ),
    ),
  );
  yield* Effect.raceFirst(reader, consume(engine, id, dirty));
});

const BACKOFF = [1000, 2000, 5000, 15000, 30000];
const contend = Effect.fn("LocalEngine.contend")(function* (
  engine: Engine,
  scope: Workspace,
  revision: number,
) {
  let failures = 0;
  while (revision === (yield* Ref.get(engine.push.revision))) {
    const started = yield* engine.clock.now;
    if (yield* engine.coordination.online) {
      yield* engine.coordination.withLock(
        lock(scope),
        { wait: true },
        connect(engine, scope, revision).pipe(Effect.ensuring(advertise(engine, scope, 0))),
      );
    }
    if ((yield* engine.clock.now) - started >= TTL) failures = 0;
    const base = BACKOFF[failures] ?? 30000;
    yield* Effect.sleep(base * (yield* Random.nextBetween(0.8, 1)));
    failures++;
  }
});

const run = Effect.fn("LocalEngine.push")(function* (engine: Engine) {
  if (!(engine.remote.subscribeChanges !== undefined && engine.coordination.locksAvailable)) return;
  const workers = new Map<string, Fiber.Fiber<void>>();
  let revision = -1;
  while (true) {
    const current = yield* Ref.get(engine.push.revision);
    const active = yield* Ref.get(engine.active);
    for (const [id, worker] of workers) {
      if (current === revision && active.has(id)) continue;
      yield* Fiber.interrupt(worker);
      workers.delete(id);
    }
    revision = current;
    if (yield* Ref.get(engine.push.foreground)) {
      for (const id of active) {
        if (workers.has(id)) continue;
        const scope = yield* EngineContext.workspaceScope(engine, id);
        if (Option.isNone(scope) || scope.value._tag !== "Workspace") continue;
        const worker = yield* Effect.forkChild(contend(engine, scope.value, revision));
        workers.set(id, worker);
      }
    }
    yield* Queue.take(engine.push.wake);
  }
});

export const Push = { run, hear, live } as const;
