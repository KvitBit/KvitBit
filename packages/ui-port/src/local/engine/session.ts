/**
 * Who the store works for (ADR-0014 invariant 5, "Sign-out" and "Retention"): activation drops
 * other users' databases, outboxes included; sign-out deletes the user's databases; a lost
 * session pauses the drainer, wipes every cache on the origin and starts the outboxes'
 * retention clock. A shared-device (`ephemeral`) session writes nothing to IndexedDB.
 */

import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";

import { UiError } from "../../api/errors";
import { OutboxReducer } from "../outbox";
import type { StoreNotice } from "../ports";
import { Intent, type StorageScope, scopeFromDatabase } from "../schema";
import type { ActivateOptions, UnsyncedIntents } from "../store";
import {
  type Engine,
  EngineContext,
  isEphemeralSession,
  type SessionState,
  sessionUser,
} from "./context";
import { Drainer } from "./drain";
import { Revoke } from "./revoke";
import { Sync } from "./sync";
import { Tracking } from "./tracking";

const { allIntents, refreshStatus, storageFailure, userScopes, withAdmission } = EngineContext;
const {
  clearResumed,
  isCurrentForUser,
  isLiveForUser,
  markBoundary,
  markResumed,
  noticeSession,
  originScopes,
  stampScopes,
  sweepExpired,
  wipeCaches,
  withListed,
} = Revoke;

/**
 * Deletes another user's database, outbox included: its intents would otherwise wait for an
 * account this browser no longer signs in (the sign-in screen warned before). The admission
 * lock keeps another tab from queueing into it between the listing and the drop.
 */
const retire = (engine: Engine, scope: StorageScope) =>
  withAdmission(engine, [scope], engine.persistence.drop(scope)).pipe(Effect.ignore);

/** Drains every scope of the signed-in user that this tab can lock now. */
const drainAll = Effect.fn("LocalEngine.drainAll")(
  function* (engine: Engine) {
    const scopes = yield* userScopes(engine);
    yield* Effect.forEach(scopes, (scope) => Drainer.drainScope(engine, scope, { wait: false }), {
      concurrency: 1,
      discard: true,
    });
  },
  (effect) => Effect.ignore(effect),
);

/**
 * A new sign-in by the same user: the session is back, so the retention clock stops and the
 * intents a 401 paused resume. Under the admission lock, so a sweep never drops it midway.
 */
const resume = (engine: Engine, scope: StorageScope) =>
  Effect.andThen(
    Sync.retryCleanup(engine, scope),
    withListed(engine, scope, (storage) =>
      storage
        .updateLostAt(() => Option.none())
        .pipe(
          Effect.andThen(
            storage.updateOutbox(
              (rows) => [OutboxReducer.resumeAfterSignIn(rows), undefined] as const,
            ),
          ),
        ),
    ),
  );

/**
 * A shared-device sign-in leaves the user's earlier databases as they are (their outbox and its
 * retention stamp) apart from the cache, which this session must not show or extend.
 */
const wipeOwnCache = (engine: Engine, scope: StorageScope) =>
  withListed(engine, scope, (storage) => storage.wipeCache);

/** Wipes the caches of `userId`'s databases, keeping their outboxes and stamps. */
const wipeUserCaches = Effect.fn("LocalEngine.wipeUserCaches")(function* (
  engine: Engine,
  userId: string,
) {
  const scopes = yield* originScopes(engine);
  const theirs = Arr.filter(scopes, (scope) => scope.userId === userId);
  yield* Effect.forEach(theirs, (scope) => wipeOwnCache(engine, scope), {
    concurrency: 1,
    discard: true,
  });
});

/** `resume` for each of `userId`'s databases: the session is live again. */
const resumeUser = Effect.fn("LocalEngine.resumeUser")(function* (engine: Engine, userId: string) {
  const scopes = yield* originScopes(engine);
  const theirs = Arr.filter(scopes, (scope) => scope.userId === userId);
  yield* Effect.forEach(theirs, (scope) => resume(engine, scope), {
    concurrency: 1,
    discard: true,
  });
});

/** Clears per-user derived state (indexes, coverage, active workspaces) without touching session. */
const clearUserState = (engine: Engine) =>
  Effect.all(
    [
      Effect.sync(() => engine.queryIndexes.clear()),
      Ref.set(engine.coverage, new Map()),
      Ref.set(engine.active, new Set<string>()),
      EngineContext.clearAwaited(engine),
      EngineContext.clearWrites(engine),
    ],
    { concurrency: 1, discard: true },
  );

