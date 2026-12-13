/**
 * The drainer (ADR-0014 "Outbox intents"): one per scope, holding the scope's exclusive lock.
 * Each step is two outbox transactions around one network call: pick the next head and mark it
 * in flight (persisting `firstSentAt` before the send), then settle its reply. No transaction
 * spans the network call (invariant 1).
 */

import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";

import { UiError } from "../../api/errors";
import { CachePlanner } from "../cache";
import { type IntentOutcome, OutboxReducer, type SettleEffect } from "../outbox";
import type { LockOutcome, RecordConfirmations, ScopeStorage, SendResult } from "../ports";
import { databaseName, type Intent, isCreateKind, type StorageScope } from "../schema";
import { INTENT_SPECS } from "../specs";
import { isGettable } from "./codecs";
import { type Engine, EngineContext } from "./context";
import { Lookups } from "./lookups";
import { Revoke } from "./revoke";
import { type Dispatch, Sync } from "./sync";

const { cursorBefore, guardCache, openStorage, publish, tagRead } = EngineContext;

/** Bounds one drain so a misbehaving server cannot pin the lock forever. */
const MAX_STEPS = 200;

// A peer may still be editing the row. Never persist the response body or broadcast identifiers.
const confirmedRecords = (
  current: RecordConfirmations,
  intent: Intent,
  outcome: IntentOutcome,
): RecordConfirmations | undefined => {
  const collection = INTENT_SPECS[intent.kind].collection;
  if (
    (collection !== "priceListItems" && collection !== "expenses") ||
    outcome._tag !== "Confirmed" ||
    outcome.reply.revision === null
  )
    return;
  const { id, revision } = outcome.reply;
  const acknowledgement: RecordConfirmations[number] = {
    collection,
    intentId: intent.id,
    id,
    revision,
  };
  const createIntentId = isCreateKind(intent.kind) ? intent.id : intent.createIntentId;
  const entry =
    createIntentId === undefined ? acknowledgement : { ...acknowledgement, createIntentId };
  return [...current.slice(-199), entry];
};

export interface Drained {
  readonly intentId: string;
  readonly outcome: IntentOutcome;
  /** The live failure of this send, for an interactive caller; never persisted. */
  readonly error: UiError | null;
}

const workspaceOf = (scope: StorageScope): string | null =>
  scope._tag === "Workspace" ? scope.workspaceId : null;

/** The current record after a 412, guarded and tagged like a read (`LocalEngine.refetch`). */
const fetchCurrent = Effect.fn("LocalEngine.fetchCurrent")(
  function* (engine: Engine, scope: StorageScope, storage: ScopeStorage, intent: Intent) {
    const collection = INTENT_SPECS[intent.kind].collection;
    const workspaceId = workspaceOf(scope);
    if (collection === null || !isGettable(collection) || workspaceId === null) return;
    if (intent.target?._tag !== "Server") return;
    const readAt = yield* cursorBefore(scope, storage);
    const sent = yield* Sync.dispatch(engine, scope);
    const reply = yield* engine.remote
      .get(workspaceId, collection, intent.target.id)
      .pipe(Effect.tapError((error) => Sync.invalidateAccess(engine, sent, error)));
    if (reply._tag === "Gone") return;
    const now = yield* engine.clock.now;
    const plan = CachePlanner.planRecord(
      collection,
      intent.target.id,
      reply.revision,
      reply.body,
      now,
    );
    yield* guardCache(engine, scope, storage).commitCache(tagRead(plan, readAt));
    yield* publish(engine, { _tag: "Cache", scope, collections: [collection] });
  },
  (effect) => Effect.ignore(effect),
);

/**
 * Applies one settle effect. A reply's CacheWrite is tagged with the cursor read before the send
 * (`sentAt`) and dropped once the tab paused, like a read (formal/local-outbox/LocalCache.tla).
 */
