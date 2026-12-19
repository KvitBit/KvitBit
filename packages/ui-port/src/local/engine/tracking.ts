import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import type * as Schema from "effect/Schema";

import { databaseName, type StorageScope } from "../schema";
import type { Engine } from "./context";

export const makeTracking = Effect.fn("LocalEngine.tracking")(function* (foreground: boolean) {
  return {
    editBases: yield* Ref.make<ReadonlyMap<string, Schema.Json>>(new Map()),
    foreground: yield* Ref.make(foreground),
    // Tab-local fallback for both workspace revocations and snapshot redactions.
    pendingCleanup: yield* Ref.make<ReadonlySet<string>>(new Set()),
    activationEpoch: yield* Ref.make(0),
    // A local generation still advances when storage cannot persist the shared epoch.
    sessionGeneration: yield* Ref.make(0),
    revision: yield* Ref.make(0),
    revoked: yield* Ref.make<ReadonlyMap<string, number>>(new Map()),
    health: yield* Ref.make<ReadonlyMap<string, number>>(new Map()),
    wake: yield* Queue.sliding<void>(1),
  };
});

// The poster crosses its session boundary before cleanup. Push peers share the later
// activation notice epoch, without advancing sessionAt past intervening session notices.
const epoch = (engine: Engine) =>
  Effect.map(
    Effect.all([Ref.get(engine.session), Ref.get(engine.push.activationEpoch)], {
      concurrency: 1,
    }),
    ([state, activation]) => Math.max(state.sessionAt, activation),
  );

// IndexedDB may itself be unavailable when access is denied.
const cleanupKey = (scope: StorageScope) => `kvitbit.cleanup:${databaseName(scope)}`;

// A failed snapshot redaction needs only a cache wipe. Workspace loss also
// blocks queued writes, so the two cleanup markers must never be conflated.
const redactionKey = (scope: StorageScope) => `kvitbit.redact:${databaseName(scope)}`;

const readMarker = Effect.fn("LocalEngine.cleanupMarker")(function* (engine: Engine, key: string) {
  if ((yield* Ref.get(engine.push.pendingCleanup)).has(key)) return Option.some(true);
  return yield* engine.keyValue.localPresence(key);
});

const cleanupMarker = (engine: Engine, scope: StorageScope) =>
  readMarker(engine, cleanupKey(scope));
const redaction = (engine: Engine, scope: StorageScope) => readMarker(engine, redactionKey(scope));

// An unreadable marker blocks access but does not authorize wiping an unrelated cache.
const pending = (engine: Engine, scope: StorageScope) =>
  Effect.map(cleanupMarker(engine, scope), Option.contains(true));

const remember = (engine: Engine, key: string) =>
  Ref.update(engine.push.pendingCleanup, (keys) => new Set([...keys, key]));

// KeyValue can silently drop writes at quota. Keep a tab-local fallback across activations
// only when the marker did not stick, so a peer can otherwise complete cleanup for us.
const mark = Effect.fn("LocalEngine.markPending")(function* (engine: Engine, key: string) {
  yield* engine.keyValue.set("local", key, "pending");
  const saved = yield* engine.keyValue.localPresence(key);
  if (Option.contains(saved, true)) return true;
  yield* remember(engine, key);
  return false;
});

const clear = Effect.fn("LocalEngine.clearPending")(function* (engine: Engine, key: string) {
  yield* engine.keyValue.remove("local", key);
  yield* Ref.update(engine.push.pendingCleanup, (keys) => {
    const next = new Set(keys);
    next.delete(key);
    return next;
  });
});

const markPending = (engine: Engine, scope: StorageScope) =>
  Effect.asVoid(mark(engine, cleanupKey(scope)));
const clearPending = (engine: Engine, scope: StorageScope) => clear(engine, cleanupKey(scope));
const markRedaction = (engine: Engine, scope: StorageScope) => mark(engine, redactionKey(scope));
const rememberRedaction = (engine: Engine, scope: StorageScope) =>
  remember(engine, redactionKey(scope));
const clearRedaction = (engine: Engine, scope: StorageScope) => clear(engine, redactionKey(scope));
const snapshotsAllowed = (engine: Engine, scope: StorageScope) =>
  scope._tag !== "Workspace"
    ? Effect.succeed(true)
    : Effect.map(redaction(engine, scope), Option.contains(false));

const access = Effect.fn("LocalEngine.access")(function* (engine: Engine, scope: StorageScope) {
  if (scope._tag !== "Workspace") return "allowed" as const;
  if ((yield* Ref.get(engine.push.revoked)).has(scope.workspaceId)) return "denied" as const;
  const marker = yield* cleanupMarker(engine, scope);
  if (Option.isNone(marker)) return "unknown" as const;
  return marker.value ? ("denied" as const) : ("allowed" as const);
});

const wake = (engine: Engine) => Effect.asVoid(Queue.offer(engine.push.wake, undefined));

const restart = Effect.fn("LocalEngine.restart")(function* (engine: Engine) {
  if ((yield* Ref.get(engine.session)).paused) yield* Ref.set(engine.push.editBases, new Map());
  yield* Ref.update(engine.push.revision, (n) => n + 1);
  yield* Ref.set(engine.push.health, new Map());
  yield* wake(engine);
});

const resume = Effect.fn("LocalEngine.resumePush")(function* (
  engine: Engine,
  noticeEpoch?: number,
) {
  engine.queryIndexes.clear();
  yield* Ref.update(engine.push.sessionGeneration, (n) => n + 1);
  // Only an activation posted after a denial can release it. Local sign-in starts fresh.
  const revoked = yield* Ref.updateAndGet(engine.push.revoked, (previous) => {
    const retained = new Map<string, number>();
    if (noticeEpoch !== undefined) {
      for (const [id, at] of previous) if (at >= noticeEpoch) retained.set(id, at);
    }
    return retained;
  });
  // Revoked workspaces are excluded from polling, so their warnings must survive
  // any activation that retained the denial.
  const denied = Arr.map([...revoked.keys()], (id) => [id, "denied"] as const);
  yield* Ref.set(engine.coverage, new Map(denied));
  yield* restart(engine);
});

const track = Effect.fn("LocalEngine.track")(function* (engine: Engine, id: string) {
  if ((yield* Ref.get(engine.active)).has(id)) return;
  if ((yield* Ref.get(engine.push.revoked)).has(id)) return;
  yield* Ref.update(engine.active, (active) => new Set([...active, id]));
  yield* wake(engine);
});

const revoke = Effect.fn("LocalEngine.revokeWorkspace")(function* (
  engine: Engine,
  id: string,
  at: number,
) {
  yield* Ref.set(engine.push.editBases, new Map());
  engine.queryIndexes.clear();
  yield* Ref.update(engine.push.revoked, (ids) =>
    new Map(ids).set(id, Math.max(at, ids.get(id) ?? 0)),
  );
  yield* Ref.update(engine.active, (ids) => {
    const next = new Set(ids);
    next.delete(id);
    return next;
  });
  yield* Ref.update(engine.push.health, (health) => new Map(health).set(id, 0));
  yield* wake(engine);
});

export const Tracking = {
  epoch,
  markPending,
  redaction,
  markRedaction,
  rememberRedaction,
  clearRedaction,
  snapshotsAllowed,
  clearPending,
  pending,
  access,
  make: makeTracking,
  restart,
  resume,
  track,
  revoke,
} as const;
