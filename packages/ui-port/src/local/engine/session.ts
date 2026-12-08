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
import { databaseName, Intent, type StorageScope } from "../schema";
import type { UnsyncedIntents } from "../store";
import { type Engine, EngineContext } from "./context";
import { Drainer } from "./drain";

const { allIntents, announce, openStorage, refreshStatus, storageFailure, userScopes } =
  EngineContext;

/** Deletes a scope's cache, or the whole database when its outbox is empty. */
const retire = (engine: Engine, scope: StorageScope) =>
  openStorage(engine, scope).pipe(
    Effect.flatMap((storage) =>
      Effect.flatMap(storage.readOutbox, (rows) =>
        rows.length === 0 ? engine.persistence.drop(scope) : storage.wipeCache,
      ),
    ),
    Effect.ignore,
  );

const originScopes = (engine: Engine) =>
  engine.persistence.scopes.pipe(Effect.orElseSucceed((): ReadonlyArray<StorageScope> => []));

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
  yield* refreshStatus(engine);
  yield* Effect.forkIn(drainAll(engine), engine.fibers);
});

/** Fails when any outbox is unreadable: sign-out must not take that for "nothing unsynced". */
const unsynced = (engine: Engine) =>
  Effect.mapBoth(allIntents(engine), {
    onSuccess: (rows) => rows.length,
    onFailure: storageFailure,
  });

/** Tells other tabs the session ended; the notice names the account database only. */
const noticeSession = (engine: Engine, userId: string) =>
  Effect.flatMap(
    Ref.updateAndGet(engine.generation, (n) => n + 1),
    (generation) =>
      engine.coordination.notify({
        database: databaseName({ _tag: "Account", userId }),
        store: "session",
        generation,
      }),
  );

const signOut = Effect.fn("LocalEngine.signOut")(function* (
  engine: Engine,
  mode: "keepUnsynced" | "discardUnsynced",
) {
  const count = yield* unsynced(engine);
  if (mode === "keepUnsynced" && count > 0) {
    return yield* Effect.fail<UnsyncedIntents>({ _tag: "UnsyncedIntents", count });
  }
  const user = yield* Ref.get(engine.user);
  const scopes = yield* userScopes(engine).pipe(Effect.mapError(storageFailure));
  yield* Effect.forEach(scopes, (scope) => engine.persistence.drop(scope), {
    concurrency: 1,
    discard: true,
  }).pipe(Effect.mapError(storageFailure));
  yield* Ref.set(engine.user, Option.none());
  yield* Ref.set(engine.active, new Set());
  if (Option.isSome(user)) yield* noticeSession(engine, user.value);
  yield* refreshStatus(engine);
});

/** Wipes every cache on the origin (the session that could vouch for them is gone). */
const wipeCaches = Effect.fn("LocalEngine.wipeCaches")(function* (engine: Engine) {
  const scopes = yield* originScopes(engine);
  yield* Effect.forEach(
    scopes,
    (scope) =>
      openStorage(engine, scope).pipe(
        Effect.flatMap((storage) => storage.wipeCache),
        Effect.andThen(announce(engine, { _tag: "Cache", scope, collections: [] })),
        Effect.ignore,
      ),
    { concurrency: 1, discard: true },
  );
});

/** Pauses this tab only (a notice from another tab already wiped the caches). */
const pause = (engine: Engine) =>
  Ref.set(engine.paused, true).pipe(Effect.andThen(refreshStatus(engine)), Effect.ignore);

const onSessionLost = Effect.fn("LocalEngine.onSessionLost")(function* (engine: Engine) {
  yield* Ref.set(engine.paused, true);
  yield* wipeCaches(engine);
  const user = yield* Ref.get(engine.user);
  if (Option.isSome(user)) yield* noticeSession(engine, user.value);
  yield* refreshStatus(engine).pipe(Effect.ignore);
});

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
  onSessionLost,
  pause,
  drainAll,
  exportIntents,
} as const;
