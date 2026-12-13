/** Rows and fake browser objects shared by the local-first adapter tests. */

import type {
  CachedCollection,
  CachedList,
  CachedRecord,
  Checkpoint,
  Intent,
  StorageScope,
} from "@kvitbit/ui-port/local";
import * as Str from "effect/String";
import { IDBFactory } from "fake-indexeddb";

import type { LockRequester } from "../../src/local/coordination";
import type { IdbEnvironment } from "../../src/local/idb/persistence";

export const workspace: StorageScope = { _tag: "Workspace", userId: "u1", workspaceId: "w1" };
export const account: StorageScope = { _tag: "Account", userId: "u1" };

const record = (
  collection: CachedCollection,
  id: string,
  revision: number,
  stale = false,
): CachedRecord => ({ collection, id, revision, body: { id, revision }, stale, storedAt: 1 });

const list = (
  collection: CachedCollection,
  key: string,
  ids: ReadonlyArray<string>,
): CachedList => ({
  collection,
  key,
  tag: `"${key}"`,
  body: { items: [...ids] },
  ids,
  storedAt: 1,
});

const checkpoint = (cursor: string): Checkpoint => ({ cursor, tag: null, syncedAt: 1 });

const intent = (id: string, seq: number, scope: StorageScope = workspace): Intent => ({
  id,
  kind: "contacts.create",
  scope,
  aggregate: `pending:${id}`,
  target: null,
  requestKey: `0190a1b2-c3d4-7e5f-8a9b-${Str.padStart(12, "0")(String(seq))}`,
  expectedRevision: null,
  payload: { name: id },
  attempts: 0,
  firstSentAt: null,
  createdAt: 1,
  seq,
  state: { _tag: "Queued" },
});

/** Cache and outbox rows. */
export const Rows = { record, list, checkpoint, intent } as const;

/** A fresh in-memory IndexedDB that also records every database the adapter opened. */
export const fakeIndexedDb = () => {
  const real = new IDBFactory();
  const opened: Array<IDBOpenDBRequest> = [];
  const factory: IDBFactory = {
    open: (name, version) => {
      const request = real.open(name, version);
      opened.push(request);
      return request;
    },
    deleteDatabase: (name) => real.deleteDatabase(name),
    databases: () => real.databases(),
    cmp: (a, b) => real.cmp(a, b),
  };
  const persisted: Array<true> = [];
  const environment: IdbEnvironment = {
    indexedDB: factory,
    storage: {
      persist: () => {
        persisted.push(true);
        return Promise.resolve(true);
      },
    },
  };
  return { real, factory, opened, persisted, environment };
};

/** An IndexedDB without `databases()`, as older Firefox and some WebViews ship it. */
export const withoutDatabasesList = (): IDBFactory => {
  const factory = new IDBFactory();
  Reflect.defineProperty(factory, "databases", { value: undefined });
  return factory;
};

/** Exclusive Web Locks in one process: grants in request order, honours ifAvailable and signal. */
const fakeLocks = () => {
  const held = new Set<string>();
  const waiting = new Map<string, Array<() => void>>();
  const requests: Array<{ name: string; options: LockOptions }> = [];
  const next = (name: string) => {
    const queue = waiting.get(name) ?? [];
    const wake = queue.shift();
    if (wake === undefined) held.delete(name);
    else wake();
  };
  /** Parks a request behind the holder; `next` hands the lock over without releasing it. */
  const park = (name: string, signal: AbortSignal | undefined) =>
    // @effect-diagnostics-next-line newPromise:off -- the fake parks a waiter as the browser does.
    new Promise<void>((resolve, reject) => {
      const queue = waiting.get(name) ?? [];
      const wake = () => resolve();
      queue.push(wake);
      waiting.set(name, queue);
      signal?.addEventListener("abort", () => {
        queue.splice(queue.indexOf(wake), 1);
        reject(new DOMException("aborted", "AbortError"));
      });
    });
  const locks: LockRequester = {
    request: (name, options, callback) => {
      requests.push({ name, options });
      const busy = held.has(name);
      if (busy && options.ifAvailable === true) return Promise.resolve(callback(null));
      const granted = busy ? park(name, options.signal) : Promise.resolve();
      return granted.then(() => {
        held.add(name);
        const lock: Lock = { name, mode: "exclusive" };
        return Promise.resolve(callback(lock)).finally(() => next(name));
      });
    },
  };
  return { locks, held, requests };
};

export const FakeBrowser = { locks: fakeLocks } as const;

export class MemoryStorage implements Storage {
  readonly #items = new Map<string, string>();
  get length() {
    return this.#items.size;
  }
  clear() {
    this.#items.clear();
  }
  getItem(key: string) {
    return this.#items.get(key) ?? null;
  }
  key(index: number) {
    return [...this.#items.keys()][index] ?? null;
  }
  removeItem(key: string) {
    this.#items.delete(key);
  }
  setItem(key: string, value: string) {
    this.#items.set(key, value);
  }
}
