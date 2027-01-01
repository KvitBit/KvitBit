/**
 * `LocalStore.write` (ADR-0014 "What may be written offline"). With Web Locks and a signed-in
 * user, a write becomes a persisted intent and drains at once when online; the caller sees the
 * server's answer, or `Queued` when it cannot drain now. Without Web Locks, signed out, or in
 * read-only mode, nothing is persisted: the write goes straight to the server (fail closed).
 */

import { NotFound } from "@kvitbit/domain/contract";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";

import { UiError } from "../../api/errors";
import { baseKey, editBase } from "../editBase";
import { type NewIntent, OutboxReducer } from "../outbox";
import type { ScopeStorage, SendResult } from "../ports";
import type { CachedCollection, Intent, IntentKind, StorageScope } from "../schema";
import {
  aggregateKey,
  INTENT_SPECS,
  serverAggregate,
  type WriteInput,
  type WriteValue,
} from "../specs";
import type { Written } from "../store";
import { KIND_OPS, type KindOps } from "./codecs";
import { type Engine, EngineContext, isEphemeralSession } from "./context";
import type { Drained } from "./drain";
import { Drainer } from "./drain";
import { Lookups } from "./lookups";
import { type Dispatch, Sync } from "./sync";
import { Tracking } from "./tracking";

const { openStorage, publish } = EngineContext;

/** How long an interactive write waits for its drain before answering `Queued`. */
const INTERACTIVE_WAIT = "10 seconds";

type Ops<K extends IntentKind> = KindOps<WriteInput<K>, WriteValue<K>>;

const failureOf = (drained: Drained | null, fallback: UiError): UiError =>
  drained?.error ?? fallback;

/** Logs an encode or decode failure, a client defect, before reporting it as unexpected. */
const unexpectedAfter =
  (message: string) =>
  <E>(error: E): Effect.Effect<never, UiError> =>
    Effect.logWarning(message, error).pipe(Effect.andThen(Effect.fail(UiError.unexpected())));

const decodeConfirmed = <K extends IntentKind>(
  ops: Ops<K>,
  intentId: string,
  body: Intent["payload"],
): Effect.Effect<Written<K>, UiError> =>
  ops.decodeValue(body).pipe(
    Effect.map((value): Written<K> => ({ _tag: "Confirmed", intentId, value })),
    Effect.catch(unexpectedAfter("Confirmed write body did not decode")),
  );

const invalidateDirect = Effect.fn("LocalEngine.invalidateDirect")(function* (
  engine: Engine,
  dispatch: Dispatch,
  { reply, error }: SendResult,
) {
  if (reply._tag !== "Http") return;
  if (reply.status === 401) return yield* Sync.deny(engine, dispatch, "Unauthorized");
  if (reply.status !== 404 || dispatch.scope._tag !== "Workspace") return;
  if (!(reply.lostWorkspace || (error?._tag === "NotFound" && error.entity === "Workspace")))
    return;
  yield* Sync.deny(engine, dispatch, "AccessLost");
});

const decodeJsonRecord = Schema.decodeUnknownOption(Schema.Record(Schema.String, Schema.Json));

const existingPayloadId = (payload: Schema.Json): string | null =>
  Option.match(decodeJsonRecord(payload), {
    onNone: () => null,
    onSome: (record) => (Predicate.isString(record["id"]) ? record["id"] : null),
  });

const withCreateId = (payload: Schema.Json, id: string): Schema.Json =>
  Option.match(decodeJsonRecord(payload), {
    onNone: () => payload,
    onSome: (record) => ({ ...record, id }),
  });

/** One send with no outbox row: Web Locks missing, a shared device, or storage unusable. */
const sendDirect = <K extends IntentKind>(
  engine: Engine,
  kind: K,
  input: WriteInput<K>,
  scope: StorageScope,
): Effect.Effect<Written<K>, UiError> =>
  Effect.gen(function* () {
    const ops: Ops<K> = KIND_OPS[kind];
    const target = ops.target(input);
    if (target?._tag === "Pending" || revisionMissing(kind, ops, input)) {
      return yield* Effect.fail(UiError.unexpected());
    }
    const payload = yield* ops
      .encode(input)
      .pipe(Effect.catch(unexpectedAfter("Direct write input did not encode")));
    const id = yield* engine.clock.uuid;
    const now = yield* engine.clock.now;
    const intent: Intent = {
      id,
      kind,
      scope,
      aggregate: ops.aggregate(input) ?? aggregateKey.pending(id),
      target,
      requestKey: ops.requestKey(input) ?? (yield* engine.clock.uuid),
      expectedRevision: ops.expectedRevision(input),
      payload,
      attempts: 1,
      firstSentAt: now,
      createdAt: now,
      seq: 0,
      state: { _tag: "InFlight", since: now },
    };
    const dispatch = yield* Sync.dispatch(engine, scope);
    const sent = yield* Drainer.boundedSend(
      engine,
      intent,
      target?._tag === "Server" ? target.id : null,
      dispatch,
    );
    if (sent.reply._tag === "Ok") {
      if (scope._tag === "Workspace")
        yield* Effect.forkIn(Lookups.syncWorkspace(engine, scope.workspaceId), engine.fibers);
      else yield* Lookups.confirmed(engine, dispatch, intent, sent.reply, Option.none());
      return yield* decodeConfirmed(ops, id, sent.reply.body);
    }
    yield* engine.activation.withPermits(1)(invalidateDirect(engine, dispatch, sent));
    const fallback =
      sent.reply._tag === "Network" ? UiError.offline : UiError.unexpected(sent.reply.status);
    return { _tag: "Rejected", intent: null, error: sent.error ?? fallback };
  });

