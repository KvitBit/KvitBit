/**
 * The pure outbox reducer (ADR-0014 "Outbox intents"): every state change of a queued intent
 * is a function from the current rows, an event and the clock to the nextIntent rows. Adapters run it
 * inside one storage transaction (`ScopeStorage.updateOutbox`), and the TLC trace replay of
 * `formal/local-outbox/` drives it directly, so it reads no clock, storage or network itself.
 */

import * as Arr from "effect/Array";
import * as Option from "effect/Option";
import * as Order from "effect/Order";
import * as Rec from "effect/Record";
import * as Schema from "effect/Schema";

import type {
  CachedCollection,
  Intent,
  IntentKind,
  IntentState,
  Reply,
  StorageScope,
  TargetRef,
} from "./schema";
import { aggregateKey, INTENT_SPECS, serverAggregate } from "./specs";

/** The server keeps a request key 24 hours (rule C3); the drainer stops replaying at 22. */
export const REPLAY_WINDOW_MS = 22 * 60 * 60 * 1000;
export const BACKOFF_BASE_MS = 1000;
/**
 * After a lost session an outbox lives until a week past its newest intent or 72 h past the
 * loss, whichever ends later (ADR-0014 "Retention").
 */
export const RETAIN_AFTER_NEWEST_MS = 168 * 60 * 60 * 1000;
export const RETAIN_AFTER_LOSS_MS = 72 * 60 * 60 * 1000;
export const BACKOFF_MAX_MS = 5 * 60 * 1000;

export type Outbox = ReadonlyArray<Intent>;

/** A new intent as the store builds it from a `WriteRequest`; ids and keys are minted outside. */
export interface NewIntent {
  readonly id: string;
  readonly kind: IntentKind;
  readonly scope: StorageScope;
  /** `null` falls back to a pending placeholder when a caller omits a pre-minted aggregate. */
  readonly aggregate: string | null;
  readonly target: TargetRef | null;
  readonly requestKey: string;
  readonly expectedRevision: number | null;
  readonly base?: Schema.Json;
  readonly payload: Schema.Json;
}

/** What the store must do after a reply, outside the outbox transaction. */
export type SettleEffect =
  | {
      readonly _tag: "CacheWrite";
      readonly collection: CachedCollection;
      readonly id: string;
      readonly revision: number;
      readonly body: Schema.Json;
    }
  | { readonly _tag: "CacheRemove"; readonly collection: CachedCollection; readonly id: string }
  /** 404 `NotFound{Workspace}`: the member lost access; drop the Workspace's cache. */
  | { readonly _tag: "WipeCache" }
  /** 412: fetch the current record to show beside the user's input. */
  | { readonly _tag: "FetchCurrent"; readonly intentId: string }
  /** 401: pause the drainer until the user signs in again. */
  | { readonly _tag: "NeedsSignIn" };

/** Where one intent ended after `settle`. */
export type IntentOutcome =
  | { readonly _tag: "Confirmed"; readonly reply: Extract<Reply, { _tag: "Ok" }> }
  | { readonly _tag: "Pending"; readonly state: IntentState }
  | { readonly _tag: "Gone" };

export interface Settled {
  readonly outbox: Outbox;
  readonly effects: ReadonlyArray<SettleEffect>;
  readonly outcome: IntentOutcome;
}

const bySeq = Order.mapInput(Order.Number, (intent: Intent) => intent.seq);

const sameScope = (a: StorageScope, b: StorageScope): boolean =>
  a._tag === b._tag &&
  a.userId === b.userId &&
  (a._tag === "Account" || (b._tag === "Workspace" && a.workspaceId === b.workspaceId));

const replace = (outbox: Outbox, updated: Intent): Outbox =>
  Arr.map(outbox, (intent) => (intent.id === updated.id ? updated : intent));

const findIntent = (outbox: Outbox, id: string): Option.Option<Intent> =>
  Arr.findFirst(outbox, (intent) => intent.id === id);

const onAggregate = (outbox: Outbox, aggregate: string): Outbox =>
  Arr.sort(
    Arr.filter(outbox, (intent) => intent.aggregate === aggregate),
    bySeq,
  );