const runEffect = Effect.fn("LocalEngine.runEffect")(
  function* (
    engine: Engine,
    scope: StorageScope,
    storage: ScopeStorage,
    intent: Intent,
    effect: SettleEffect,
    sentAt: Option.Option<string | null>,
    dispatch: Dispatch,
  ) {
    switch (effect._tag) {
      case "CacheWrite": {
        const now = yield* engine.clock.now;
        const plan = CachePlanner.planRecord(
          effect.collection,
          effect.id,
          effect.revision,
          effect.body,
          now,
        );
        yield* guardCache(engine, scope, storage).commitCache(
          tagRead({ ...plan, staleLists: [effect.collection] }, sentAt),
        );
        return yield* publish(engine, { _tag: "Cache", scope, collections: [effect.collection] });
      }
      case "CacheRemove":
        yield* storage.commitCache(CachePlanner.planRemove(effect.collection, effect.id));
        return yield* publish(engine, { _tag: "Cache", scope, collections: [effect.collection] });
      case "WipeCache":
        return yield* Sync.deny(engine, dispatch, "AccessLost");
      case "FetchCurrent":
        if (intent.kind === "templates.update" || intent.kind === "templates.removeSchedule")
          return yield* Lookups.refreshConflict(engine, dispatch, storage);
        return yield* fetchCurrent(engine, scope, storage, intent);
      case "NeedsSignIn":
        // a 401 means the origin's cookie is gone: same as the shell reporting a lost session
        return yield* Sync.deny(engine, dispatch, "Unauthorized");
    }
  },
  (effect) => Effect.ignore(effect),
);

/** Picks the next head and marks it in flight, in one transaction. */
const pick = (engine: Engine, storage: ScopeStorage) =>
  Effect.flatMap(engine.clock.now, (now) =>
    storage.updateOutbox((rows) => {
      const expired = OutboxReducer.expire(rows, now);
      return Option.match(OutboxReducer.next(expired, now), {
        onNone: () => [expired, Option.none<Intent>()] as const,
        onSome: (intent) =>
          [OutboxReducer.begin(expired, intent.id, now), Option.some(intent)] as const,
      });
    }),
  );

/** How long one send may take before it counts as a network failure (resent later, same key). */
const SEND_TIMEOUT = "30 seconds";

const timedOut: SendResult = { reply: { _tag: "Network" }, error: UiError.timeout };

const boundedSend = (engine: Engine, intent: Intent, targetId: string | null, dispatch: Dispatch) =>
  engine.remote
    .send(intent, targetId, Sync.stillCurrent(engine, dispatch))
    .pipe(Effect.timeoutOption(SEND_TIMEOUT), Effect.map(Option.getOrElse(() => timedOut)));

/** Keeps the latest results for writes whose drain another drain ran. */
const SETTLED_KEPT = 64;

const remember = (engine: Engine, drained: Drained) =>
  Ref.update(engine.settled, (all) => {
    const next = new Map(all).set(drained.intentId, drained);
    const overflow = next.size - SETTLED_KEPT;
    for (const key of Arr.take([...next.keys()], Math.max(overflow, 0))) next.delete(key);
    return next;
  });

const denied = ({ reply }: SendResult) =>
  reply._tag === "Http" && (reply.status === 401 || (reply.status === 404 && reply.lostWorkspace));

const requeued = (intent: Intent) => {
  const drained: Drained = {
    intentId: intent.id,
    outcome: { _tag: "Pending", state: { _tag: "Queued" } },
    error: null,
  };
  return { drained, halt: true };
};

// Activation can start while reading the checkpoint. Recheck the picked scope
// and capture the session together, releasing the permit before network I/O.
const prepareSend = Effect.fn("LocalEngine.prepareSend")(
  function* (engine: Engine, scope: StorageScope, intent: Intent) {
    const dispatch = yield* Sync.dispatch(engine, scope);
    // Connectivity can change during the pick, and the session can end during the probe.
    if (
      (yield* engine.coordination.online) &&
      (yield* Sync.stillCurrent(engine, dispatch)) &&
      (yield* EngineContext.mayCache(engine, scope)) &&
      !(yield* Ref.get(engine.paused))
    )
      return dispatch;
    // Sign-out may already have dropped the database. Only undo a retained pick.
    yield* Revoke.withListed(engine, scope, (storage) =>
      storage.updateOutbox((rows) => [OutboxReducer.cancelBegin(rows, intent), undefined] as const),
    );
    yield* publish(engine, { _tag: "Outbox", scope });
    return null;
  },
  (effect, engine) => engine.activation.withPermits(1)(effect),
);

const step = Effect.fn("LocalEngine.step")(function* (
  engine: Engine,
  scope: StorageScope,
  storage: ScopeStorage,
  intent: Intent,
) {
  yield* publish(engine, { _tag: "Outbox", scope });
  const targetId = intent.target?._tag === "Server" ? intent.target.id : null;
  const sentAt = yield* cursorBefore(scope, storage);
  const dispatch = yield* prepareSend(engine, scope, intent);
  if (dispatch === null) return requeued(intent);
  const sent = yield* boundedSend(engine, intent, targetId, dispatch);
  const finish = settleSend(engine, storage, intent, sentAt, dispatch, sent);
  return yield* denied(sent) ? engine.activation.withPermits(1)(finish) : finish;
});

