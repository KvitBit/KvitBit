/**
 * The adapter seams under `LocalStore` (ADR-0014 placement). The web binds them to IndexedDB,
 * Web Locks, BroadcastChannel and the typed client in `apps/web/src/local/`; `./memory` binds
 * them in memory for tests, demo mode and trace replay. No DOM type appears here.
 */

import type { AccountPreferences, WorkspaceLookups } from "@kvitbit/api-contract";
import type { WorkspaceId } from "@kvitbit/domain/contract";
import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";
import type * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type * as Stream from "effect/Stream";

import type { UiError } from "../api/errors";
import type { Intercept } from "./facade";
import type { OnlineCall, OnlineClient } from "./online";
import type {
  CachedCollection,
  CachedList,
  CachedRecord,
  Checkpoint,
  CollectionProgress,
  Intent,
  LookupSnapshot,
  Reply,
  SavedView,
  StorageScope,
} from "./schema";
import type { GettableCollection, ListQuery } from "./specs";

/** Storage cannot be opened (no IndexedDB, private mode, blocked open, lost connection). */
export class StorageUnavailable extends Schema.TaggedError<
  StorageUnavailable,
  { readonly brand: unique symbol }
>()("StorageUnavailable", { reason: Schema.String }) {}

/** The origin is over quota (`QuotaExceededError`). The cache rehydrates; the outbox refuses. */
export class StorageQuota extends Schema.TaggedError<
  StorageQuota,
  { readonly brand: unique symbol }
>()("StorageQuota", {}) {}

/**
 * Another bundle upgraded or is upgrading the database (`versionchange`, `VersionError`). The
 * tab closes its connection and turns read-only until reload.
 */
export class StorageVersionChanged extends Schema.TaggedError<
  StorageVersionChanged,
  { readonly brand: unique symbol }
>()("StorageVersionChanged", { readOnly: Schema.Boolean }) {}

/** A transaction aborted (constraint, compare-before-write refusal, or an undecodable row). */
export class StorageAborted extends Schema.TaggedError<
  StorageAborted,
  { readonly brand: unique symbol }
>()("StorageAborted", {
  reason: Schema.String,
}) {}

export type StorageError =
  | StorageUnavailable
  | StorageQuota
  | StorageVersionChanged
  | StorageAborted;

/**
 * One atomic cache write. Record puts never lower a cached revision (compare before write, in the
 * same transaction); `checkpoint` commits with the page it belongs to (read-sync contract item 2).
 */
export interface CachePlan {
  /** A batch and its progress must both be dropped on a race or quota failure. */
  readonly backfill?: "page" | "batch";
  /** Compare progress inside the transaction, including invalidations without a feed move. */
  readonly progressAfter?: {
    readonly collection: CachedCollection;
    readonly previous: CollectionProgress | null;
  };
  readonly putRecords: ReadonlyArray<CachedRecord>;
  readonly deleteRecords: ReadonlyArray<{
    readonly collection: CachedCollection;
    readonly id: string;
  }>;
  /** Marks cached records stale (a feed upsert newer than the cached copy). */
  readonly staleRecords: ReadonlyArray<{
    readonly collection: CachedCollection;
    readonly id: string;
  }>;
  readonly putLists: ReadonlyArray<CachedList>;
  /** Marks cached lists of these collections stale (a feed upsert changed the collection). */
  readonly staleLists: ReadonlyArray<CachedCollection>;
  /** Drops cached lists of a collection that contain any of these ids (tombstones). */
  readonly dropListsWith: ReadonlyArray<{
    readonly collection: CachedCollection;
    readonly id: string;
  }>;
  /** Dedicated versioned lookup snapshot update (generation-checked inside the transaction). */
  readonly putLookup?: LookupSnapshot | undefined;
  /** Removes a lookup snapshot by id. */
  readonly deleteLookup?: string | undefined;
  /** Dedicated backfill / delta-repair progress update for one collection. */
  readonly putProgress?: CollectionProgress | undefined;
  readonly checkpoint: Option.Option<Checkpoint>;
  /** Merge one saved view inside the checkpoint transaction, or forget all views on denial. */
  readonly view?: {
    readonly cursor: string;
    readonly tag: string;
    readonly value: SavedView | null;
  };
  /**
   * The checkpoint cursor (`null`: none yet) when the read behind `putRecords`/`putLists` began.
   * If the stored cursor differs at commit, a feed page landed in between: records are stored
   * stale and lists are not stored. `none`: the plan comes from the feed itself.
   */
  readonly readAtCursor: Option.Option<string | null>;
  /**
   * Compare-and-set for `checkpoint`: the stored cursor (`null`: none) the feed page was read
   * after. If the stored cursor differs at commit (a reopen wiped the cache meanwhile), the
   * checkpoint is dropped and the rest of the plan applies, so the next sync rehydrates.
   */
  readonly checkpointAfter: Option.Option<string | null>;
}