/** Whether any undrained intent sits on one of these aggregates (online-only refusal). */
const hasUndrained = (outbox: Outbox, aggregates: ReadonlyArray<string>): boolean =>
  Arr.some(outbox, (intent) => aggregates.includes(intent.aggregate));

/** Whether a new intent may join the outbox (checked in the enqueue transaction). */
export type Admission =
  /** A create retried with the caller's key: the queued intent stands for it. */
  | { readonly _tag: "Duplicate"; readonly intent: Intent }
  /** The pending create it targets is no longer queued (confirmed or discarded). */
  | { readonly _tag: "Orphan" }
  | { readonly _tag: "Admitted" };

const admit = (outbox: Outbox, draft: NewIntent): Admission => {
  const spec = INTENT_SPECS[draft.kind];
  if (spec.isCreate) {
    const duplicate = Arr.findFirst(
      outbox,
      (row) => row.kind === draft.kind && row.requestKey === draft.requestKey,
    );
    return Option.isSome(duplicate)
      ? { _tag: "Duplicate", intent: duplicate.value }
      : { _tag: "Admitted" };
  }
  const target = draft.target;
  if (target?._tag === "Pending") {
    const hasCreate = Arr.some(
      outbox,
      (row) =>
        row.id === target.intentId &&
        INTENT_SPECS[row.kind].isCreate &&
        INTENT_SPECS[row.kind].collection === spec.collection,
    );
    return hasCreate ? { _tag: "Admitted" } : { _tag: "Orphan" };
  }
  // Unrevisioned idempotent PATCHes (`conflictStrategy: "idempotent"`) never carry If-Match.
  if (
    target?._tag === "Server" &&
    draft.expectedRevision === null &&
    spec.conflictStrategy !== "idempotent"
  ) {
    const head = draft.aggregate === null ? undefined : onAggregate(outbox, draft.aggregate)[0];
    return head !== undefined && !orphaned(outbox, head)
      ? { _tag: "Admitted" }
      : { _tag: "Orphan" };
  }
  return { _tag: "Admitted" };
};

const resolveAggregateAndTarget = (
  outbox: Outbox,
  draft: NewIntent,
): { readonly aggregate: string; readonly target: TargetRef | null } => {
  if (draft.target?._tag === "Pending") {
    const pendingId = draft.target.intentId;
    const create = Arr.findFirst(outbox, (row) => row.id === pendingId);
    const aggregate = Option.match(create, {
      onNone: () => draft.aggregate ?? aggregateKey.pending(draft.id),
      onSome: (row) => row.aggregate,
    });
    return { aggregate, target: draft.target };
  }
  const aggregate = draft.aggregate ?? aggregateKey.pending(draft.id);
  const head = onAggregate(outbox, aggregate)[0];
  if (draft.target?._tag === "Server" && head !== undefined) {
    if (INTENT_SPECS[head.kind].isCreate) {
      return { aggregate, target: { _tag: "Pending", intentId: head.id } };
    }
    if (head.target?._tag === "Pending") return { aggregate, target: head.target };
  }
  return { aggregate, target: draft.target };
};

/**
 * Appends an intent in creation order. An update behind an undrained intent on its aggregate
 * waits for that intent's confirmed revision (chaining): it never sends one the server has not
 * returned.
 */
const enqueue = (
  outbox: Outbox,
  draft: NewIntent,
  now: number,
): { readonly outbox: Outbox; readonly intent: Intent } => {
  const { aggregate, target } = resolveAggregateAndTarget(outbox, draft);
  const chained = Arr.isReadonlyArrayNonEmpty(onAggregate(outbox, aggregate));
  const seq = Arr.reduce(outbox, 0, (max, row) => Math.max(max, row.seq + 1));
  const { base, ...fields } = draft;
  const intent: Intent = {
    ...fields,
    aggregate,
    target,
    expectedRevision: chained || INTENT_SPECS[draft.kind].isCreate ? null : draft.expectedRevision,
    attempts: 0,
    firstSentAt: null,
    createdAt: now,
    seq,
    state: { _tag: "Queued" },
  };
  const pinned = chained || base === undefined ? intent : { ...intent, base };
  return { outbox: Arr.append(outbox, pinned), intent: pinned };
};