const stampOpen = (storage: ScopeStorage, now: number) =>
  storage
    .updateLostAt((current) => (Option.isSome(current) ? current : Option.some(now)))
    .pipe(Effect.mapError(EngineContext.storageFailure));

/** Where admission ended: queued (or a duplicate), an orphan edit, or no queue to admit into. */
type Admission =
  | { readonly _tag: "Queued"; readonly intent: Intent }
  | { readonly _tag: "Orphan" }
  | { readonly _tag: "Direct" }
  | { readonly _tag: "SignedOut" };

const admit = (storage: ScopeStorage, draft: NewIntent, now: number) =>
  storage
    .updateOutbox((rows): readonly [ReadonlyArray<Intent>, Admission] => {
      const admission = OutboxReducer.admit(rows, draft);
      if (admission._tag === "Duplicate")
        return [rows, { _tag: "Queued", intent: admission.intent }];
      if (admission._tag === "Orphan") return [rows, { _tag: "Orphan" }];
      const enqueued = OutboxReducer.enqueue(rows, draft, now);
      return [enqueued.outbox, { _tag: "Queued", intent: enqueued.intent }];
    })
    .pipe(Effect.mapError(EngineContext.storageFailure));

// A refresh may have overtaken the editor. Never present a different revision as its original.
const pinBase = Effect.fn("LocalEngine.pinBase")(function* (
  engine: Engine,
  storage: ScopeStorage,
  draft: NewIntent,
) {
  if (
    draft.expectedRevision === null ||
    draft.target?._tag !== "Server" ||
    INTENT_SPECS[draft.kind].conflictStrategy !== "review"
  )
    return draft;
  const collection = draft.kind === "contacts.update" ? "contacts" : "documents";
  const key = baseKey(draft.scope)(collection, draft.target.id, draft.expectedRevision);
  const base = (yield* Ref.get(engine.push.editBases)).get(key);
  if (base !== undefined) return { ...draft, base };
  const record = yield* storage
    .readRecord(collection, draft.target.id)
    .pipe(Effect.orElseSucceed(() => Option.none()));
  if (Option.isNone(record) || record.value.revision !== draft.expectedRevision) return draft;
  return { ...draft, base: editBase(draft.kind)(record.value.body) };
});

const prepareCreate = Effect.fn("LocalEngine.prepareCreate")(function* (
  engine: Engine,
  kind: IntentKind,
  encoded: Schema.Json,
) {
  const minted = existingPayloadId(encoded) ?? (yield* engine.clock.uuid);
  return {
    payload: withCreateId(encoded, minted),
    aggregate: serverAggregate({ kind, id: minted }),
  };
});

/**
 * Admits the intent holding the scope's admission lock, which sign-out and every drop hold: the
 * tab's user is checked again inside it, and storage is opened only then, so a tab another sign-in
 * or sign-out overtook neither queues for the wrong account nor recreates a dropped database.
 */
