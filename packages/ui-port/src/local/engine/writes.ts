/**
 * `LocalStore.write` (ADR-0014 "What may be written offline"). With Web Locks and a signed-in
 * user, a write becomes a persisted intent and drains at once when online; the caller sees the
 * server's answer, or `Queued` when it cannot drain now. Without Web Locks, signed out, or in
 * read-only mode, nothing is persisted: the write goes straight to the server (fail closed).
 */

import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";

import { UiError } from "../../api/errors";
import { OutboxReducer } from "../outbox";
import type { ScopeStorage } from "../ports";
import type { Intent, IntentKind, StorageScope } from "../schema";
import { aggregateKey, type WriteInput, type WriteValue } from "../specs";
import type { Written } from "../store";
import { KIND_OPS, type KindOps } from "./codecs";
import { type Engine, EngineContext } from "./context";
import type { Drained } from "./drain";
import { Drainer } from "./drain";

const { openStorage, publish } = EngineContext;

/** How long an interactive write waits for its drain before answering `Queued`. */
const INTERACTIVE_WAIT = "10 seconds";

type Ops<K extends IntentKind> = KindOps<WriteInput<K>, WriteValue<K>>;

const failureOf = (drained: Drained | null, fallback: UiError): UiError =>
  drained?.error ?? fallback;

const decodeConfirmed = <K extends IntentKind>(
  ops: Ops<K>,
  intentId: string,
  body: Intent["payload"],
): Effect.Effect<Written<K>, UiError> =>
  ops.decodeValue(body).pipe(
    Effect.mapBoth({
      onSuccess: (value): Written<K> => ({ _tag: "Confirmed", intentId, value }),
      onFailure: () => UiError.unexpected(),
    }),
  );

/** One send with no outbox row: Web Locks missing, signed out, or storage unusable. */
const sendDirect = <K extends IntentKind>(
  engine: Engine,
  kind: K,
  input: WriteInput<K>,
  scope: StorageScope,
): Effect.Effect<Written<K>, UiError> =>
  Effect.gen(function* () {
    const ops: Ops<K> = KIND_OPS[kind];
    const target = ops.target(input);
    if (target?._tag === "Pending") return yield* Effect.fail(UiError.unexpected());
    const payload = yield* ops.encode(input).pipe(Effect.mapError(() => UiError.unexpected()));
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
    const sent = yield* Drainer.boundedSend(
      engine,
      intent,
      target?._tag === "Server" ? target.id : null,
    );
    if (sent.reply._tag === "Ok") return yield* decodeConfirmed(ops, id, sent.reply.body);
    const fallback =
      sent.reply._tag === "Network" ? UiError.offline : UiError.unexpected(sent.reply.status);
    return { _tag: "Rejected", intent: null, error: sent.error ?? fallback };
  });

const enqueueIntent = <K extends IntentKind>(
  engine: Engine,
  storage: ScopeStorage,
  kind: K,
  input: WriteInput<K>,
  scope: StorageScope,
): Effect.Effect<Intent | null, UiError> =>
  Effect.gen(function* () {
    const ops: Ops<K> = KIND_OPS[kind];
    const payload = yield* ops.encode(input).pipe(Effect.mapError(() => UiError.unexpected()));
    const id = yield* engine.clock.uuid;
    const requestKey = ops.requestKey(input) ?? (yield* engine.clock.uuid);
    const now = yield* engine.clock.now;
    const draft = {
      id,
      kind,
      scope,
      aggregate: ops.aggregate(input),
      target: ops.target(input),
      requestKey,
      expectedRevision: ops.expectedRevision(input),
      payload,
    };
    // a sign-out holds the admission lock from its unsynced count to its drop
    const admitted = yield* EngineContext.withAdmission(
      engine,
      [scope],
      storage
        .updateOutbox((rows): readonly [ReadonlyArray<Intent>, Intent | null] => {
          const admission = OutboxReducer.admit(rows, draft);
          if (admission._tag === "Duplicate") return [rows, admission.intent];
          if (admission._tag === "Orphan") return [rows, null];
          const enqueued = OutboxReducer.enqueue(rows, draft, now);
          return [enqueued.outbox, enqueued.intent];
        })
        .pipe(Effect.mapError(EngineContext.storageFailure)),
    );
    if (admitted !== null) yield* publish(engine, { _tag: "Outbox", scope });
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

/**
 * The intent's drain result: from this drain, or from one that ran it first (a reconnect). The
 * drain runs in the engine's scope; the timeout ends only the wait, never a send in flight.
 */
const drainFor = Effect.fn("LocalEngine.drainFor")(function* (
  engine: Engine,
  scope: StorageScope,
  intentId: string,
) {
  const drain = yield* Effect.forkIn(
    Drainer.drainScope(engine, scope, { wait: true }),
    engine.fibers,
  );
  yield* Fiber.join(drain).pipe(Effect.timeoutOption(INTERACTIVE_WAIT));
  const settled = yield* Ref.get(engine.settled);
  return settled.get(intentId) ?? null;
});

const queued = <K extends IntentKind>(
  engine: Engine,
  storage: ScopeStorage,
  kind: K,
  input: WriteInput<K>,
  scope: StorageScope,
): Effect.Effect<Written<K>, UiError> =>
  Effect.gen(function* () {
    const intent = yield* enqueueIntent(engine, storage, kind, input, scope);
    // the pending create it names already left the outbox: the page re-reads the record
    if (intent === null) return { _tag: "Rejected", intent: null, error: UiError.pendingSync };
    if (!(yield* engine.coordination.online)) return { _tag: "Queued", intent };
    const drained = yield* drainFor(engine, scope, intent.id);
    return yield* answer(kind, intent, drained);
  });

/**
 * An update without an expected revision is valid only behind a queued create (its revision
 * comes from the create's reply); against a server record it would skip the 412 check.
 */
const revisionMissing = <K extends IntentKind>(ops: Ops<K>, input: WriteInput<K>): boolean => {
  const target = ops.target(input);
  return target?._tag === "Server" && ops.expectedRevision(input) === null;
};

const write = <K extends IntentKind>(
  engine: Engine,
  kind: K,
  input: WriteInput<K>,
): Effect.Effect<Written<K>, UiError> =>
  Effect.gen(function* () {
    const ops: Ops<K> = KIND_OPS[kind];
    if (revisionMissing(ops, input)) return yield* Effect.fail(UiError.unexpected());
    const user = yield* Ref.get(engine.user);
    const scope = ops.scopeOf(
      Option.getOrElse(user, () => ""),
      input,
    );
    const readOnly = yield* Ref.get(engine.readOnly);
    if (Option.isNone(user) || !engine.coordination.locksAvailable || readOnly) {
      return yield* sendDirect(engine, kind, input, scope);
    }
    const storage = yield* Effect.option(openStorage(engine, scope));
    if (Option.isNone(storage)) return yield* sendDirect(engine, kind, input, scope);
    return yield* queued(engine, storage.value, kind, input, scope);
  });

export const Writes = { write } as const;
