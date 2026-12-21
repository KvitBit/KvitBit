/**
 * The session ending under the engine (ADR-0014 "Sign-out" and "Retention and shared devices"):
 * a lost session pauses the drainer, wipes every cache on the origin, stamps every database with
 * the time the loss was first seen, drops outboxes past their retention, and tells the other
 * tabs. The shell's `onSessionLost` (anonymous boot included) and a drain's 401 both land here.
 */

import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Str from "effect/String";
import { OutboxReducer } from "../outbox";
import type { ScopeStorage, StorageError } from "../ports";
import { databaseName, type StorageScope } from "../schema";
import { type Engine, EngineContext, sessionUser } from "./context";
import { Tracking } from "./tracking";

const { announce, openListed, refreshStatus, withAdmission } = EngineContext;

const originScopes = (engine: Engine) =>
  engine.persistence.scopes.pipe(Effect.orElseSucceed((): ReadonlyArray<StorageScope> => []));

const EPOCH_KEY = "kvitbit.session-epoch";
const EPOCH_LOCK = "kvitbit-web:session-epoch";

const parseEpoch = (stored: Option.Option<string>): number => {
  const value = Number(Option.getOrElse(stored, () => "0"));
  return Number.isSafeInteger(value) && value > 0 ? value : 0;
};

const originEpoch = (engine: Engine) =>
  Effect.map(engine.keyValue.get("local", EPOCH_KEY), parseEpoch);

const bumpEpoch = (engine: Engine) =>
  Effect.flatMap(engine.keyValue.get("local", EPOCH_KEY), (stored) => {
    const epoch = parseEpoch(stored) + 1;
    return Effect.as(engine.keyValue.set("local", EPOCH_KEY, String(epoch)), epoch);
  });

/**
 * The origin's next session epoch. The bump holds a Web Lock, so two tabs never take the same
 * one; without Web Locks a race can tie, and a tie counts as fresh.
 */
const nextEpoch = (engine: Engine) =>
  Effect.flatMap(
    engine.coordination.withLock(EPOCH_LOCK, { wait: true }, bumpEpoch(engine)),
    (outcome) => (outcome._tag === "Acquired" ? Effect.succeed(outcome.value) : bumpEpoch(engine)),
  );

/** Tells other tabs the session changed; the notice names the account database only. */
const noticeSession = Effect.fn("LocalEngine.noticeSession")(function* (
  engine: Engine,
  userId: string,
  store: "session" | "signedOut" | "activated" | "activatedEphemeral",
) {
  const generation = yield* Ref.updateAndGet(engine.generation, (n) => n + 1);
  const epoch = yield* nextEpoch(engine);
  yield* engine.coordination.notify({
    database: databaseName({ _tag: "Account", userId }),
    store,
    generation,
    epoch,
  });
  return epoch;
});

const RESUMED_KEY = "kvitbit.session-resumed";

const parseResumed = (stored: Option.Option<string>): { userId: string; epoch: number } | null => {
  if (Option.isNone(stored)) return null;
  const sep = Str.lastIndexOf(":")(stored.value);
  if (Option.isNone(sep) || sep.value <= 0) return null;
  const epoch = Number(Str.slice(sep.value + 1)(stored.value));
  return Number.isSafeInteger(epoch) && epoch > 0
    ? { userId: Str.slice(0, sep.value)(stored.value), epoch }
    : null;
};

/** Records the monotonic epoch at which `userId` became live (stored) on this origin. */
const markResumed = (engine: Engine, userId: string, epoch: number) =>
  Effect.flatMap(engine.keyValue.get("local", RESUMED_KEY), (stored) => {
    const prev = parseResumed(stored);
    const keep = prev !== null && prev.userId === userId && prev.epoch >= epoch;
    return engine.keyValue
      .set("local", RESUMED_KEY, `${userId}:${epoch}`)
      .pipe(Effect.when(Effect.succeed(!keep)), Effect.asVoid);
  });

const resumed = (engine: Engine) =>
  Effect.map(engine.keyValue.get("local", RESUMED_KEY), parseResumed);

/** Drops the origin's live-stored-user marker when the session ends or another user signs in. */
const clearResumed = (engine: Engine) => engine.keyValue.remove("local", RESUMED_KEY);

/** Whether a notice's epoch is at or after the last stored activation of `userId`. */
const isCurrentForUser = (
  engine: Engine,
  userId: string,
  noticeEpoch: number | undefined,
): Effect.Effect<boolean> => {
  if (noticeEpoch === undefined) return Effect.succeed(true);
  return Effect.map(engine.keyValue.get("local", RESUMED_KEY), (stored) => {
    const prev = parseResumed(stored);
    return prev === null || prev.userId !== userId || noticeEpoch >= prev.epoch;
  });
};

/** Whether `userId` is currently the origin's live stored user at or before `noticeEpoch`. */
const isLiveForUser = (
  engine: Engine,
  userId: string,
  noticeEpoch: number | undefined,
): Effect.Effect<boolean> =>
  Effect.map(engine.keyValue.get("local", RESUMED_KEY), (stored) => {
    const prev = parseResumed(stored);
    if (prev === null || prev.userId !== userId) return false;
    return noticeEpoch === undefined || noticeEpoch >= prev.epoch;
  });

/** This tab crossed a session boundary now: notices posted before it are stale here. */
const markBoundary = (engine: Engine) =>
  Effect.tap(nextEpoch(engine), (epoch) =>
    Ref.update(engine.session, (state) => ({ ...state, sessionAt: epoch })),
  );

