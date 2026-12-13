/**
 * `LocalStore`: the only door from a page to server data (ADR-0014). Cached collections read
 * through `list` and `get`, offline-safe writes queue through `write`, and every other endpoint
 * passes through `online`, which refuses an online-only write on an aggregate with queued
 * edits. `LocalSession` is the shell's side: who is signed in, the sign-out wipe, sync status.
 */

import type {
  ContactInput,
  ContactView,
  DocumentInput,
  DocumentSummary,
  ExpenseSummary,
  PriceListItemView,
  WorkspaceId,
} from "@kvitbit/domain/contract";
import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";
import type * as Schema from "effect/Schema";
import type * as Stream from "effect/Stream";

import type { UiError } from "../api/errors";
import type { PaymentDraft, PaymentDraftRequest } from "./engine/paymentDraft";
import type { LookupKind, LookupRequest, LookupValue } from "./lookups";
import type { OnlineClient } from "./online";
import type { ReviewedEdit } from "./outbox";
import type { KeyValueShape, SiteRequest, SiteResponse } from "./ports";
import type { CachedCollection, Intent, IntentKind, StorageScope } from "./schema";
import type {
  ContractClient,
  GettableCollection,
  ListQuery,
  ListValue,
  RecordValue,
  WriteInput,
  WriteValue,
} from "./specs";

/** Where a read was answered from. `cache` means answered from local storage. */
export type ReadSource = "server" | "notModified" | "cache";

/** Cache-first serves fresh/stale local data immediately; serverOnly refuses cached fallback on failure. */
export type ReadPolicy = "cacheFirst" | "networkFirst" | "serverOnly";

export interface ListRequest<C extends CachedCollection> {
  readonly collection: C;
  readonly workspaceId: WorkspaceId;
  readonly query: ListQuery<C>;
  /** Offset into a local projection. Never sent to a server endpoint. */
  readonly localOffset?: number;
  /** Screens with client-side sorting need the whole local result when available. */
  readonly localAll?: boolean;
  readonly policy?: ReadPolicy;
}

export interface Listed<C extends CachedCollection> {
  /** A stale page may display known rows but cannot prove there are no matches. */
  readonly stale?: boolean;
  readonly value: ListValue<C>;
  readonly nextLocalOffset?: number;
  readonly source: ReadSource;
  /** Undrained intents of this collection's records, shown as pending over the confirmed rows. */
  readonly pending: ReadonlyArray<Intent>;
}

export interface GetRequest<C extends GettableCollection> {
  readonly collection: C;
  readonly workspaceId: WorkspaceId;
  readonly id: string;
  readonly policy?: ReadPolicy;
}

export interface Got<C extends GettableCollection> {
  readonly value: RecordValue<C>;
  readonly source: ReadSource;
  readonly pending: ReadonlyArray<Intent>;
}

/**
 * A write's answer. `Queued`: offline, signed out mid-drain (401), rate limited or a 5xx; it
 * drains later. `Stale`: a 412; the intent waits in the outbox for the user (`resolve` or
 * `discard`). `Rejected`: the server refused it; the intent stays `Blocked` in the outbox, so a
 * page that keeps the form input calls `discard`. `intent` is `null` for a write sent without an
 * outbox row (no Web Locks, signed out, read-only).
 */
export type Written<K extends IntentKind> =
  | { readonly _tag: "Confirmed"; readonly intentId: string; readonly value: WriteValue<K> }
  | { readonly _tag: "Queued"; readonly intent: Intent }
  | { readonly _tag: "Stale"; readonly intent: Intent; readonly error: UiError }
  | { readonly _tag: "Rejected"; readonly intent: Intent | null; readonly error: UiError };

/** What changed, after the commit (Reactivity keys and cross-tab notices both map to this). */
export type LocalChange =
  | {
      readonly _tag: "Cache";
      readonly scope: StorageScope;
      /** Empty: any collection (a notice from another tab names only the store). */
      readonly collections: ReadonlyArray<CachedCollection>;
    }
  | { readonly _tag: "Outbox"; readonly scope: StorageScope };

/** A queued create the server has not confirmed yet, as `snapshot` reports it. */
export type PendingCreate =
  | { readonly _tag: "Contact"; readonly intentId: string; readonly input: ContactInput }
  | { readonly _tag: "Document"; readonly intentId: string; readonly input: DocumentInput };