const isDue = (state: IntentState, now: number): boolean =>
  state._tag === "Queued" || (state._tag === "Backoff" && state.until <= now);

const replayExpired = (intent: Intent, now: number): boolean =>
  INTENT_SPECS[intent.kind].isCreate &&
  intent.firstSentAt !== null &&
  (now < intent.firstSentAt || now - intent.firstSentAt >= REPLAY_WINDOW_MS);

const sendable = (intent: Intent, now: number): boolean =>
  isDue(intent.state, now) &&
  !replayExpired(intent, now) &&
  intent.target?._tag !== "Pending" &&
  (INTENT_SPECS[intent.kind].conflictStrategy === "idempotent" || intent.expectedRevision !== null);

/** The heads of every aggregate, in creation order. Only a head may drain. */
const heads = (outbox: Outbox): Outbox => {
  const sorted = Arr.sort(outbox, bySeq);
  return Arr.filter(sorted, (intent) =>
    Arr.every(sorted, (other) => other.aggregate !== intent.aggregate || other.seq >= intent.seq),
  );
};

/** The nextIntent intent to send: the oldest sendable aggregate head (one drainer per scope). */
const nextIntent = (outbox: Outbox, now: number): Option.Option<Intent> =>
  Arr.findFirst(heads(outbox), (intent) => sendable(intent, now));

/** The earliest time a waiting head becomes due, for the drainer's timer. */
const nextWakeAt = (outbox: Outbox): Option.Option<number> =>
  Arr.reduce(heads(outbox), Option.none<number>(), (wake, intent) => {
    const state = intent.state;
    if (state._tag !== "Backoff") return wake;
    return wake.pipe(
      Option.match({ onNone: () => state.until, onSome: (at) => Math.min(at, state.until) }),
      Option.some,
    );
  });

/**
 * Marks an intent in flight before its send. `firstSentAt` is set once, here, and persisted
 * before the request leaves (ADR-0014); from now on its payload is frozen.
 */
const begin = (outbox: Outbox, id: string, now: number): Outbox =>
  Option.match(findIntent(outbox, id), {
    onNone: () => outbox,
    onSome: (intent) =>
      replace(outbox, {
        ...intent,
        attempts: intent.attempts + 1,
        firstSentAt: intent.firstSentAt ?? now,
        state: { _tag: "InFlight", since: now },
      }),
  });

/** Nothing reached HTTP. Undo only this pick, preserving any earlier genuine attempts. */
const cancelBegin = (outbox: Outbox, picked: Intent): Outbox =>
  Arr.map(outbox, (row) =>
    row.id === picked.id && row.state._tag === "InFlight"
      ? { ...row, state: picked.state, attempts: picked.attempts, firstSentAt: picked.firstSentAt }
      : row,
  );

/** Creates past the replay window move to `Unconfirmed`; the server may have forgotten the key. */
const expire = (outbox: Outbox, now: number): Outbox =>
  Arr.map(outbox, (intent) =>
    intent.state._tag !== "InFlight" &&
    intent.state._tag !== "Unconfirmed" &&
    replayExpired(intent, now)
      ? { ...intent, state: { _tag: "Unconfirmed" } }
      : intent,
  );

/** After a crash or a new lock holder: in-flight intents resend with the same key or revision. */
const recover = (outbox: Outbox): Outbox =>
  Arr.map(outbox, (intent) =>
    intent.state._tag === "InFlight" ? { ...intent, state: { _tag: "Queued" } } : intent,
  );

/** A new sign-in resumes intents paused by a 401. */
const resumeAfterSignIn = (outbox: Outbox): Outbox =>
  Arr.map(outbox, (intent) =>
    intent.state._tag === "NeedsSignIn" ? { ...intent, state: { _tag: "Queued" } } : intent,
  );

const backoffDelay = (attempts: number): number =>
  Math.min(BACKOFF_BASE_MS * 2 ** Math.max(0, attempts - 1), BACKOFF_MAX_MS);

