/**
 * `LocalStore.write` (ADR-0014 "What may be written offline"). With Web Locks and a signed-in
 * user, a write becomes a persisted intent and drains at once when online; the caller sees the
 * server's answer, or `Queued` when it cannot drain now. Without Web Locks, signed out, or in
 * read-only mode, nothing is persisted: the write goes straight to the server (fail closed).
 */

import { NotFound } from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";

import { UiError } from "../../api/errors";
import { baseKey, editBase } from "../editBase";
import { type NewIntent, OutboxReducer } from "../outbox";
import type { RecordConfirmations, ScopeStorage, SendResult } from "../ports";
import {
  type Intent,
  type IntentKind,
  isReviewKind,
  isUnrevisionedKind,
  type StorageScope,
} from "../schema";
import { aggregateKey, type WriteInput, type WriteValue } from "../specs";
import type { Written } from "../store";
import { KIND_OPS, type KindOps } from "./codecs";
import { type Engine, EngineContext } from "./context";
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

// A retained follower can prove its original create even after the create
// acknowledgement expires. Unrelated records and cached revisions never qualify.
interface Predecessor {
  readonly id: string;
  readonly revision: number | null;
  readonly createIntentId?: string | undefined;
}

const matchesTarget = (target: NonNullable<NewIntent["target"]>, row: Predecessor) =>
  target._tag === "Pending" ? row.createIntentId === target.intentId : row.id === target.id;

const queuedPredecessor = (
  rows: readonly Intent[],
  kind: IntentKind,
  after: string | undefined,
): Predecessor | undefined => {
  const prior = Option.getOrUndefined(
    Arr.findFirst(rows, (row) => row.id === after && row.kind === kind),
  );
  if (prior?.target?._tag !== "Server") return;
  // enqueue chains behind this row and fills the revision only once it confirms.
  return { id: prior.target.id, revision: null, createIntentId: prior.createIntentId };
};

const followRecord = (draft: NewIntent, previous: Predecessor): NewIntent => {
  const server = { _tag: "Server", id: previous.id } as const;
  const linked =
    previous.createIntentId === undefined
      ? draft
      : { ...draft, createIntentId: previous.createIntentId };
  const known = draft.expectedRevision;
  const revision = previous.revision;
  return {
    ...linked,
    target: server,
    expectedRevision: known === null || revision === null ? revision : Math.max(known, revision),
    aggregate:
      draft.kind === "expenses.edit" ? aggregateKey.expense(server) : aggregateKey.item(server),
  };
};

// Settlement history may roll over between the editor's scoped lookup and
// admission. Preserve that identity alongside the already resolved server pair.
const withResolvedCreate = (draft: NewIntent, createIntentId: string | undefined): NewIntent =>
  createIntentId !== undefined && draft.target?._tag === "Server" && draft.expectedRevision !== null
    ? { ...draft, createIntentId }
    : draft;

// Lookup and enqueue share the transaction with settlement. A predecessor may
// have advanced from pending create to server target to confirmed since lookup.
const followPredecessor = (
  draft: NewIntent,
  rows: readonly Intent[],
  proofs: RecordConfirmations,
  after: string | undefined,
): NewIntent => {
  const target = draft.target;
  if (target === null || (draft.kind !== "priceList.update" && draft.kind !== "expenses.edit"))
    return draft;
  const collection = draft.kind === "priceList.update" ? "priceListItems" : "expenses";
  const lookup = (key: string | undefined) =>
    Option.getOrUndefined(
      Arr.findFirst(proofs, (row) => row.intentId === key && row.collection === collection),
    );
  const previous = queuedPredecessor(rows, draft.kind, after) ?? lookup(after);
  if (previous !== undefined && matchesTarget(target, previous))
    return followRecord(draft, previous);
  if (target._tag === "Server") return draft;
  const created = lookup(target.intentId);
  return created?.createIntentId === target.intentId ? followRecord(draft, created) : draft;
};

/** Where admission ended: queued (or a duplicate), an orphan edit, or no queue to admit into. */
type Admission =
  | { readonly _tag: "Queued"; readonly intent: Intent }
  | { readonly _tag: "Orphan" }
  | { readonly _tag: "Direct" }
  | { readonly _tag: "SignedOut" };

