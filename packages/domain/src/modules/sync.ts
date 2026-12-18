/** Sync: the Workspace change feed and collection tags (core-ports 4.11, rule S8). Interfaces only. */

import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type { Caller } from "../caller";
import type { Forbidden, Invalid, Unavailable } from "../errors";

/**
 * The Workspace collections a client may cache. The order is part of the wire format: bit `i`
 * of a feed cursor's collection mask is `SYNC_COLLECTIONS[i]`. Append only.
 */
export const SYNC_COLLECTIONS = [
  "contacts",
  "priceListItems",
  "expenses",
  "documents",
  "bankMovements",
] as const;
export const SyncCollection = Schema.Literals(SYNC_COLLECTIONS);
export type SyncCollection = typeof SyncCollection.Type;

/** Workspace editor and settings data synchronized through LocalStore. Append-only wire names. */
export const WORKSPACE_LOOKUPS = [
  "workspace",
  "series",
  "bankAccounts",
  "templates",
  "branding",
  "taxDefaults",
  "taxProfile",
] as const;
export const WorkspaceLookup = Schema.Literals(WORKSPACE_LOOKUPS);
export type WorkspaceLookup = typeof WorkspaceLookup.Type;

/** `delete` is a tombstone: the entity was removed (hard delete or soft delete). */
export const ChangeOp = Schema.Literals(["upsert", "delete"]);
export type ChangeOp = typeof ChangeOp.Type;

const NonNegativeInt = Schema.Int.pipe(Schema.check(Schema.isGreaterThanOrEqualTo(0)));

/**
 * One committed change of one entity: the entity's state when its transaction committed. A
 * transaction records at most one entry per entity. `revision` is the entity's revision at that
 * commit (on a tombstone, its last revision); bookkeeping writes can change an entity without
 * a revision bump, so `seq`, not `revision`, says whether a cached copy is current.
 */
export const ChangeEntry = Schema.Struct({
  seq: NonNegativeInt,
  collection: SyncCollection,
  id: Schema.String,
  op: ChangeOp,
  revision: NonNegativeInt,
});
export type ChangeEntry = typeof ChangeEntry.Type;

export const CHANGE_FEED_LIMIT_DEFAULT = 50;
export const CHANGE_FEED_LIMIT_MAX = 100;

export interface ChangeFeedQuery {
  /** A `nextCursor` from an earlier page; absent starts at the beginning of the log. */
  readonly cursor?: string;
  /** Absent: every collection the caller may read. Duplicates are ignored. */
  readonly collections?: ReadonlyArray<SyncCollection>;
  /**
   * 0 returns no entries: without a cursor, the head cursor (bootstrap before a full list
   * fetch); with one, that cursor and whether entries follow it.
   */
  readonly limit?: number;
}

export const ChangeFeedPage = Schema.Struct({
  changes: Schema.Array(ChangeEntry),
  /** Opaque; bound to the page's collection set. Pass it back to continue. */
  nextCursor: Schema.String,
  hasMore: Schema.Boolean,
  /** Opaque strong-tag value (unquoted); for one URL, equal tags mean equal responses. */
  tag: Schema.String,
  /** Workspace projection version. Omitted while a feed page is incomplete. */
  viewTag: Schema.optional(Schema.String),
});
export type ChangeFeedPage = typeof ChangeFeedPage.Type;

export class Sync extends Context.Service<
  Sync,
  {
    /**
     * Committed changes of the caller's Workspace after `cursor`, in commit order. Reading a
     * collection needs its read action (`contact.read`, `priceList.read`, `expense.read`,
     * `document.read`); a requested collection the caller cannot read is `Forbidden`. A cursor
     * that is malformed, was issued for another collection set, or lies ahead of the log is
     * `Invalid{page.cursor_mismatch}`: the client resyncs from scratch.
     */
    readonly changes: (
      caller: Caller,
      q?: ChangeFeedQuery,
    ) => Effect.Effect<ChangeFeedPage, Invalid | Forbidden | Unavailable>;
    /**
     * The opaque strong-tag value (unquoted) of one collection's list responses: equal tags
     * mean every list response of the collection is unchanged. Read it before the list.
     */
    readonly collectionTag: (
      caller: Caller,
      collection: SyncCollection,
    ) => Effect.Effect<string, Forbidden | Unavailable>;
  }
>()("@kvitbit/domain/modules/sync") {}