/**
 * A confirmed reply: the intent leaves the outbox, followers of a create learn its confirmed
 * server target, and the next intent on the aggregate takes the confirmed revision (chaining).
 */
const confirm = (outbox: Outbox, intent: Intent, reply: Extract<Reply, { _tag: "Ok" }>): Outbox => {
  const rest = Arr.filter(outbox, (other) => other.id !== intent.id);
  const created = INTENT_SPECS[intent.kind].isCreate;
  const aggregate = created
    ? serverAggregate({ kind: intent.kind, id: reply.id })
    : intent.aggregate;
  const retargeted = Arr.map(rest, (other) =>
    created && other.target?._tag === "Pending" && other.target.intentId === intent.id
      ? {
          ...other,
          target: { _tag: "Server" as const, id: reply.id },
          aggregate,
        }
      : other,
  );
  return Option.match(Arr.head(onAggregate(retargeted, aggregate)), {
    onNone: () => retargeted,
    onSome: (follower) =>
      follower.expectedRevision === null &&
      INTENT_SPECS[follower.kind].conflictStrategy !== "idempotent" &&
      reply.revision !== null
        ? replace(retargeted, { ...follower, expectedRevision: reply.revision })
        : retargeted,
  });
};

const cacheEffects = (
  intent: Intent,
  reply: Extract<Reply, { _tag: "Ok" }>,
): ReadonlyArray<SettleEffect> => {
  const collection = INTENT_SPECS[intent.kind].collection;
  if (collection === null) return [];
  if (intent.kind === "documents.discardDraft") {
    return [{ _tag: "CacheRemove", collection, id: reply.id }];
  }
  return reply.revision === null
    ? []
    : [
        {
          _tag: "CacheWrite",
          collection,
          id: reply.id,
          revision: reply.revision,
          body: reply.body,
        },
      ];
};

const withState = (outbox: Outbox, intent: Intent, state: IntentState): Outbox =>
  replace(outbox, { ...intent, state });

/** Every intent of the scope is blocked: the member can no longer reach the Workspace. */
const blockScope = (outbox: Outbox, scope: StorageScope, preserve?: "InFlight"): Outbox =>
  Arr.map(outbox, (intent) =>
    intent.state._tag !== preserve && sameScope(intent.scope, scope)
      ? { ...intent, state: { _tag: "Blocked", reason: "lostAccess", status: 404, code: null } }
      : intent,
  );

type HttpReply = Extract<Reply, { _tag: "Http" }>;

const httpState = (reply: HttpReply, now: number, attempts: number): IntentState => {
  if (reply.status === 401) return { _tag: "NeedsSignIn" };
  if (reply.status === 412) return { _tag: "Stale", reason: "revisionChanged" };
  if (reply.status === 429 || reply.status >= 500) {
    return { _tag: "Backoff", until: now + backoffDelay(attempts) };
  }
  const reason = reply.status === 404 ? "notFound" : "rejected";
  return { _tag: "Blocked", reason, status: reply.status, code: reply.code };
};

const httpEffects = (intent: Intent, reply: HttpReply): ReadonlyArray<SettleEffect> => {
  if (reply.status === 401) return [{ _tag: "NeedsSignIn" }];
  if (reply.status === 412) return [{ _tag: "FetchCurrent", intentId: intent.id }];
  return [];
};

/**
 * A 4xx answers without creating anything. When every send so far got such an answer (this send
 * is the one that set `firstSentAt`), nothing can replay yet, so the 22h window has not started.
 */
const replayStart = (intent: Intent, reply: HttpReply): number | null => {
  const onlySend = intent.state._tag === "InFlight" && intent.firstSentAt === intent.state.since;
  return onlySend && reply.status >= 400 && reply.status < 500 ? null : intent.firstSentAt;
};

