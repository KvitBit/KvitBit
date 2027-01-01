/**
 * The user's handling of queued intents (ADR-0014 "Outbox"): list, discard, resolve, and the
 * online-only guard that refuses a write while its document or Workspace has undrained intents.
 */

import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";

import { UiError } from "../../api/errors";
import { validEdit } from "../editComparison";
import { isReadOnly, type OnlineCall, touchedAggregates } from "../online";
import { OutboxReducer, type ReviewedEdit } from "../outbox";
import type { ScopeStorage } from "../ports";
import type { CachedCollection, Intent, StorageScope } from "../schema";
import { INTENT_SPECS } from "../specs";
import type { OutboxScope } from "../store";
import { type Engine, EngineContext } from "./context";
import { Drainer } from "./drain";
import { Tracking } from "./tracking";

const { openStorage, publish, storageFailure } = EngineContext;

/** The storage scope a page names, for the signed-in user; none when signed out or shared. */
const storageScope = (engine: Engine, scope: OutboxScope) =>
  Effect.map(
    EngineContext.storedUser(engine),
    Option.map(
      (userId): StorageScope =>
        scope._tag === "Account"
          ? { _tag: "Account", userId }
          : { _tag: "Workspace", userId, workspaceId: scope.workspaceId },
    ),
  );

const withStorage = <A>(
  engine: Engine,
  scope: OutboxScope,
  onNone: A,
  use: (scope: StorageScope, storage: ScopeStorage) => Effect.Effect<A, UiError>,
): Effect.Effect<A, UiError> =>
  Effect.flatMap(storageScope(engine, scope), (found) =>
    Option.match(found, {
      onNone: () => Effect.succeed(onNone),
      onSome: (resolved) =>
        openStorage(engine, resolved).pipe(
          Effect.mapError(storageFailure),
          Effect.flatMap((storage) => use(resolved, storage)),
        ),
    }),
  );

const outbox = (engine: Engine, scope: OutboxScope) =>
  withStorage(engine, scope, Arr.empty<Intent>(), (_resolved, storage) =>
    Effect.mapError(storage.readOutbox, storageFailure),
  );

/** Drains a scope in the background after the user changed its outbox. */
const drainLater = (engine: Engine, scope: StorageScope) =>
  Effect.forkIn(Drainer.drainScope(engine, scope, { wait: false }), engine.fibers).pipe(
    Effect.asVoid,
  );

const collectionsOf = (intent: Intent | undefined): ReadonlyArray<CachedCollection> => {
  if (intent === undefined) return [];
  const collection = INTENT_SPECS[intent.kind].collection;
  return collection === null ? [] : [collection];
};

const discard = (engine: Engine, scope: OutboxScope, intentId: string, previousKey?: string) =>
  withStorage(engine, scope, undefined, (resolved, storage) =>
    storage
      .updateOutbox((rows) => {
        // An open reminder can outlive a replacement in another tab.
        if (
          previousKey !== undefined &&
          !Arr.some(rows, (row) => row.id === intentId && row.requestKey === previousKey)
        )
          return [
            rows,
            { tag: "Missing" as const, collections: Arr.empty<CachedCollection>() },
          ] as const;
        const target = Option.getOrUndefined(Arr.findFirst(rows, (row) => row.id === intentId));
        const result = OutboxReducer.discard(rows, intentId);
        return [
          result._tag === "Discarded" ? result.outbox : rows,
          { tag: result._tag, collections: collectionsOf(target) },
        ] as const;
      })
      .pipe(
        Effect.mapError(storageFailure),
        Effect.filterOrFail(
          ({ tag }) => tag !== "InFlight",
          () => UiError.pendingSync,
        ),
        Effect.tap(({ collections }) =>
          publish(engine, { _tag: "Outbox", scope: resolved, collections }),
        ),
        Effect.andThen(drainLater(engine, resolved)),
      ),
  );