/**
 * What this device holds for a Workspace, read without the network: the cached list pages the
 * sync stored (summaries for documents and expenses) and the queued creates, oldest first.
 * The palette can show partial results while backfill runs. A tombstone drops the affected
 * page, and the next maintenance pass rebuilds the chain. Search incomplete collections on
 * the server too, since a missing or stale page cannot establish an empty result.
 */
export interface LocalSnapshot {
  readonly contacts: ReadonlyArray<ContactView>;
  readonly documents: ReadonlyArray<DocumentSummary>;
  readonly expenses: ReadonlyArray<ExpenseSummary>;
  readonly priceListItems: ReadonlyArray<PriceListItemView>;
  readonly pendingCreates: ReadonlyArray<PendingCreate>;
  readonly incomplete: ReadonlyArray<CachedCollection>;
}

/** Nothing on the device (signed out, paused, storage unusable, or a test double). */
export const EMPTY_SNAPSHOT: LocalSnapshot = {
  contacts: [],
  documents: [],
  expenses: [],
  priceListItems: [],
  pendingCreates: [],
  incomplete: ["contacts", "documents", "expenses", "priceListItems"],
};

declare const record: ContractClient["expenses"]["record"];
export interface LocalStoreShape {
  /** Device-only form fields, never dispatched. Null when storage is unavailable or empty. */
  readonly paymentDraft: (
    request: PaymentDraftRequest,
  ) => Effect.Effect<PaymentDraft | null, UiError>;
  /** The receipt job already owns the durable request key and needs a confirmed id. */
  readonly recordForCapture: (
    request: Parameters<typeof record<"decoded-only">>[0],
  ) => Effect.Effect<WriteValue<"expenses.record">, UiError>;
  /** Only explicitly approved online operations; fails `PendingSync` on a queued aggregate. */
  readonly online: <A, E>(
    call: (client: OnlineClient) => Effect.Effect<A, E>,
  ) => Effect.Effect<A, E | UiError>;
  readonly lookup: <K extends LookupKind>(
    request: LookupRequest<K>,
  ) => Effect.Effect<LookupValue<K>, UiError>;
  readonly list: <C extends CachedCollection>(
    request: ListRequest<C>,
  ) => Effect.Effect<Listed<C>, UiError>;
  readonly get: <C extends GettableCollection>(
    request: GetRequest<C>,
  ) => Effect.Effect<Got<C>, UiError>;
  /** Cached rows and queued creates of a Workspace; reads storage only, never fails. */
  readonly snapshot: (workspaceId: WorkspaceId) => Effect.Effect<LocalSnapshot>;
  /** Queues an offline-safe write (ADR-0014 table) and drains it when online. */
  readonly write: <K extends IntentKind>(
    kind: K,
    input: WriteInput<K>,
  ) => Effect.Effect<Written<K>, UiError>;
  /** A recent acknowledgement in this user’s workspace database. Never substitute the newest server revision. */
  readonly confirmation: (
    scope: OutboxScope,
    intentId: string,
  ) => Effect.Effect<{ readonly id: string; readonly revision: number } | null>;
  /** The signed-in user's intents in a scope, in creation order. */
  readonly outbox: (scope: OutboxScope) => Effect.Effect<ReadonlyArray<Intent>, UiError>;
  /** Drops an intent; the intents behind it on its aggregate become `Stale`. */
  readonly discard: (
    scope: OutboxScope,
    intentId: string,
    previousKey?: string,
  ) => Effect.Effect<void, UiError>;
  /**
   * The user resends a `Stale` or `Blocked` intent against the server's current revision
   * (`null` keeps the one it has, for Blocked). Only a user action calls this (ADR-0014: never
   * resent with the new revision without the user). Stale contacts and draft edits require
   * the replacement and previous decision key supplied by EditConflicts.submit.
   */
  readonly resolve: (
    scope: OutboxScope,
    intentId: string,
    revision: number | null,
    edit?: ReviewedEdit,
  ) => Effect.Effect<void, UiError>;
  /**
   * A same-origin request outside the typed contract (Better Auth, release manifest, feedback);
   * online only. Refuses all but approved GET downloads under `/api/v1/*`: contract writes, multipart included, go through
   * `online` behind its guard; GET downloads (attachments, exports) may use `site`.
   */
  readonly site: (request: SiteRequest) => Effect.Effect<SiteResponse, UiError>;
  /** Preferences and small keys (ui-port-contracts 5.4). */
  readonly keyValue: KeyValueShape;
  /** Changes after commit, from this tab and others. */
  readonly changes: Stream.Stream<LocalChange>;
  /**
   * Whether any database on this origin, of any user, holds an outbox that has not expired: the
   * sign-in screen's generic warning. It says nothing about whose or how many.
   */
  readonly deviceUnsynced: Effect.Effect<boolean>;
}