const settleHttp = (outbox: Outbox, intent: Intent, reply: HttpReply, now: number): Settled => {
  if (reply.status === 404 && reply.lostWorkspace) {
    const blocked = blockScope(outbox, intent.scope);
    const state = Option.match(findIntent(blocked, intent.id), {
      onNone: () => intent.state,
      onSome: (after) => after.state,
    });
    return {
      outbox: blocked,
      effects: [{ _tag: "WipeCache" }],
      outcome: { _tag: "Pending", state },
    };
  }
  const state = httpState(reply, now, intent.attempts);
  return {
    outbox: replace(outbox, { ...intent, state, firstSentAt: replayStart(intent, reply) }),
    effects: httpEffects(intent, reply),
    outcome: { _tag: "Pending", state },
  };
};

/** Applies one server reply (ADR-0014 "Replies"). Unknown ids are already gone (discarded). */
const settle = (outbox: Outbox, id: string, reply: Reply, now: number): Settled =>
  Option.match(findIntent(outbox, id), {
    onNone: () => ({ outbox, effects: [], outcome: { _tag: "Gone" } }),
    onSome: (intent): Settled => {
      switch (reply._tag) {
        case "Ok":
          return {
            outbox: confirm(outbox, intent, reply),
            effects: cacheEffects(intent, reply),
            outcome: { _tag: "Confirmed", reply },
          };
        case "Http":
          return settleHttp(outbox, intent, reply, now);
        case "Network": {
          const state: IntentState = {
            _tag: "Backoff",
            until: now + backoffDelay(intent.attempts),
          };
          return {
            outbox: withState(outbox, intent, state),
            effects: [],
            outcome: { _tag: "Pending", state },
          };
        }
      }
    },
  });

/** Followers of a resolved or discarded head, and of a discarded create, must be re-checked. */
const staleFollowers = (outbox: Outbox, head: Intent): Outbox =>
  Arr.map(outbox, (intent) => {
    const behind = intent.aggregate === head.aggregate && intent.seq > head.seq;
    const orphan = intent.target?._tag === "Pending" && intent.target.intentId === head.id;
    return (behind || orphan) && intent.state._tag !== "InFlight"
      ? { ...intent, state: { _tag: "Stale", reason: "headResolved" } }
      : intent;
  });

export type DiscardResult =
  | { readonly _tag: "Discarded"; readonly outbox: Outbox }
  | { readonly _tag: "InFlight" }
  | { readonly _tag: "Missing" };

/** The user drops an intent; an in-flight one cannot be recalled. */
const discard = (outbox: Outbox, id: string): DiscardResult =>
  Option.match(findIntent(outbox, id), {
    onNone: (): DiscardResult => ({ _tag: "Missing" }),
    onSome: (intent): DiscardResult =>
      intent.state._tag === "InFlight"
        ? { _tag: "InFlight" }
        : {
            _tag: "Discarded",
            outbox: Arr.filter(staleFollowers(outbox, intent), (other) => other.id !== id),
          },
  });

export interface ReviewedEdit {
  readonly kind: "contacts.update" | "documents.editDraft";
  readonly scope: Extract<StorageScope, { readonly _tag: "Workspace" }>;
  readonly id: string;
  readonly previousKey: string;
  readonly payload: Schema.Json;
  readonly base: Schema.Json;
}

export interface Resolution {
  readonly edit?: ReviewedEdit | undefined;
  /** The server's current revision the user accepted (Stale), or `null` to keep the intent's. */
  readonly revision: number | null;
  /** Fresh for a reviewed replacement or an explicitly resubmitted unconfirmed create. */
  readonly requestKey: string;
}

const canRetry = (intent: Intent, revision: number | null): boolean => {
  const { state, kind, target } = intent;
  if (state._tag !== "Stale") return state._tag === "Blocked" || state._tag === "Unconfirmed";
  if (target?._tag === "Server" && INTENT_SPECS[kind].conflictStrategy === "review") return false;
  return state.reason !== "revisionChanged" || revision !== null;
};

/** An edit of a create that left the outbox unconfirmed (discarded) can never get its id. */
const orphaned = (outbox: Outbox, intent: Intent): boolean => {
  const target = intent.target;
  return target?._tag === "Pending" && !Arr.some(outbox, (row) => row.id === target.intentId);
};

