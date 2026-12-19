/**
 * Persisted shapes of the local-first client state (ADR-0014): server-confirmed cache rows and
 * outbox intents. Both stores hold JSON only, so every row decodes through these schemas when it
 * leaves storage. No DOM and no transport types: this module is shared by every adapter.
 */

import { IsoDate, SYNC_COLLECTIONS } from "@kvitbit/domain/contract";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";

const NonNegativeInt = Schema.Int.pipe(Schema.check(Schema.isGreaterThanOrEqualTo(0)));
/** Milliseconds since the epoch, from the injected clock (never read from `Date` here). */
export const EpochMillis = Schema.Int.pipe(
  Schema.check(Schema.isGreaterThanOrEqualTo(0), Schema.isLessThanOrEqualTo(8.64e15)),
);

/** The Workspace collections the cache holds; the change feed's `SyncCollection`. */
export const CachedCollection = Schema.Literals(SYNC_COLLECTIONS);
export type CachedCollection = typeof CachedCollection.Type;

/**
 * Whose data a store holds (ADR-0014 invariant 5): one database per app, user and Workspace,
 * plus one per user for account preferences, which belong to no Workspace.
 */
export const StorageScope = Schema.Union([
  Schema.TaggedStruct("Workspace", { userId: Schema.String, workspaceId: Schema.String }),
  Schema.TaggedStruct("Account", { userId: Schema.String }),
]);
export type StorageScope = typeof StorageScope.Type;

/** `kvitbit-web:<userId>:<workspaceId>` or `kvitbit-web:<userId>:account`. */
export const databaseName = (scope: StorageScope): string =>
  scope._tag === "Workspace"
    ? `kvitbit-web:${scope.userId}:${scope.workspaceId}`
    : `kvitbit-web:${scope.userId}:account`;

export const DATABASE_PREFIX = "kvitbit-web:";

/** The scope a database name belongs to, or none for another app's database. */
export const scopeFromDatabase = (name: string): StorageScope | null => {
  if (!Str.startsWith(DATABASE_PREFIX)(name)) return null;
  const [userId, rest] = Str.split(":")(Str.slice(DATABASE_PREFIX.length)(name));
  if (userId === undefined || userId === "" || rest === undefined || rest === "") return null;
  return rest === "account"
    ? { _tag: "Account", userId }
    : { _tag: "Workspace", userId, workspaceId: rest };
};

/** A server-confirmed record (ADR-0014 "Confirmed state"): the server's body and revision only. */
export const CachedRecord = Schema.Struct({
  collection: CachedCollection,
  id: Schema.String,
  revision: NonNegativeInt,
  /** Encoded server body (`Schema.toCodecJson` of the collection's record schema). */
  body: Schema.Json,
  /** The feed reported a newer write: serve it offline, refetch it online. */
  stale: Schema.Boolean,
  /** A feed page overtook the response and may have deleted the row. Validate before display. */
  raced: Schema.optionalKey(Schema.Boolean),
  storedAt: EpochMillis,
});
export type CachedRecord = typeof CachedRecord.Type;

/** One list response, keyed by its query, with the collection tag the server sent for it. */
export const CachedList = Schema.Struct({
  collection: CachedCollection,
  key: Schema.String,
  tag: Schema.NullOr(Schema.String),
  /** Explicit Europe/Prague validity date for document lists (null for other collections). */
  validForDate: IsoDate.pipe(Schema.NullOr, Schema.optionalKey),
  /** Locally repaired pages retain the Prague day but cannot send the old validator. */
  derived: Schema.optionalKey(Schema.Boolean),
  /** Encoded server body of the list response. */
  body: Schema.Json,
  /** Ids in the body, so a tombstone can drop a list it no longer matches. */
  ids: Schema.Array(Schema.String),
  /** The feed reported a newer write in this collection: serve immediately and revalidate. */
  stale: Schema.optionalKey(Schema.Boolean),
  storedAt: EpochMillis,
});
export type CachedList = typeof CachedList.Type;

/** A versioned workspace or account lookup snapshot, stored apart from synced collection rows. */
export const LookupSnapshot = Schema.Struct({
  id: Schema.String,
  /** Local monotonic replacement generation; never sent as an HTTP If-Match revision. */
  generation: NonNegativeInt,
  body: Schema.Json,
  stale: Schema.Boolean,
  raced: Schema.optionalKey(Schema.Boolean),
  validForDate: IsoDate.pipe(Schema.NullOr, Schema.optionalKey),
  storedAt: EpochMillis,
});
export type LookupSnapshot = typeof LookupSnapshot.Type;

export const PendingDetail = Schema.Struct({
  id: Schema.String,
  revision: NonNegativeInt,
});
export type PendingDetail = typeof PendingDetail.Type;

export const ProgressDelta = Schema.Struct({
  changed: Schema.Array(Schema.String),
  generation: NonNegativeInt,
});
export type ProgressDelta = typeof ProgressDelta.Type;

/** Durable backfill and delta-repair progress for one synced collection. */
export const CollectionProgress = Schema.Struct({
  collection: CachedCollection,
  tag: Schema.NullOr(Schema.String),
  validForDate: IsoDate.pipe(Schema.NullOr, Schema.optionalKey),
  cursor: Schema.NullOr(Schema.String),
  pending: Schema.Array(PendingDetail),
  delta: Schema.NullOr(ProgressDelta),
  stale: Schema.Boolean,
  storedAt: EpochMillis,
});
export type CollectionProgress = typeof CollectionProgress.Type;