/** One atomic observation of the feed head and durable collection progress. */
export interface CacheCoverage {
  readonly checkpoint: Option.Option<Checkpoint>;
  readonly progress: ReadonlyArray<CollectionProgress>;
}

export type OutboxUpdate<A> = (
  current: ReadonlyArray<Intent>,
) => readonly [ReadonlyArray<Intent>, A];

/**
 * One scope's database. Every method is one transaction; `updateOutbox` runs `f` synchronously
 * inside its read-write transaction, so the pure reducer sees and replaces the current rows with
 * no other writer in between (ADR-0014 invariant 1: no yield inside a transaction).
 */
export interface ScopeStorage {
  readonly readRecord: (
    collection: CachedCollection,
    id: string,
  ) => Effect.Effect<Option.Option<CachedRecord>, StorageError>;
  readonly readList: (
    collection: CachedCollection,
    key: string,
  ) => Effect.Effect<Option.Option<CachedList>, StorageError>;
  readonly readLookup: (id: string) => Effect.Effect<Option.Option<LookupSnapshot>, StorageError>;
  readonly readProgress: (
    collection: CachedCollection,
  ) => Effect.Effect<Option.Option<CollectionProgress>, StorageError>;
  readonly readView: (key: string) => Effect.Effect<Option.Option<SavedView>, StorageError>;
  readonly readCoverage: Effect.Effect<CacheCoverage, StorageError>;
  readonly readCheckpoint: Effect.Effect<Option.Option<Checkpoint>, StorageError>;
  readonly commitCache: (plan: CachePlan) => Effect.Effect<void, StorageError>;
  readonly readOutbox: Effect.Effect<ReadonlyArray<Intent>, StorageError>;
  /** Strict durability. `f` returns the next rows and a result; it must not throw or yield. */
  readonly updateOutbox: <A>(f: OutboxUpdate<A>) => Effect.Effect<A, StorageError>;
  /**
   * Atomically reduces the outbox and applies the derived local cache plan (if any) in one
   * synchronous strict-durability transaction (ADR-0018 `OverlayMonotone`).
   */
  readonly settle: <A>(
    f: OutboxUpdate<A>,
    cachePlan?: (result: A) => CachePlan | null,
  ) => Effect.Effect<A, StorageError>;
  /** Deletes every cached record, list and the checkpoint; the outbox stays. */
  readonly wipeCache: Effect.Effect<void, StorageError>;
  /**
   * When a lost session was first observed for this database (ADR-0014 "Retention"). Kept apart
   * from the cache, so `wipeCache` keeps it; `drop` deletes it with the database.
   */
  readonly readLostAt: Effect.Effect<Option.Option<number>, StorageError>;
  /** Replaces the lost-session stamp in one transaction and returns the stored value. */
  readonly updateLostAt: (
    f: (current: Option.Option<number>) => Option.Option<number>,
  ) => Effect.Effect<Option.Option<number>, StorageError>;
}

/** Connection lifecycle the shell surfaces (ADR-0014 invariant 2). */
export type PersistenceEvent =
  /** `onblocked`: an upgrade waits for other tabs to close their connections. */
  | { readonly _tag: "UpdatePending"; readonly pending: boolean }
  /** `onversionchange` or `VersionError`: this tab closed its connection; reload to continue. */
  | { readonly _tag: "ReadOnly" }
  /** `onclose`/`UnknownError` reopen: the scope's cache was wiped as suspect. */
  | { readonly _tag: "Reopened"; readonly scope: StorageScope };

export interface LocalPersistenceService {
  readonly open: (scope: StorageScope) => Effect.Effect<ScopeStorage, StorageError>;
  /** Closes the connection (if open) and deletes the scope's database. */
  readonly drop: (scope: StorageScope) => Effect.Effect<void, StorageError>;
  /** Every scope with a database on this origin, for the sign-out and other-user wipes. */
  readonly scopes: Effect.Effect<ReadonlyArray<StorageScope>, StorageError>;
  readonly events: Stream.Stream<PersistenceEvent>;
  /** `navigator.storage.persist()` after the first sync; advisory (invariant 4). */
  readonly persist: Effect.Effect<void>;
}