/** This tab no longer holds a user: nothing it shows or sends belongs to the current cookie. */
const forgetUser = (engine: Engine) =>
  Ref.update(
    engine.session,
    (state): SessionState => ({
      _tag: "SignedOut",
      paused: state.paused,
      sessionAt: state.sessionAt,
    }),
  ).pipe(Effect.andThen(clearUserState(engine)));

/**
 * Starts the retention clock of `userId`'s databases, as a lost session would: a shared-device
 * sign-out leaves the earlier outbox it never touched, and a tab that forgot its user may have
 * queued into a database after another tab dropped it.
 */
const stampUser = Effect.fn("LocalEngine.stampUser")(function* (engine: Engine, userId: string) {
  const scopes = yield* originScopes(engine);
  yield* stampScopes(
    engine,
    Arr.filter(scopes, (scope) => scope.userId === userId),
  );
});

/** Takes `userId` (and the shared-device flag) as this tab's user, paused until cleanup ends. */
const adopt = Effect.fn("LocalEngine.adopt")(function* (
  engine: Engine,
  userId: string,
  ephemeral: boolean,
) {
  yield* Ref.update(engine.session, (state) => ({ ...state, paused: true }));
  yield* EngineContext.clearAwaited(engine);
  yield* Tracking.restart(engine);
  const epoch = yield* markBoundary(engine);
  yield* ephemeral ? clearResumed(engine) : markResumed(engine, userId, epoch);
  const mode = ephemeral ? ("ephemeral" as const) : ("stored" as const);
  const switched = yield* Ref.modify(engine.session, (state): readonly [boolean, SessionState] => [
    !Option.contains(sessionUser(state), userId),
    { _tag: "Active", userId, mode, paused: true, sessionAt: state.sessionAt },
  ]);
  if (switched) yield* clearUserState(engine);
});

/**
 * Drops expired and other users' databases, then readies the user's own. Other tabs hear
 * `activated` before the drops, so a tab holding another user pauses and forgets it first.
 */
const cleanUp = Effect.fn("LocalEngine.cleanUp")(function* (
  engine: Engine,
  userId: string,
  ephemeral: boolean,
) {
  yield* sweepExpired(engine);
  const scopes = yield* originScopes(engine);
  const own = Arr.filter(scopes, (scope) => scope.userId === userId);
  const others = Arr.filter(scopes, (scope) => scope.userId !== userId);
  const epoch = yield* noticeSession(
    engine,
    userId,
    ephemeral ? "activatedEphemeral" : "activated",
  );
  yield* Ref.set(engine.push.activationEpoch, epoch);
  yield* Effect.forEach(others, (scope) => retire(engine, scope), {
    concurrency: 1,
    discard: true,
  });
  const prepare = ephemeral ? wipeOwnCache : resume;
  yield* Effect.forEach(own, (scope) => prepare(engine, scope), { concurrency: 1, discard: true });
});

const resumeSession = Effect.fn("LocalEngine.resumeSession")(function* (
  engine: Engine,
  ephemeral: boolean,
  noticeEpoch?: number,
) {
  yield* Ref.update(engine.session, (state) => ({ ...state, paused: false }));
  yield* Tracking.resume(engine, noticeEpoch);
  yield* refreshStatus(engine);
  if (!ephemeral) yield* Effect.forkIn(drainAll(engine), engine.fibers);
});

/**
 * Takes the signed-in user. The tab stays paused through the cleanup, so nothing sends or caches
 * under the new cookie for a database about to go.
 */
const activate = Effect.fn("LocalEngine.activate")(function* (
  engine: Engine,
  userId: string,
  options?: ActivateOptions,
) {
  const ephemeral = options?.ephemeral === true;
  yield* adopt(engine, userId, ephemeral);
  yield* cleanUp(engine, userId, ephemeral);
  yield* resumeSession(engine, ephemeral);
});

/**
 * Another tab signed `userId` in, so the origin's cookie is theirs. A tab holding another user
 * pauses and forgets it (its sends would go out under the wrong account), and stamps that user's
 * databases: the activating tab dropped them, but one this tab queued into since must still
 * expire. A stamp, not a drop: a notice older than this tab's own sign-in loses nothing. A tab
 * holding that
 * user takes the session's shared-device flag and resumes; it drains unless shared.
 */