const resolveIn = Effect.fn("LocalEngine.resolve")(function* (
  engine: Engine,
  scope: StorageScope,
  storage: ScopeStorage,
  intentId: string,
  revision: number | null,
  edit?: ReviewedEdit,
) {
  const requestKey = yield* engine.clock.uuid;
  const { changed, collections } = yield* storage
    .updateOutbox((rows) => {
      const target = Option.getOrUndefined(Arr.findFirst(rows, (row) => row.id === intentId));
      const next = OutboxReducer.resolve(rows, intentId, {
        revision,
        requestKey,
        edit,
      });
      return [
        Option.getOrElse(next, () => rows),
        { changed: Option.isSome(next), collections: collectionsOf(target) },
      ] as const;
    })
    .pipe(Effect.mapError(storageFailure));
  if (!changed && edit !== undefined) return yield* Effect.fail(UiError.pendingSync);
  if (!changed) return;
  yield* publish(engine, { _tag: "Outbox", scope, collections });
  yield* drainLater(engine, scope);
});

const resolve = (
  engine: Engine,
  scope: OutboxScope,
  intentId: string,
  revision: number | null,
  edit?: ReviewedEdit,
) => {
  if (edit !== undefined) {
    const owner = edit.scope;
    if (
      scope._tag !== "Workspace" ||
      scope.workspaceId !== owner.workspaceId ||
      !validEdit(edit.kind, edit.payload)
    )
      return Effect.fail(UiError.pendingSync);
    return engine.activation.withPermits(1)(
      EngineContext.withAdmission(
        engine,
        [owner],
        Effect.gen(function* () {
          const current = yield* EngineContext.requestScope(engine, owner.workspaceId);
          if (
            Option.isNone(current) ||
            current.value.userId !== owner.userId ||
            (yield* Tracking.access(engine, owner)) !== "allowed"
          )
            return yield* UiError.signedOut;
          const storage = yield* openStorage(engine, owner).pipe(Effect.mapError(storageFailure));
          yield* resolveIn(engine, owner, storage, intentId, revision, edit);
        }),
      ),
    );
  }
  return withStorage(engine, scope, undefined, (resolved, storage) =>
    resolveIn(engine, resolved, storage, intentId, revision),
  );
};

/** Whether an intent in `scope` collides with what the call touches. */
const collides = (
  scope: StorageScope,
  touched: ReturnType<typeof touchedAggregates>,
  intents: ReadonlyArray<Intent>,
): boolean => {
  const inScope =
    scope._tag === "Account" ||
    touched.workspaceId === null ||
    touched.workspaceId === scope.workspaceId;
  return inScope && OutboxReducer.hasUndrained(intents, touched.aggregates);
};

/**
 * The online-only guard (fail closed): any intent of the user on an aggregate the call touches
 * refuses the call with `PendingSync`. Unreadable outboxes count as undrained.
 */
const guard = Effect.fn("LocalEngine.guard")(function* (engine: Engine, call: OnlineCall) {
  // a write from a tab whose user signed out, switched or lost the session could land under
  // another user's cookie; one racing this tab's own sign-in waits for it instead
  if (!isReadOnly(call)) yield* EngineContext.settled(engine);
  const state = yield* Ref.get(engine.session);
  if (!isReadOnly(call) && (state._tag !== "Active" || state.paused))
    return yield* UiError.signedOut;
  const touched = touchedAggregates(call);
  if (touched.aggregates.length === 0) return;
  const scopes = yield* EngineContext.userScopes(engine).pipe(
    Effect.catch((error) =>
      Effect.logWarning("Guard could not list the user's scopes", error).pipe(
        Effect.andThen(Effect.fail(UiError.pendingSync)),
      ),
    ),
  );
  for (const scope of scopes) {
    const rows = yield* openStorage(engine, scope).pipe(
      Effect.flatMap((storage) => storage.readOutbox),
      Effect.catch((error) =>
        Effect.logWarning("Guard could not read the outbox", error).pipe(
          Effect.andThen(Effect.fail(UiError.pendingSync)),
        ),
      ),
    );
    if (collides(scope, touched, rows)) return yield* Effect.fail(UiError.pendingSync);
  }
});

export const Intents = { storageScope, outbox, discard, resolve, guard, drainLater } as const;