const enqueueIntent = <K extends IntentKind>(
  engine: Engine,
  kind: K,
  input: WriteInput<K>,
  scope: StorageScope,
): Effect.Effect<Admission, UiError> =>
  Effect.gen(function* () {
    const ops: Ops<K> = KIND_OPS[kind];
    const encoded = yield* ops
      .encode(input)
      .pipe(Effect.catch(unexpectedAfter("Queued write input did not encode")));
    const id = yield* engine.clock.uuid;
    const requestKey = ops.requestKey(input) ?? (yield* engine.clock.uuid);
    const now = yield* engine.clock.now;
    const prepared = INTENT_SPECS[kind].isCreate
      ? yield* prepareCreate(engine, kind, encoded)
      : { payload: encoded, aggregate: ops.aggregate(input) };
    const initial: NewIntent = {
      id,
      kind,
      scope,
      aggregate: prepared.aggregate,
      target: ops.target(input),
      requestKey,
      expectedRevision: ops.expectedRevision(input),
      payload: prepared.payload,
    };
    const admitted = yield* EngineContext.withAdmission(
      engine,
      [scope],
      Effect.gen(function* () {
        const stored = yield* EngineContext.storedUser(engine);
        if (!Option.contains(stored, scope.userId)) return { _tag: "SignedOut" } as const;
        if (scope._tag === "Workspace" && (yield* Tracking.access(engine, scope)) !== "allowed")
          return yield* NotFound.make({ entity: "Workspace", id: scope.workspaceId });
        const storage = yield* Effect.option(openStorage(engine, scope));
        if (Option.isNone(storage)) return { _tag: "Direct" } as const;
        const pinned = yield* pinBase(engine, storage.value, initial);
        const admission = yield* admit(storage.value, pinned, now);
        // queued while the session is gone: the database may be new, so start its clock
        if ((yield* Ref.get(engine.session)).paused) yield* stampOpen(storage.value, now);
        return admission;
      }),
    );
    return admitted;
  });

/**
 * The answer once the drain reached the intent. `Blocked` and `Stale` stay in the outbox: the
 * page decides (council: the engine never withdraws an intent on its own).
 */
const answer = <K extends IntentKind>(
  kind: K,
  intent: Intent,
  drained: Drained | null,
): Effect.Effect<Written<K>, UiError> => {
  const ops: Ops<K> = KIND_OPS[kind];
  if (drained === null) return Effect.succeed({ _tag: "Queued", intent });
  const outcome = drained.outcome;
  if (outcome._tag === "Confirmed") return decodeConfirmed(ops, intent.id, outcome.reply.body);
  if (outcome._tag === "Gone") return Effect.succeed({ _tag: "Queued", intent });
  const state = outcome.state;
  const settled = { ...intent, state };
  const error = failureOf(drained, UiError.unexpected());
  if (state._tag === "Stale") return Effect.succeed({ _tag: "Stale", intent: settled, error });
  if (state._tag === "Blocked") return Effect.succeed({ _tag: "Rejected", intent: settled, error });
  return Effect.succeed({ _tag: "Queued", intent: settled });
};

const addAwaited = (engine: Engine, intentId: string) =>
  Ref.update(engine.awaited, (current) => {
    const next = new Map(current);
    next.set(intentId, (current.get(intentId) ?? 0) + 1);
    return next;
  });

const releaseAwaited = (
  engine: Engine,
  scope: StorageScope,
  intentId: string,
  collections: ReadonlyArray<CachedCollection>,
) =>
  Ref.modify(engine.awaited, (current): readonly [boolean, ReadonlyMap<string, number>] => {
    const count = current.get(intentId);
    if (count === undefined) return [false, current];
    const next = new Map(current);
    if (count > 1) {
      next.set(intentId, count - 1);
      return [false, next];
    }
    next.delete(intentId);
    return [true, next];
  }).pipe(
    Effect.flatMap((removed) =>
      Effect.when(
        EngineContext.announce(engine, { _tag: "Outbox", scope, collections }),
        Effect.succeed(removed),
      ),
    ),
  );

const waitForDrain = Effect.fn("LocalEngine.waitDrain")(
  function* (
    engine: Engine,
    scope: StorageScope,
    intentId: string,
    _collections: ReadonlyArray<CachedCollection>,
    _done: Deferred.Deferred<Drained | null>,
  ) {
    const drain = yield* Effect.forkIn(
      Drainer.drainScope(engine, scope, { wait: true }),
      engine.fibers,
    );
    yield* Fiber.join(drain).pipe(Effect.timeoutOption(INTERACTIVE_WAIT));
    const settled = yield* Ref.get(engine.settled);
    return settled.get(intentId) ?? null;
  },
  (effect, engine, scope, intentId, collections, done) =>
    effect.pipe(
      Effect.ensuring(releaseAwaited(engine, scope, intentId, collections)),
      Effect.flatMap((result) => Deferred.succeed(done, result)),
      Effect.onInterrupt(() => Deferred.succeed(done, null)),
      Effect.asVoid,
    ),
);

