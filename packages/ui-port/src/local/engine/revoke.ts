/**
 * The session ending under the engine (ADR-0014 "Sign-out"): a lost session pauses the drainer
 * and wipes every cache on the origin, keeping outboxes, and tells the other tabs. The shell's
 * `onSessionLost` and a drain's 401 both land here.
 */

import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";

import { databaseName, type StorageScope } from "../schema";
import { type Engine, EngineContext } from "./context";

const { announce, openStorage, refreshStatus } = EngineContext;

const originScopes = (engine: Engine) =>
  engine.persistence.scopes.pipe(Effect.orElseSucceed((): ReadonlyArray<StorageScope> => []));

/** Tells other tabs the session changed; the notice names the account database only. */
const noticeSession = (engine: Engine, userId: string, store: "session" | "activated") =>
  Effect.flatMap(
    Ref.updateAndGet(engine.generation, (n) => n + 1),
    (generation) =>
      engine.coordination.notify({
        database: databaseName({ _tag: "Account", userId }),
        store,
        generation,
      }),
  );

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

const sessionLost = Effect.fn("LocalEngine.sessionLost")(function* (engine: Engine) {
  yield* Ref.set(engine.paused, true);
  yield* wipeCaches(engine);
  const user = yield* Ref.get(engine.user);
  if (Option.isSome(user)) yield* noticeSession(engine, user.value, "session");
  yield* refreshStatus(engine);
});

export const Revoke = { originScopes, noticeSession, wipeCaches, sessionLost } as const;