// Two tabs can review the same row. Its id survives a second 412, but its request key does not.
const replaceReviewed = (
  rows: Outbox,
  intent: Intent,
  edit: ReviewedEdit,
  resolution: Resolution,
): Option.Option<Outbox> => {
  if (
    intent.state._tag !== "Stale" ||
    intent.kind !== edit.kind ||
    intent.target?._tag !== "Server" ||
    intent.target.id !== edit.id ||
    !sameScope(intent.scope, edit.scope) ||
    intent.requestKey !== edit.previousKey ||
    resolution.revision === null ||
    !heads(rows).includes(intent)
  )
    return Option.none();
  // Accepting the latest version (including a lost acknowledgement) closes this
  // decision under the same CAS, without sending an empty edit or advancing a revision.
  if (Schema.is(Schema.JsonObject)(edit.payload) && Rec.size(edit.payload) === 0)
    return Option.some(Arr.filter(staleFollowers(rows, intent), (row) => row.id !== intent.id));
  return Option.some(
    replace(staleFollowers(rows, intent), {
      ...intent,
      expectedRevision: resolution.revision,
      requestKey: resolution.requestKey,
      base: edit.base,
      payload: edit.payload,
      attempts: 0,
      firstSentAt: null,
      state: { _tag: "Queued" },
    }),
  );
};

/**
 * The user resends a Stale, Blocked or Unconfirmed intent (ADR-0014: never without the user).
 * An Unconfirmed create gets a new key and a new replay window; the intents behind turn Stale.
 * An orphaned edit stays Stale for the user to discard: requeued, it could never drain.
 */
const resolve = (outbox: Outbox, id: string, resolution: Resolution): Option.Option<Outbox> =>
  Option.flatMap(findIntent(outbox, id), (intent) => {
    if (resolution.edit !== undefined)
      return replaceReviewed(outbox, intent, resolution.edit, resolution);
    if (!canRetry(intent, resolution.revision) || orphaned(outbox, intent)) return Option.none();
    const unconfirmed = intent.state._tag === "Unconfirmed";
    const resent: Intent = {
      ...intent,
      expectedRevision: resolution.revision ?? intent.expectedRevision,
      requestKey: unconfirmed ? resolution.requestKey : intent.requestKey,
      firstSentAt: unconfirmed ? null : intent.firstSentAt,
      state: { _tag: "Queued" },
    };
    return Option.some(replace(staleFollowers(outbox, intent), resent));
  });

/** Intents the shell counts as waiting for the user. */
const needsAttention = (intent: Intent): boolean =>
  intent.state._tag === "Stale" ||
  intent.state._tag === "Blocked" ||
  intent.state._tag === "Unconfirmed" ||
  intent.state._tag === "NeedsSignIn";

/**
 * Whether an outbox whose session was lost at `lostAt` has outlived its retention: a week past
 * its newest intent or 72 h past the loss, whichever ends later. The sweep clamps both to the
 * clock first; an empty outbox has only the 72 h leg.
 */
const retentionExpired = (outbox: Outbox, lostAt: number, now: number): boolean => {
  const newest = Arr.reduce(outbox, Number.NEGATIVE_INFINITY, (max, intent) =>
    Math.max(max, intent.createdAt),
  );
  return now >= Math.max(newest + RETAIN_AFTER_NEWEST_MS, lostAt + RETAIN_AFTER_LOSS_MS);
};

/** Intents dated ahead of `now` (the clock was set back) re-dated to `now`; same rows otherwise. */
const clampCreated = (outbox: Outbox, now: number): Outbox =>
  Arr.some(outbox, (intent) => intent.createdAt > now)
    ? Arr.map(outbox, (intent) => (intent.createdAt > now ? { ...intent, createdAt: now } : intent))
    : outbox;

export const OutboxReducer = {
  blockScope,
  hasUndrained,
  admit,
  enqueue,
  heads,
  next: nextIntent,
  nextWakeAt,
  begin,
  cancelBegin,
  expire,
  recover,
  resumeAfterSignIn,
  backoffDelay,
  settle,
  discard,
  resolve,
  needsAttention,
  retentionExpired,
  clampCreated,
} as const;