const forgetOtherUser = Effect.fn("LocalEngine.forgetOtherUser")(function* (
  engine: Engine,
  otherUserId: string,
  noticeEpoch?: number,
) {
  yield* Ref.update(
    engine.session,
    (state): SessionState => ({ _tag: "SignedOut", paused: true, sessionAt: state.sessionAt }),
  );
  yield* Tracking.restart(engine);
  yield* clearUserState(engine);
  if (yield* isCurrentForUser(engine, otherUserId, noticeEpoch)) {
    yield* stampUser(engine, otherUserId);
  }
  return yield* refreshStatus(engine);
});

const onActivated = Effect.fn("LocalEngine.onActivated")(function* (
  engine: Engine,
  userId: string,
  ephemeral: boolean,
  noticeEpoch?: number,
) {
  const current = yield* Ref.get(engine.session);
  const user = sessionUser(current);
  if (Option.isSome(user) && user.value !== userId) {
    return yield* forgetOtherUser(engine, user.value, noticeEpoch);
  }
  const ok = ephemeral
    ? yield* isCurrentForUser(engine, userId, noticeEpoch)
    : yield* isLiveForUser(engine, userId, noticeEpoch);
  if (!ok) return;
  if (Option.isNone(user)) {
    return yield* ephemeral ? wipeUserCaches(engine, userId) : resumeUser(engine, userId);
  }
  const mode = ephemeral ? ("ephemeral" as const) : ("stored" as const);
  yield* Ref.update(
    engine.session,
    (state): SessionState =>
      state._tag === "Active" ? { ...state, mode, paused: true } : { ...state, paused: true },
  );
  yield* Tracking.restart(engine);
  // a shared-device session keeps no cache, including one this tab wrote before it heard; a
  // stored one is live again, so a stamp this tab set while paused must not outlive it
  yield* ephemeral ? wipeUserCaches(engine, userId) : resumeUser(engine, userId);
  yield* resumeSession(engine, ephemeral, noticeEpoch);
});

/** Fails when any outbox is unreadable: sign-out must not take that for "nothing unsynced". */
const unsynced = (engine: Engine) =>
  Effect.mapBoth(allIntents(engine), {
    onSuccess: (rows) => rows.length,
    onFailure: storageFailure,
  });

/**
 * Counts, then drops the scopes, holding their admission locks so no tab queues an intent in
 * between, and pausing first so a reply still in flight cannot recreate a dropped cache.
 */
const dropHeld = Effect.fn("LocalEngine.signOutHeld")(function* (
  engine: Engine,
  mode: "keepUnsynced" | "discardUnsynced",
  scopes: ReadonlyArray<StorageScope>,
) {
  const count = yield* unsynced(engine);
  if (mode === "keepUnsynced" && count > 0) {
    return yield* Effect.fail<UnsyncedIntents>({ _tag: "UnsyncedIntents", count });
  }
  // a failed drop leaves the user signed in: give back the pause it took, not a 401's
  const before = yield* Ref.modify(engine.session, (state) => [
    state.paused,
    { ...state, paused: true },
  ]);
  yield* Tracking.restart(engine);
  yield* Effect.forEach(scopes, (scope) => engine.persistence.drop(scope), {
    concurrency: 1,
    discard: true,
  }).pipe(
    Effect.tapError((error) =>
      Effect.logWarning("Sign-out could not drop local data", error).pipe(
        Effect.andThen(Ref.update(engine.session, (state) => ({ ...state, paused: before }))),
        Effect.andThen(Tracking.restart(engine)),
      ),
    ),
    Effect.mapError(storageFailure),
  );
});

const signOut = Effect.fn("LocalEngine.signOut")(function* (
  engine: Engine,
  mode: "keepUnsynced" | "discardUnsynced",
) {
  const before = yield* Ref.get(engine.session);
  const user = sessionUser(before);
  const scopes = yield* userScopes(engine).pipe(Effect.mapError(storageFailure));
  yield* withAdmission(engine, scopes, dropHeld(engine, mode, scopes));
  yield* markBoundary(engine);
  yield* clearResumed(engine);
  if (Option.isSome(user) && isEphemeralSession(before)) yield* stampUser(engine, user.value);
  yield* forgetUser(engine);
  if (Option.isSome(user)) yield* noticeSession(engine, user.value, "signedOut");
  yield* refreshStatus(engine);
});

/**
 * Another tab lost or ended the session: pause, then wipe every cache again, since a reply this
 * tab received before it paused may have landed after the other tab's wipe.
 */
