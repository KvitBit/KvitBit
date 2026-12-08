/**
 * Who the store works for (ADR-0014 invariant 5 and "Sign-out"): activation wipes other users'
 * caches and keeps their unsynced outboxes; sign-out deletes the user's databases; a lost
 * session pauses the drainer and wipes every cache on the origin, keeping outboxes.
 */

import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";

import { UiError } from "../../api/errors";
import { OutboxReducer } from "../outbox";
import { Intent, type StorageScope } from "../schema";
import type { UnsyncedIntents } from "../store";
import { type Engine, EngineContext } from "./context";
import { Drainer } from "./drain";
import { Revoke } from "./revoke";

const { allIntents, openStorage, refreshStatus, storageFailure, userScopes, withAdmission } =
  EngineContext;
const { noticeSession, originScopes, wipeCaches } = Revoke;

/**
 * Deletes a scope's cache, or the whole database when its outbox is empty. The admission lock
 * keeps another tab from queueing into it between the read and the drop.
 */
const retire = (engine: Engine, scope: StorageScope) =>
  withAdmission(
    engine,
    [scope],
    openStorage(engine, scope).pipe(
      Effect.flatMap((storage) =>
        Effect.flatMap(storage.readOutbox, (rows) =>
          rows.length === 0 ? engine.persistence.drop(scope) : storage.wipeCache,
        ),
      ),
    ),
  ).pipe(Effect.ignore);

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

/** A new sign-in resumes the intents a 401 paused. */
const resume = (engine: Engine, scope: StorageScope) =>
  openStorage(engine, scope).pipe(
    Effect.flatMap((storage) =>
      storage.updateOutbox((rows) => [OutboxReducer.resumeAfterSignIn(rows), undefined] as const),
    ),
    Effect.ignore,
  );

const activate = Effect.fn("LocalEngine.activate")(function* (engine: Engine, userId: string) {
  yield* Ref.set(engine.user, Option.some(userId));
  yield* Ref.set(engine.paused, false);
  const scopes = yield* originScopes(engine);
  const others = Arr.filter(scopes, (scope) => scope.userId !== userId);
  yield* Effect.forEach(others, (scope) => retire(engine, scope), {
    concurrency: 1,
    discard: true,
  });
  const own = yield* userScopes(engine).pipe(
    Effect.orElseSucceed((): ReadonlyArray<StorageScope> => []),
  );
  yield* Effect.forEach(own, (scope) => resume(engine, scope), { concurrency: 1, discard: true });
  yield* noticeSession(engine, userId, "activated");
  yield* refreshStatus(engine);
  yield* Effect.forkIn(drainAll(engine), engine.fibers);
});

/**
 * Another tab signed `userId` in, so the origin's cookie is theirs: a tab holding another user
 * pauses (its sends would go out under the wrong account); a tab holding that user resumes.
 */
const onActivated = Effect.fn("LocalEngine.onActivated")(function* (
  engine: Engine,
  userId: string,
) {
  const user = yield* Ref.get(engine.user);
  if (Option.isNone(user)) return;
  const same = user.value === userId;
  yield* Ref.set(engine.paused, !same);
  if (!same) yield* Ref.set(engine.active, new Set());
  yield* refreshStatus(engine);
  if (same) yield* Effect.forkIn(drainAll(engine), engine.fibers);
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
  const before = yield* Ref.getAndSet(engine.paused, true);
  yield* Effect.forEach(scopes, (scope) => engine.persistence.drop(scope), {
    concurrency: 1,
    discard: true,
  }).pipe(
    Effect.tapError(() => Ref.set(engine.paused, before)),
    Effect.mapError(storageFailure),
  );
});

const signOut = Effect.fn("LocalEngine.signOut")(function* (
  engine: Engine,
  mode: "keepUnsynced" | "discardUnsynced",
) {
  const user = yield* Ref.get(engine.user);
  const scopes = yield* userScopes(engine).pipe(Effect.mapError(storageFailure));
  yield* withAdmission(engine, scopes, dropHeld(engine, mode, scopes));
  yield* Ref.set(engine.user, Option.none());
  yield* Ref.set(engine.active, new Set());
  if (Option.isSome(user)) yield* noticeSession(engine, user.value, "session");
  yield* refreshStatus(engine);
});

/**
 * Another tab lost or ended the session: pause, then wipe every cache again, since a reply this
 * tab received before it paused may have landed after the other tab's wipe.
 */
const pause = (engine: Engine) =>
  Ref.set(engine.paused, true).pipe(
    Effect.andThen(wipeCaches(engine)),
    Effect.andThen(refreshStatus(engine)),
    Effect.ignore,
  );

const encodeIntent = Schema.encodeUnknownEffect(Schema.toCodecJson(Intent));
const toJson = Schema.decodeUnknownEffect(Schema.Json);

/** Every intent, encoded, so the user can keep a copy before discarding (ADR-0014 "Sign-out"). */
const exportIntents = (engine: Engine) =>
  Effect.flatMap(Effect.mapError(allIntents(engine), storageFailure), (rows) =>
    Effect.forEach(rows, (intent) => Effect.flatMap(encodeIntent(intent), toJson), {
      concurrency: 1,
    }).pipe(Effect.mapError(() => UiError.unexpected())),
  );

export const Session = {
  activate,
  unsynced,
  signOut,
  onSessionLost: Revoke.sessionLost,
  onActivated,
  pause,
  drainAll,
  exportIntents,
} as const;