/**
 * Runs `use` on `scope`'s storage holding its admission lock, and only while the origin still
 * lists it, so no step here recreates a database another tab dropped. None when unlisted or
 * failed.
 */
const withListed = <A>(
  engine: Engine,
  scope: StorageScope,
  use: (storage: ScopeStorage) => Effect.Effect<A, StorageError>,
): Effect.Effect<Option.Option<A>> =>
  withAdmission(
    engine,
    [scope],
    Effect.flatMap(openListed(engine, scope), (opened) =>
      Option.match(opened, {
        onNone: () => Effect.succeedNone,
        onSome: (storage) => Effect.asSome(use(storage)),
      }),
    ),
  ).pipe(Effect.orElseSucceed(() => Option.none<A>()));

/** Wipes every cache on the origin (the session that could vouch for them is gone). */
const wipeCaches = Effect.fn("LocalEngine.wipeCaches")(function* (engine: Engine) {
  const scopes = yield* originScopes(engine);
  yield* Effect.forEach(
    scopes,
    (scope) =>
      withListed(engine, scope, (storage) =>
        storage.wipeCache.pipe(
          Effect.andThen(announce(engine, { _tag: "Cache", scope, collections: [] })),
        ),
      ),
    { concurrency: 1, discard: true },
  );
});

/** Stamps `scopes` with the loss, once: a later loss never extends the retention. */
const stampScopes = Effect.fn("LocalEngine.stampScopes")(function* (
  engine: Engine,
  scopes: ReadonlyArray<StorageScope>,
) {
  const now = yield* engine.clock.now;
  yield* Effect.forEach(
    scopes,
    (scope) =>
      withListed(engine, scope, (storage) =>
        storage.updateLostAt((current) => (Option.isSome(current) ? current : Option.some(now))),
      ),
    { concurrency: 1, discard: true },
  );
});

/**
 * Drops `scope` when its outbox outlived the lost session's retention. A stamp or an intent
 * dated ahead of the clock (the clock was set back) is first rewritten to now, so a wrong clock
 * never stretches either leg. The admission lock keeps tabs from queueing into it meanwhile.
 */
const sweepHeld = Effect.fn("LocalEngine.sweepHeld")(function* (
  engine: Engine,
  scope: StorageScope,
  storage: ScopeStorage,
) {
  const stamp = yield* storage.readLostAt;
  if (Option.isNone(stamp)) return;
  const now = yield* engine.clock.now;
  const lostAt = Math.min(stamp.value, now);
  if (lostAt !== stamp.value) yield* storage.updateLostAt(() => Option.some(lostAt));
  const read = yield* storage.readOutbox;
  const rows =
    OutboxReducer.clampCreated(read, now) === read
      ? read
      : yield* storage.updateOutbox((current) => {
          const clamped = OutboxReducer.clampCreated(current, now);
          return [clamped, clamped] as const;
        });
  if (!OutboxReducer.retentionExpired(rows, lostAt, now)) return;
  yield* engine.persistence.drop(scope);
  yield* announce(engine, { _tag: "Outbox", scope });
});

const sweepScope = (engine: Engine, scope: StorageScope) =>
  withListed(engine, scope, (storage) => sweepHeld(engine, scope, storage));

/** Drops every database on the origin whose lost-session retention ended. */
const sweepExpired = Effect.fn("LocalEngine.sweepExpired")(function* (engine: Engine) {
  const scopes = yield* originScopes(engine);
  yield* Effect.forEach(scopes, (scope) => sweepScope(engine, scope), {
    concurrency: 1,
    discard: true,
  });
});

/** Whether `storage` holds intents inside their retention (the sign-in screen's warning). */
const holdsUnsynced = Effect.fn("LocalEngine.holdsUnsynced")(function* (
  engine: Engine,
  storage: ScopeStorage,
) {
  const rows = yield* storage.readOutbox;
  if (rows.length === 0) return false;
  const stamp = yield* storage.readLostAt;
  if (Option.isNone(stamp)) return true;
  const now = yield* engine.clock.now;
  return !OutboxReducer.retentionExpired(rows, Math.min(stamp.value, now), now);
});

/** Whether any user's outbox on this origin still holds intents inside their retention. */
const deviceUnsynced = Effect.fn("LocalEngine.deviceUnsynced")(function* (engine: Engine) {
  const scopes = yield* originScopes(engine);
  for (const scope of scopes) {
    const holds = yield* withListed(engine, scope, (storage) => holdsUnsynced(engine, storage));
    if (Option.contains(holds, true)) return true;
  }
  return false;
});

const sessionLost = Effect.fn("LocalEngine.sessionLost")(function* (engine: Engine) {
  engine.queryIndexes.clear();
  yield* Ref.set(engine.coverage, new Map());
  yield* EngineContext.clearAwaited(engine);
  yield* EngineContext.clearCreates(engine);
  const user = yield* Ref.modify(engine.session, (state) => [
    sessionUser(state),
    { ...state, paused: true },
  ]);
  yield* Tracking.restart(engine);
  yield* clearResumed(engine);
  yield* wipeCaches(engine);
  const scopes = yield* originScopes(engine);
  yield* stampScopes(engine, scopes);
  yield* sweepExpired(engine);
  if (Option.isSome(user)) yield* noticeSession(engine, user.value, "session");
  yield* refreshStatus(engine);
});

export const Revoke = {
  originEpoch,
  originScopes,
  noticeSession,
  markBoundary,
  markResumed,
  clearResumed,
  resumed,
  isCurrentForUser,
  isLiveForUser,
  withListed,
  wipeCaches,
  stampScopes,
  sweepExpired,
  deviceUnsynced,
  sessionLost,
} as const;