const pause = Effect.fn("LocalEngine.pause")(
  function* (engine: Engine, noticeEpoch?: number) {
    const user = yield* Ref.modify(engine.session, (state) => [
      sessionUser(state),
      { ...state, paused: true },
    ]);
    yield* EngineContext.clearAwaited(engine);
    yield* Tracking.restart(engine);
    if (Option.isNone(user) || (yield* isCurrentForUser(engine, user.value, noticeEpoch))) {
      yield* wipeCaches(engine);
      // an intent this tab queued before hearing it created a database the loss never stamped
      if (Option.isSome(user)) yield* stampUser(engine, user.value);
    }
    yield* refreshStatus(engine);
  },
  (effect) => Effect.ignore(effect),
);

/**
 * Another tab signed the user out: pause and wipe like a lost session, and forget the user, so
 * this tab neither recreates the dropped databases nor sends a form under the next cookie. An
 * intent it queued before hearing the notice recreated a database: stamping it lets it expire.
 */
const onSignedOut = Effect.fn("LocalEngine.onSignedOut")(
  function* (engine: Engine, noticeEpoch?: number) {
    const user = yield* Ref.modify(
      engine.session,
      (state): readonly [Option.Option<string>, SessionState] => [
        sessionUser(state),
        { _tag: "SignedOut", paused: true, sessionAt: state.sessionAt },
      ],
    );
    yield* EngineContext.clearAwaited(engine);
    yield* Tracking.restart(engine);
    yield* clearUserState(engine);
    if (Option.isNone(user) || (yield* isCurrentForUser(engine, user.value, noticeEpoch))) {
      yield* wipeCaches(engine);
      if (Option.isSome(user)) yield* stampUser(engine, user.value);
    }
    yield* refreshStatus(engine);
  },
  (effect) => Effect.ignore(effect),
);

type SessionNotice = StoreNotice & {
  readonly store: "session" | "signedOut" | "activated" | "activatedEphemeral";
};

const isSessionNotice = (notice: StoreNotice): notice is SessionNotice =>
  notice.store === "session" ||
  notice.store === "signedOut" ||
  notice.store === "activated" ||
  notice.store === "activatedEphemeral";

/**
 * Whether a session notice is newer than the session boundary this tab last applied, recording
 * it if so. A notice posted before this tab's own sign-in or sign-out is stale: applying it would
 * pause, forget or stamp a session that replaced it. A loss marks no boundary: a sign-out posted
 * before it must still make this tab forget the user. Older bundles send no `epoch`.
 */
const freshNotice = (engine: Engine, notice: SessionNotice): Effect.Effect<boolean> => {
  const epoch = notice.epoch;
  if (epoch === undefined) return Effect.succeed(true);
  return Ref.modify(engine.session, (state) =>
    epoch < state.sessionAt ? [false, state] : [true, { ...state, sessionAt: epoch }],
  );
};

const applyNotice = (engine: Engine, notice: SessionNotice) => {
  if (notice.store === "session") return pause(engine, notice.epoch);
  if (notice.store === "signedOut") return onSignedOut(engine, notice.epoch);
  const scope = scopeFromDatabase(notice.database);
  if (scope === null) return Effect.void;
  return onActivated(engine, scope.userId, notice.store === "activatedEphemeral", notice.epoch);
};

/**
 * Another tab's session notice. It waits for an activation in flight here (the permit `activate`
 * holds), so nothing it does lands between that activation's pause and its cleanup.
 */
const onSessionNotice = (engine: Engine, notice: SessionNotice) =>
  engine.activation.withPermits(1)(
    applyNotice(engine, notice).pipe(Effect.when(freshNotice(engine, notice)), Effect.asVoid),
  );

const encodeIntent = Schema.encodeUnknownEffect(Schema.toCodecJson(Intent));
const toJson = Schema.decodeUnknownEffect(Schema.Json);

/** Every intent, encoded, so the user can keep a copy before discarding (ADR-0014 "Sign-out"). */
const exportIntents = (engine: Engine) =>
  allIntents(engine).pipe(
    Effect.mapError(storageFailure),
    Effect.flatMap((rows) =>
      Effect.forEach(rows, (intent) => Effect.flatMap(encodeIntent(intent), toJson), {
        concurrency: 1,
      }).pipe(
        Effect.catch((error) =>
          Effect.logWarning("Intent export did not encode", error).pipe(
            Effect.andThen(Effect.fail(UiError.unexpected())),
          ),
        ),
      ),
    ),
  );

export const Session = {
  activate,
  unsynced,
  signOut,
  onSessionLost: Revoke.sessionLost,
  onActivated,
  onSignedOut,
  isSessionNotice,
  onSessionNotice,
  pause,
  drainAll,
  exportIntents,
} as const;