/** Where a lock request ended (ADR-0014 invariant 3: fail closed without Web Locks). */
export type LockOutcome<A> =
  | { readonly _tag: "Acquired"; readonly value: A }
  | { readonly _tag: "Busy" }
  | { readonly _tag: "Unsupported" };

/** A post-commit notice from another tab: the store name and a generation, never data. */
export interface StoreNotice {
  readonly database: string;
  /**
   * `session`: a tab lost the session (or is about to drop other users' databases); others
   * pause and keep their user. `signedOut`: a tab signed the database's user out; others pause
   * and forget the user. `activated` / `activatedEphemeral`: a tab signed the database's user in,
   * normally or as a shared device; tabs holding another user pause and forget theirs, tabs
   * holding that user take the flag and resume.
   */
  readonly store:
    | "sseHealth"
    | "accessLost"
    | "cache"
    | "outbox"
    | "session"
    | "signedOut"
    | "activated"
    | "activatedEphemeral";
  /** Cache eviction or an unpersisted redaction marker. Never carries record data. */
  readonly eviction?: "quota" | "interrupted" | "quarantine";
  /** For sseHealth, the leader's heartbeat time in ms, or zero on close. */
  readonly generation: number;
  /**
   * A session notice's place in the origin's session order: a counter in `localStorage` that
   * every tab bumps under one Web Lock, so it never goes back, unlike a clock. A tab ignores a
   * notice older than the session boundary it already applied. Absent from older bundles.
   */
  readonly epoch?: number;
}

export interface LocalCoordinationService {
  /** `false` when Web Locks is missing: no intent may be persisted (fail closed). */
  readonly locksAvailable: boolean;
  /**
   * Runs `effect` holding the exclusive lock named after the database. `wait: false` returns
   * `Busy` when another tab holds it.
   */
  readonly withLock: <A, E, R>(
    database: string,
    options: { readonly wait: boolean },
    effect: Effect.Effect<A, E, R>,
  ) => Effect.Effect<LockOutcome<A>, E, R>;
  /** Posts a notice after a commit. */
  readonly notify: (notice: StoreNotice) => Effect.Effect<void>;
  /** Notices from other tabs. */
  readonly notices: Stream.Stream<StoreNotice>;
  /** Whether the platform reports a connection; the drainer also learns from replies. */
  readonly online: Effect.Effect<boolean>;
  /** Emits the initial foreground state and subsequent lifecycle transitions. */
  readonly foreground?: Stream.Stream<boolean>;
  /** Fires when connectivity returns, to start a drain. */
  readonly reconnects: Stream.Stream<void>;
}

/** A list read: the server body and tag, or 304 for the tag sent. */
export type ListReply =
  | { readonly _tag: "NotModified" }
  | {
      readonly _tag: "Fresh";
      readonly body: Schema.Json;
      readonly ids: ReadonlyArray<string>;
      readonly revisions: ReadonlyArray<number>;
      readonly tag: string | null;
    };

export type GetReply =
  | { readonly _tag: "Found"; readonly revision: number; readonly body: Schema.Json }
  /**
   * 404 for the record: a tombstone follows in the feed (http-mcp-contracts 3.5.5). `error` is
   * the 404 itself. A 404 for the Workspace (`NotFound{Workspace}`) is a failure, not `Gone`.
   */
  | { readonly _tag: "Gone"; readonly error: UiError };

export type ChangesReply =
  | { readonly _tag: "NotModified" }
  | {
      readonly _tag: "Page";
      readonly changes: ReadonlyArray<{
        readonly seq: number;
        readonly collection: CachedCollection;
        readonly id: string;
        readonly op: "upsert" | "delete";
        readonly revision: number;
      }>;
      readonly nextCursor: string;
      readonly viewTag?: string | undefined;
      readonly hasMore: boolean;
      readonly tag: string;
    }
  /** 422 `page.cursor_mismatch`: drop the cache and rehydrate. */
  | { readonly _tag: "CursorMismatch" };

