import type { StorageScope } from "@kvitbit/ui-port/local";

/**
 * The scope database layout. Rows are the ui-port schemas' JSON forms and decode on every read.
 * Upgrades branch on `oldVersion` (ADR-0014 invariant 2): add a `version < n` step, never edit
 * an earlier one, because a database may skip any number of versions.
 */

// v5 closes older connections before notifications.updatePreferences,
// workspaceNotifications.updatePreferences, workspaceWebhooks.updateWebhook,
// or bankMovements.updateFeed intents enter the existing outbox.
// v6 adds dedicated normalized cache stores for lookups, collection progress, and saved views.
export const SCOPE_VERSION = 6;

export const STORES = {
  /** `CachedRecord`, keyed `[collection, id]`. */
  records: "records",
  /** `CachedList`, keyed `[collection, key]`, indexed by `collection`. */
  lists: "lists",
  /** `LookupSnapshot`, keyed `id`. */
  lookups: "lookups",
  /** `CollectionProgress`, keyed `collection`. */
  progress: "progress",
  /** `SavedView`, keyed `key`. */
  views: "views",
  /** The `Checkpoint`, under `CHECKPOINT_KEY`. */
  meta: "meta",
  /** `Intent`, keyed `id`. Never wiped with the cache. */
  outbox: "outbox",
  /** The lost-session stamp, under `LOST_AT_KEY`. Not a cache store: `wipeCache` keeps it. */
  retention: "retention",
} as const;

export type StoreName = (typeof STORES)[keyof typeof STORES];

export const CACHE_STORES: ReadonlyArray<StoreName> = [
  STORES.records,
  STORES.lists,
  STORES.lookups,
  STORES.progress,
  STORES.views,
  STORES.meta,
];
export const CHECKPOINT_KEY = "checkpoint";
export const LOST_AT_KEY = "lostAt";
export const LISTS_BY_COLLECTION = "collection";

const upgradeScope = (db: IDBDatabase, oldVersion: number): void => {
  if (oldVersion < 1) {
    db.createObjectStore(STORES.records, { keyPath: ["collection", "id"] });
    const lists = db.createObjectStore(STORES.lists, { keyPath: ["collection", "key"] });
    lists.createIndex(LISTS_BY_COLLECTION, "collection");
    db.createObjectStore(STORES.meta);
    db.createObjectStore(STORES.outbox, { keyPath: "id" });
  }
  if (oldVersion < 2) db.createObjectStore(STORES.retention);
  if (oldVersion < 6) {
    if (!db.objectStoreNames.contains(STORES.lookups)) {
      db.createObjectStore(STORES.lookups, { keyPath: "id" });
    }
    if (!db.objectStoreNames.contains(STORES.progress)) {
      db.createObjectStore(STORES.progress, { keyPath: "collection" });
    }
    if (!db.objectStoreNames.contains(STORES.views)) {
      db.createObjectStore(STORES.views, { keyPath: "key" });
    }
  }
};

export const PWA_DATABASE_PREFIX = "kvitbit-pwa:";

export const pwaDatabaseName = (scope: StorageScope): string =>
  scope._tag === "Account"
    ? `${PWA_DATABASE_PREFIX}${scope.userId}:account`
    : `${PWA_DATABASE_PREFIX}${scope.userId}:${scope.workspaceId}`;

/** Database names when `indexedDB.databases()` is missing (older Firefox, some WebViews). */
export const REGISTRY_NAME = "kvitbit-pwa-registry";
export const REGISTRY_VERSION = 1;
export const REGISTRY_STORE = "databases";

const upgradeRegistry = (db: IDBDatabase, oldVersion: number): void => {
  if (oldVersion < 1) db.createObjectStore(REGISTRY_STORE, { keyPath: "name" });
};

/** `onupgradeneeded` steps per database. */
export const Upgrades = { scope: upgradeScope, registry: upgradeRegistry } as const;