const publishAndForkWait = Effect.fn("LocalEngine.publishAndForkWait")(function* (
  engine: Engine,
  scope: StorageScope,
  intentId: string,
  collections: ReadonlyArray<CachedCollection>,
) {
  yield* addAwaited(engine, intentId);
  yield* publish(engine, { _tag: "Outbox", scope, collections });
  const done = yield* Deferred.make<Drained | null>();
  const wait = waitForDrain(engine, scope, intentId, collections, done);
  const fiber = yield* Effect.forkIn(wait, engine.fibers, { startImmediately: true });
  // If `engine.fibers` was already closed, `forkIn` returns an already-interrupted fiber
  // without running `wait` or its ensuring finalizer; clean up here instead of hanging.
  if (fiber.pollUnsafe() !== undefined && !(yield* Deferred.isDone(done))) {
    yield* releaseAwaited(engine, scope, intentId, collections);
    return Option.none<Deferred.Deferred<Drained | null>>();
  }
  return Option.some(done);
});

/**
 * Publishes the queued intent, marks it awaited, and forks its drain + bounded `INTERACTIVE_WAIT`
 * in `engine.fibers` atomically with respect to caller interruption, so interrupting the caller
 * between `addAwaited` and the fork can never leak the lease or skip starting the drain.
 */
const publishAndDrain = (
  engine: Engine,
  scope: StorageScope,
  intentId: string,
  collections: ReadonlyArray<CachedCollection>,
): Effect.Effect<Drained | null> =>
  Effect.uninterruptibleMask((restore) =>
    Effect.flatMap(
      publishAndForkWait(engine, scope, intentId, collections),
      Option.match({
        onNone: () => Effect.succeed<Drained | null>(null),
        onSome: (done) => restore(Deferred.await(done)),
      }),
    ),
  );

const queued = <K extends IntentKind>(
  engine: Engine,
  kind: K,
  input: WriteInput<K>,
  scope: StorageScope,
): Effect.Effect<Written<K>, UiError> =>
  Effect.gen(function* () {
    const ops: Ops<K> = KIND_OPS[kind];
    const admitted = yield* enqueueIntent(engine, kind, input, scope);
    if (admitted._tag === "SignedOut") return yield* UiError.signedOut;
    if (admitted._tag === "Direct") {
      if ((yield* Ref.get(engine.session)).paused) return yield* UiError.signedOut;
      return yield* sendDirect(engine, kind, input, scope);
    }
    if (admitted._tag === "Orphan") {
      // A revisionless update targeting a server record with no queued predecessor cannot invent If-Match.
      if (revisionMissing(kind, ops, input)) return yield* Effect.fail(UiError.unexpected());
      // The pending create it names already left the outbox: the page re-reads the record.
      return { _tag: "Rejected", intent: null, error: UiError.pendingSync };
    }
    const intent = admitted.intent;
    const collection = INTENT_SPECS[kind].collection;
    const collections: ReadonlyArray<CachedCollection> = collection === null ? [] : [collection];
    const online = yield* engine.coordination.online;
    const paused = (yield* Ref.get(engine.session)).paused;
    if (!(online && !paused)) {
      yield* publish(engine, { _tag: "Outbox", scope, collections });
      return { _tag: "Queued", intent };
    }
    const drained = yield* publishAndDrain(engine, scope, intent.id, collections);
    return yield* answer(kind, intent, drained);
  });

/**
 * An update without an expected revision is valid only behind an undrained intent on its
 * aggregate or for an unrevisioned idempotent PATCH; against a standalone revisioned server
 * record it would skip the 412 check.
 */
const revisionMissing = <K extends IntentKind>(
  kind: K,
  ops: Ops<K>,
  input: WriteInput<K>,
): boolean => {
  if (INTENT_SPECS[kind].conflictStrategy === "idempotent") return false;
  const target = ops.target(input);
  return target?._tag === "Server" && ops.expectedRevision(input) === null;
};

/** The tab's session and read-only flag as one read. */
const sessionNow = (engine: Engine) =>
  Effect.all([Ref.get(engine.session), Ref.get(engine.readOnly)], { concurrency: 1 });

const write = <K extends IntentKind>(
  engine: Engine,
  kind: K,
  input: WriteInput<K>,
): Effect.Effect<Written<K>, UiError> =>
  Effect.gen(function* () {
    const ops: Ops<K> = KIND_OPS[kind];
    yield* EngineContext.settled(engine);
    const [state, readOnly] = yield* sessionNow(engine);
    if (state._tag !== "Active") return yield* UiError.signedOut;
    const scope = ops.scopeOf(state.userId, input);
    if (!isEphemeralSession(state) && engine.coordination.locksAvailable && !readOnly) {
      return yield* queued(engine, kind, input, scope);
    }
    // a paused tab's cookie may already be another user's: nothing leaves it directly
    if (state.paused) return yield* UiError.signedOut;
    return yield* sendDirect(engine, kind, input, scope);
  });

export const Writes = { write, sendDirect } as const;