/** The outcome of sending one intent: the persisted classification and, live, the error. */
export interface SendResult {
  readonly reply: Reply;
  /** The decoded failure, for an interactive caller to render; never persisted. */
  readonly error: UiError | null;
}

/** A same-origin request outside the typed contract (Better Auth, release manifest, uploads). */
export interface SiteRequest {
  readonly method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  /** Same-origin absolute path, e.g. `/api/auth/get-session`. */
  readonly path: `/${string}`;
  readonly headers?: Readonly<Record<string, string>>;
  readonly body?:
    | { readonly _tag: "Json"; readonly value: Schema.Json }
    | {
        readonly _tag: "Multipart";
        readonly parts: ReadonlyArray<
          | { readonly name: string; readonly value: string }
          | {
              readonly name: string;
              readonly bytes: Uint8Array;
              readonly fileName: string;
              readonly contentType: string;
            }
        >;
      };
}

export interface SiteResponse {
  readonly status: number;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: Uint8Array;
}

export interface RemotePushEvent {
  readonly _tag: "Nudge" | "Heartbeat" | "Reconnect" | "Unauthorized" | "AccessLost";
}

/** The server, as the store sees it: every reply classified, every body encoded JSON. */
export interface LocalRemoteService {
  readonly lookups: (
    workspaceId: WorkspaceId,
    tags: Partial<Record<keyof WorkspaceLookups, string>>,
  ) => Effect.Effect<WorkspaceLookups, UiError>;
  readonly preferences: Effect.Effect<AccountPreferences, UiError>;
  /** Multi-request sends must recheck the session after a preflight read. */
  readonly send: (
    intent: Intent,
    targetId: string | null,
    stillCurrent?: Effect.Effect<boolean>,
  ) => Effect.Effect<SendResult>;
  readonly list: <C extends CachedCollection>(
    workspaceId: string,
    collection: C,
    query: ListQuery<C>,
    ifNoneMatch: string | null,
  ) => Effect.Effect<ListReply, UiError>;
  readonly get: (
    workspaceId: string,
    collection: GettableCollection,
    id: string,
  ) => Effect.Effect<GetReply, UiError>;
  readonly subscribeChanges?: (
    workspaceId: string,
    cursor: string | null,
  ) => Stream.Stream<RemotePushEvent, UiError>;
  readonly changes: (
    workspaceId: string,
    cursor: string | null,
    limit: number,
    ifNoneMatch: string | null,
  ) => Effect.Effect<ChangesReply, UiError>;
  /** The typed client minus store-owned endpoints; `guard` runs before every call. */
  readonly online: (
    guard: (call: OnlineCall) => Effect.Effect<void, UiError>,
    intercept?: Intercept,
  ) => OnlineClient;
  readonly site: (request: SiteRequest) => Effect.Effect<SiteResponse, UiError>;
}

/** Browser key-value storage for preferences and small keys (ui-port-contracts 5.4, `KeyValue`). */
export interface KeyValueService {
  /** None means storage could not be read. Only Some(false) confirms absence. */
  readonly localPresence: (key: string) => Effect.Effect<Option.Option<boolean>>;
  readonly get: (area: "local" | "session", key: string) => Effect.Effect<Option.Option<string>>;
  readonly set: (area: "local" | "session", key: string, value: string) => Effect.Effect<void>;
  readonly remove: (area: "local" | "session", key: string) => Effect.Effect<void>;
}

/** The current clock and id source, injected so the reducer and its replay stay deterministic. */
export interface LocalClockService {
  readonly now: Effect.Effect<number>;
  /** A UUIDv7, for intent ids and request keys. */
  readonly uuid: Effect.Effect<string>;
}

export class LocalPersistence extends Context.Service<LocalPersistence, LocalPersistenceService>()(
  "@kvitbit/ui-port/local/ports/LocalPersistence",
) {}

export class LocalCoordination extends Context.Service<
  LocalCoordination,
  LocalCoordinationService
>()("@kvitbit/ui-port/local/ports/LocalCoordination") {}

export class LocalRemote extends Context.Service<LocalRemote, LocalRemoteService>()(
  "@kvitbit/ui-port/local/ports/LocalRemote",
) {}

export class KeyValue extends Context.Service<KeyValue, KeyValueService>()(
  "@kvitbit/ui-port/local/ports/KeyValue",
) {}

export class LocalClock extends Context.Service<LocalClock, LocalClockService>()(
  "@kvitbit/ui-port/local/ports/LocalClock",
) {}