const admit = (
  storage: ScopeStorage,
  initial: NewIntent,
  input: WriteInput<IntentKind>,
  now: number,
) =>
  storage
    .updateOutbox((rows, proofs): readonly [ReadonlyArray<Intent>, Admission] => {
      const draft = followPredecessor(
        withResolvedCreate(
          initial,
          "resolvedCreateId" in input ? input.resolvedCreateId : undefined,
        ),
        rows,
        proofs,
        "afterIntentId" in input ? input.afterIntentId : undefined,
      );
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
    !isReviewKind(draft.kind)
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
    const payload = yield* ops.encode(input).pipe(Effect.mapError(() => UiError.unexpected()));
    const id = yield* engine.clock.uuid;
    const requestKey = ops.requestKey(input) ?? (yield* engine.clock.uuid);
    const now = yield* engine.clock.now;
    const initial = {
      id,
      kind,
      scope,
      aggregate: ops.aggregate(input),
      target: ops.target(input),
      requestKey,
      expectedRevision: ops.expectedRevision(input),
      payload,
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
        const admission = yield* admit(storage.value, pinned, input, now);
        // queued while the session is gone: the database may be new, so start its clock
        if (yield* Ref.get(engine.paused)) yield* stampOpen(storage.value, now);
        return admission;
      }),
    );
    if (admitted._tag === "Queued") yield* publish(engine, { _tag: "Outbox", scope });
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
  kind: K,
  input: WriteInput<K>,
  scope: StorageScope,
): Effect.Effect<Written<K>, UiError> =>
  Effect.gen(function* () {
    const admitted = yield* enqueueIntent(engine, kind, input, scope);
    if (admitted._tag === "SignedOut") return yield* UiError.signedOut;
    if (admitted._tag === "Direct") {
      if (yield* Ref.get(engine.paused)) return yield* UiError.signedOut;
      return yield* sendDirect(engine, kind, input, scope);
    }
    // the pending create it names already left the outbox: the page re-reads the record
    if (admitted._tag === "Orphan") {
      return { _tag: "Rejected", intent: null, error: UiError.pendingSync };
    }
    const intent = admitted.intent;
    if (!(yield* engine.coordination.online)) return { _tag: "Queued", intent };
    const drained = yield* drainFor(engine, scope, intent.id);
    return yield* answer(kind, intent, drained);
  });

/**
 * An update without an expected revision is valid only behind a queued create (its revision
 * comes from the create's reply) or for an unrevisioned idempotent PATCH; against a revisioned
 * server record it would skip the 412 check.
 */
const revisionMissing = <K extends IntentKind>(
  kind: K,
  ops: Ops<K>,
  input: WriteInput<K>,
): boolean => {
  if (isUnrevisionedKind(kind)) return false;
  const target = ops.target(input);
  return target?._tag === "Server" && ops.expectedRevision(input) === null;
};

/** The tab's session as one read: user, shared-device flag, pause and read-only mode. */
const sessionNow = (engine: Engine) =>
  Effect.all(
    [
      Ref.get(engine.user),
      Ref.get(engine.ephemeral),
      Ref.get(engine.paused),
      Ref.get(engine.readOnly),
    ],
    { concurrency: 1 },
  );

const write = <K extends IntentKind>(
  engine: Engine,
  kind: K,
  input: WriteInput<K>,
): Effect.Effect<Written<K>, UiError> =>
  Effect.gen(function* () {
    const ops: Ops<K> = KIND_OPS[kind];
    if (revisionMissing(kind, ops, input)) return yield* Effect.fail(UiError.unexpected());
    yield* EngineContext.settled(engine);
    const [user, ephemeral, paused, readOnly] = yield* sessionNow(engine);
    if (Option.isNone(user)) return yield* UiError.signedOut;
    const scope = ops.scopeOf(user.value, input);
    if (!ephemeral && engine.coordination.locksAvailable && !readOnly) {
      return yield* queued(engine, kind, input, scope);
    }
    // a paused tab's cookie may already be another user's: nothing leaves it directly
    if (paused) return yield* UiError.signedOut;
    return yield* sendDirect(engine, kind, input, scope);
  });

export const Writes = { write, sendDirect } as const;