/** A Workspace's outbox, or the account outbox (preferences). */
export type OutboxScope =
  | { readonly _tag: "Workspace"; readonly workspaceId: WorkspaceId }
  | { readonly _tag: "Account" };

export class LocalStore extends Context.Service<LocalStore, LocalStoreShape>()(
  "@kvitbit/ui-port/local/store/LocalStore",
) {}

/** How the client may queue (ADR-0014 invariants 2 and 3). */
export type SyncMode =
  /** Web Locks present: intents queue and drain. */
  | "queueing"
  /** No Web Locks: writes go straight to the server, offline writes are refused. */
  | "readThrough"
  /** An older bundle met a newer database (`VersionError`) or another tab upgraded it. */
  | "readOnly";

export type BackfillStatus = "incomplete" | "interrupted" | "quota" | "denied" | "complete";

export interface SyncStatus {
  readonly backfill?: BackfillStatus;
  readonly mode: SyncMode;
  /** Intents not yet confirmed, across the user's scopes (the shell shows this count). */
  readonly unsynced: number;
  /** Intents waiting for the user: `Stale`, `Blocked`, `Unconfirmed`, `NeedsSignIn`. */
  readonly attention: number;
  /** `onblocked`: an upgrade waits for other tabs to close. */
  readonly updatePending: boolean;
  /** A 401 or a lost session paused the drainer; it resumes on the next `activate`. */
  readonly needsSession: boolean;
}

export interface LocalSessionShape {
  /**
   * The signed-in user. Deletes other users' databases, outboxes included (ADR-0014 invariant 5
   * and "Retention"), then starts syncing. `ephemeral` (a shared-device session) keeps the tab
   * online only: nothing is cached or queued, and the user's earlier databases stay untouched
   * apart from a cache wipe.
   */
  readonly activate: (userId: string, options?: ActivateOptions) => Effect.Effect<void>;
  /** The user's unsynced intents; sign-out waits on this. */
  readonly unsynced: Effect.Effect<number, UiError>;
  /**
   * Closes connections and deletes the user's databases. `keepUnsynced` refuses (fails) while
   * any outbox is non-empty; `discardUnsynced` deletes them too, after the user agreed.
   */
  readonly signOut: (
    mode: "keepUnsynced" | "discardUnsynced",
  ) => Effect.Effect<void, UiError | UnsyncedIntents>;
  /**
   * The session ended without a sign-out (expiry, revocation, a 401 on a shell request): the
   * drainer pauses and the caches are wiped; outboxes stay for the same user's next sign-in.
   */
  readonly onSessionLost: Effect.Effect<void>;
  /** Mode, counts and flags for the shell; a 401 reply sets `needsSession`. */
  readonly status: Stream.Stream<SyncStatus>;
  /** Runs one sync of the Workspace's cache (change feed, then refetches). */
  readonly sync: (workspaceId: WorkspaceId) => Effect.Effect<void>;
  /** The encoded payloads of every intent, for export before discard. */
  readonly export: Effect.Effect<ReadonlyArray<Schema.Json>, UiError>;
}

export interface ActivateOptions {
  /** The session was signed in as a shared device: no IndexedDB cache or outbox writes. */
  readonly ephemeral?: boolean;
}

export interface UnsyncedIntents {
  readonly _tag: "UnsyncedIntents";
  readonly count: number;
}

export class LocalSession extends Context.Service<LocalSession, LocalSessionShape>()(
  "@kvitbit/ui-port/local/store/LocalSession",
) {}