export const SavedView = Schema.Struct({
  key: Schema.String,
  savedAt: EpochMillis,
  body: Schema.Json,
});
export type SavedView = typeof SavedView.Type;

/** The change-feed position the cache has applied (ADR-0014 read-sync contract item 2). */
export const Checkpoint = Schema.Struct({
  cursor: Schema.String,
  /** The last feed tag, sent back in `If-None-Match`. */
  tag: Schema.NullOr(Schema.String),
  syncedAt: EpochMillis,
  viewTag: Schema.optional(Schema.String),
});
export type Checkpoint = typeof Checkpoint.Type;

/** Writes that may be queued offline (ADR-0014 "What may be written offline"). */
export const INTENT_KINDS = [
  "priceList.create",
  "priceList.update",
  "expenses.record",
  "expenses.edit",
  "templates.create",
  "templates.update",
  "templates.removeSchedule",
  "notifications.markRead",
  "notifications.updatePreferences",
  "workspaceNotifications.updatePreferences",
  "workspaceWebhooks.updateWebhook",
  "bankMovements.updateFeed",
  "contacts.create",
  "contacts.update",
  "documents.createDraft",
  "documents.editDraft",
  "documents.discardDraft",
  "workspace.updateSettings",
  "branding.updateBranding",
  "account.updatePreferences",
] as const;
export const IntentKind = Schema.Literals(INTENT_KINDS);
export type IntentKind = typeof IntentKind.Type;

/**
 * Which record an intent writes: a server id, or the server id a queued create will return
 * (`Pending` names that create's intent id until its reply arrives).
 */
export const TargetRef = Schema.Union([
  Schema.TaggedStruct("Server", { id: Schema.String }),
  Schema.TaggedStruct("Pending", { intentId: Schema.String }),
]);
export type TargetRef = typeof TargetRef.Type;

/** Why a Blocked intent cannot drain without the user (ADR-0014 "Replies"). */
export const BlockReason = Schema.Literals(["lostAccess", "notFound", "rejected"]);
export type BlockReason = typeof BlockReason.Type;

/** Why an intent is Stale: a 412, or the blocked or stale head before it was discarded or resolved. */
export const StaleReason = Schema.Literals(["revisionChanged", "headResolved"]);
export type StaleReason = typeof StaleReason.Type;

export const IntentState = Schema.Union([
  Schema.TaggedStruct("Queued", {}),
  Schema.TaggedStruct("InFlight", { since: EpochMillis }),
  Schema.TaggedStruct("Backoff", { until: EpochMillis }),
  Schema.TaggedStruct("NeedsSignIn", {}),
  Schema.TaggedStruct("Stale", { reason: StaleReason }),
  Schema.TaggedStruct("Blocked", {
    reason: BlockReason,
    status: NonNegativeInt,
    code: Schema.NullOr(Schema.String),
  }),
  Schema.TaggedStruct("Unconfirmed", {}),
]);
export type IntentState = typeof IntentState.Type;
export type IntentStateTag = IntentState["_tag"];

/**
 * One queued user intent (ADR-0014 "Outbox intents"). `requestKey` is minted once and reused on
 * every retry; `firstSentAt` is persisted before the first send; `payload` is frozen once sent.
 */
export const Intent = Schema.Struct({
  id: Schema.String,
  kind: IntentKind,
  scope: StorageScope,
  /** The revisioned aggregate it drains behind (`aggregateKey`). */
  aggregate: Schema.String,
  /** `null` for creates. */
  target: Schema.NullOr(TargetRef),
  requestKey: Schema.String,
  /** For updates: the revision to send in `If-Match`; `null` until the intent before it confirms. */
  expectedRevision: Schema.NullOr(NonNegativeInt),
  /** Confirmed edit evidence, only when its revision matches the editor. */
  base: Schema.optionalKey(Schema.Json),
  payload: Schema.Json,
  attempts: NonNegativeInt,
  firstSentAt: Schema.NullOr(EpochMillis),
  createdAt: EpochMillis,
  /** Creation order within the scope; drain order per aggregate. */
  seq: NonNegativeInt,
  state: IntentState,
});
export type Intent = typeof Intent.Type;

/**
 * A server reply to one intent, classified by the remote binding (ADR-0014 "Replies"). `Ok`
 * carries the encoded response body; `body` is `null` for 204 replies.
 */
export const Reply = Schema.Union([
  Schema.TaggedStruct("Ok", {
    id: Schema.String,
    revision: Schema.NullOr(NonNegativeInt),
    body: Schema.Json,
  }),
  Schema.TaggedStruct("Http", {
    status: NonNegativeInt,
    /** The wire error code (`document_locked`, `idempotency_mismatch`, ...), when the body has one. */
    code: Schema.NullOr(Schema.String),
    /** 404 `NotFound{Workspace}`: the member lost access to the Workspace (rule R2). */
    lostWorkspace: Schema.Boolean,
  }),
  Schema.TaggedStruct("Network", {}),
]);
export type Reply = typeof Reply.Type;