// The activation permit excludes local resume. Peer resume and enqueue share the
// admission lock. Release admission before cleanup, which takes that lock itself.
const settleSend = Effect.fn("LocalEngine.settleSend")(function* (
  engine: Engine,
  storage: ScopeStorage,
  intent: Intent,
  sentAt: Option.Option<string | null>,
  dispatch: Dispatch,
  sent: SendResult,
) {
  const { scope } = dispatch;
  const settle = Effect.gen(function* () {
    // A superseded denial must not block newer edits or miss an already completed sign-in.
    // Recover the sole in-flight row under the drain lock, retaining its original key.
    if (denied(sent) && !(yield* Sync.stillCurrent(engine, dispatch))) {
      return yield* storage.updateOutbox((rows) => [OutboxReducer.recover(rows), null] as const);
    }
    const now = yield* engine.clock.now;
    return yield* storage.updateOutbox((rows, confirmations) => {
      const result = OutboxReducer.settle(rows, intent.id, sent.reply, now);
      return [
        result.outbox,
        result,
        confirmedRecords(confirmations, intent, result.outcome),
      ] as const;
    });
  });
  const settled = yield* denied(sent)
    ? EngineContext.withAdmission(engine, [scope], settle)
    : settle;
  if (settled === null) {
    yield* publish(engine, { _tag: "Outbox", scope });
    return requeued(intent);
  }
  yield* publish(engine, { _tag: "Outbox", scope });
  yield* Effect.forEach(
    settled.effects,
    (effect) => runEffect(engine, scope, storage, intent, effect, sentAt, dispatch),
    { concurrency: 1, discard: true },
  );
  yield* Lookups.confirmed(engine, dispatch, intent, sent.reply, sentAt);
  const drained: Drained = { intentId: intent.id, outcome: settled.outcome, error: sent.error };
  return {
    drained,
    halt:
      sent.reply._tag === "Network" || Arr.some(settled.effects, (e) => e._tag === "NeedsSignIn"),
  };
});

const mayDrain = EngineContext.mayCache;

/** Drains a scope while this tab holds its lock. In-flight rows left by a dead holder resend. */
const drainHeld = Effect.fn("LocalEngine.drainHeld")(function* (
  engine: Engine,
  scope: StorageScope,
) {
  // opening a dropped database would recreate it: check before the first transaction
  if (!(yield* mayDrain(engine, scope))) return Arr.empty<Drained>();
  const storage = yield* openStorage(engine, scope);
  const now = yield* engine.clock.now;
  const moved = yield* storage.updateOutbox((rows) => {
    const next = OutboxReducer.expire(OutboxReducer.recover(rows), now);
    return [next, !Arr.every(next, (intent, i) => intent.state === rows[i]?.state)] as const;
  });
  // recovered or expired rows change what the shell counts and shows
  if (moved) yield* publish(engine, { _tag: "Outbox", scope });
  const results: Array<Drained> = [];
  for (let i = 0; i < MAX_STEPS; i++) {
    if (!(yield* mayDrain(engine, scope))) break;
    // Activation and manual drains can run offline. Picking starts the replay window.
    if (!(yield* engine.coordination.online)) break;
    const picked = yield* pick(engine, storage);
    if (Option.isNone(picked)) break;
    const { drained, halt } = yield* step(engine, scope, storage, picked.value);
    yield* remember(engine, drained);
    results.push(drained);
    if (halt) break;
  }
  return Arr.fromIterable(results);
});

/**
 * Drains one scope under its Web Lock. `wait: false` returns `Busy` when another tab drains it;
 * without Web Locks nothing drains (`Unsupported`), because nothing was queued.
 */
const drainScope = (
  engine: Engine,
  scope: StorageScope,
  options: { readonly wait: boolean },
): Effect.Effect<LockOutcome<ReadonlyArray<Drained>>> =>
  engine.drainGate
    .withPermits(1)(
      engine.coordination.withLock(databaseName(scope), options, drainHeld(engine, scope)),
    )
    .pipe(Effect.orElseSucceed((): LockOutcome<ReadonlyArray<Drained>> => ({ _tag: "Busy" })));

export const Drainer = { drainScope, boundedSend } as const;
