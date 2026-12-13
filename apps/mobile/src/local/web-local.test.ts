import { describe, expect, test } from "bun:test";
import {
  KeyValue,
  type KeyValueShape,
  LocalCoordination,
  type LocalCoordinationShape,
  LocalPersistence,
  type LocalPersistenceShape,
  type StorageScope,
} from "@kvitbit/ui-port/local";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import { olderDetails } from "../../../../packages/ui-port/test/local/backfill.testkit";
import {
  type CoordinationEnvironment,
  layer as coordinationLayer,
  type LockRequester,
  type NoticeChannel,
} from "./coordination.web";
import { exerciseFeedReset, expectedReset } from "./feed-reset.testkit";
import { type IdbEnvironment, layer as idbLayer } from "./idb/persistence.web";
import { type KeyValueEnvironment, layer as kvLayer } from "./key-value.web";
import { makeSite } from "./remote/site";

const asIdb = <T, V>(value: V): T => {
  const erased: unknown = value;
  // biome-ignore lint/nursery/noUnsafeTypeAssertion: minimal in-memory IDB test double
  return erased as T;
};

class MemoryStorage implements Storage {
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

const makeFakeLocks = () => {
  const held = new Set<string>();
  const waiting = new Map<string, Array<() => void>>();
  const next = (name: string) => {
    const queue = waiting.get(name) ?? [];
    const wake = queue.shift();
    if (wake === undefined) held.delete(name);
    else wake();
  };
  const park = (name: string, signal: AbortSignal | undefined) =>
    // @effect-diagnostics-next-line newPromise:off -- test fake parks a waiter like Web Locks.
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
  return { locks, held };
};

interface FakeStoreState {
  readonly entries: Map<IDBValidKey, object | string | number | boolean | null>;
  readonly keyPath: string | ReadonlyArray<string> | null;
}

const extractKey = <V>(
  value: V,
  keyPath: string | ReadonlyArray<string> | null,
  explicitKey?: IDBValidKey,
): IDBValidKey => {
  if (explicitKey !== undefined) return explicitKey;
  if (keyPath === null || !Predicate.isObject(value)) return "";
  if (Predicate.isString(keyPath)) {
    return asIdb<IDBValidKey, unknown>(Reflect.get(value, keyPath));
  }
  return asIdb<IDBValidKey, Array<unknown>>(Arr.map(keyPath, (part) => Reflect.get(value, part)));
};

const keyToString = (key: IDBValidKey): string =>
  Arr.isArray(key) ? `[${Arr.join(",")(Arr.map(key, String))}]` : String(key);

class FakeOpenReq {
  result: IDBDatabase | undefined = undefined;
  error: DOMException | null = null;
  onupgradeneeded: ((ev: Event) => void) | null = null;
  onblocked: ((ev: Event) => void) | null = null;
  onerror: ((ev: Event) => void) | null = null;
  onsuccess: ((ev: Event) => void) | null = null;
}

class FakeReq<T> {
  result: T | undefined = undefined;
  error: DOMException | null = null;
  onsuccess: ((ev: Event) => void) | null = null;
  onerror: ((ev: Event) => void) | null = null;
}

class FakeTx {
  error: DOMException | null = null;
  oncomplete: ((ev: Event) => void) | null = null;
  onabort: ((ev: Event) => void) | null = null;
  onerror: ((ev: Event) => void) | null = null;
  #pending = 0;
  #settled = Boolean(false);
  readonly #stores: Map<string, FakeStoreState>;

  constructor(stores: Map<string, FakeStoreState>) {
    this.#stores = stores;
  }

  abort() {
    if (this.#settled) return;
    this.#settled = true;
    queueMicrotask(() => this.onabort?.(new Event("abort")));
  }

  objectStore(storeName: string): IDBObjectStore {
    const state: FakeStoreState = this.#stores.get(storeName) ?? {
      entries: new Map(),
      keyPath: null,
    };
    const schedule = <T>(compute: () => T, req = new FakeReq<T>()): IDBRequest<T> => {
      this.#pending += 1;
      queueMicrotask(() => {
        if (this.#settled) return;
        req.result = compute();
        req.onsuccess?.(new Event("success"));
        this.#pending -= 1;
        if (this.#pending === 0 && !this.#settled) {
          queueMicrotask(() => {
            if (this.#pending === 0 && !this.#settled) {
              this.#settled = true;
              this.oncomplete?.(new Event("complete"));
            }
          });
        }
      });
      return asIdb<IDBRequest<T>, FakeReq<T>>(req);
    };
    const getByKey = (k: IDBValidKey): object | string | number | boolean | null | undefined => {
      const target = keyToString(k);
      for (const [existing, val] of state.entries.entries()) {
        if (keyToString(existing) === target) return val;
      }
      return undefined;
    };
    const deleteByKey = (k: IDBValidKey) => {
      const target = keyToString(k);
      for (const existing of state.entries.keys()) {
        if (keyToString(existing) === target) state.entries.delete(existing);
      }
    };
    const storeObj = {
      transaction: this,
      index: (field: string) => ({
        getAll: (key: string) =>
          schedule(() =>
            Arr.filter(
              [...state.entries.values()],
              (row) => Predicate.isObject(row) && Reflect.get(row, field) === key,
            ),
          ),
      }),
      get: (k: IDBValidKey) => schedule(() => getByKey(k)),
      getAll: () => schedule(() => [...state.entries.values()]),
      getAllKeys: () => schedule(() => [...state.entries.keys()]),
      openKeyCursor: () => {
        const keys = state.entries.keys();
        const request = new FakeReq<{ primaryKey: IDBValidKey; continue: () => void } | null>();
        const advance = (): void => {
          schedule(() => {
            const next = keys.next();
            return next.done === true ? null : { primaryKey: next.value, continue: advance };
          }, request);
        };
        advance();
        return request;
      },
      put: (value: object | string | number | boolean | null, k?: IDBValidKey) =>
        schedule(() => {
          const resolved = extractKey(value, state.keyPath, k);
          deleteByKey(resolved);
          state.entries.set(resolved, value);
          return resolved;
        }),
      delete: (k: IDBValidKey) =>
        schedule(() => {
          deleteByKey(k);
        }),
      clear: () =>
        schedule(() => {
          state.entries.clear();
        }),
    };
    return asIdb<IDBObjectStore, typeof storeObj>(storeObj);
  }
}

class FakeDb {
  readonly name: string;
  readonly version: number;
  onversionchange: ((ev: Event) => void) | null = null;
  onclose: ((ev: Event) => void) | null = null;
  readonly objectStoreNames: { contains: (n: string) => boolean };
  readonly #stores: Map<string, FakeStoreState>;

  constructor(name: string, version: number, stores: Map<string, FakeStoreState>) {
    this.name = name;
    this.version = version;
    this.#stores = stores;
    this.objectStoreNames = { contains: (n: string) => stores.has(n) };
  }

  createObjectStore(n: string, opts?: IDBObjectStoreParameters): IDBObjectStore {
    const state: FakeStoreState = {
      entries: new Map(),
      keyPath: opts?.keyPath ?? null,
    };
    this.#stores.set(n, state);
    return asIdb<IDBObjectStore, { createIndex: () => object }>({ createIndex: () => ({}) });
  }

  readonly close = () => {
    // Explicit close does not fire onclose in IndexedDB.
  };

  transaction(): IDBTransaction {
    return asIdb<IDBTransaction, FakeTx>(new FakeTx(this.#stores));
  }
}

class FakeIDBFactory {
  readonly #dbs = new Map<string, { version: number; stores: Map<string, FakeStoreState> }>();
  readonly openedDbs: Array<{
    version: number;
    triggerVersionChange: () => void;
    triggerClose: () => void;
  }> = [];

  open(name: string, version = 1): IDBOpenDBRequest {
    const req = new FakeOpenReq();

    queueMicrotask(() => {
      let dbEntry = this.#dbs.get(name);
      const oldVersion = dbEntry?.version ?? 0;
      const needsUpgrade = dbEntry === undefined || dbEntry.version < version;
      if (dbEntry === undefined) {
        dbEntry = { version, stores: new Map() };
        this.#dbs.set(name, dbEntry);
      } else {
        dbEntry.version = version;
      }
      const db = new FakeDb(name, version, dbEntry.stores);
      this.openedDbs.push({
        version,
        triggerVersionChange: () => db.onversionchange?.(new Event("versionchange")),
        triggerClose: () => db.onclose?.(new Event("close")),
      });
      req.result = asIdb<IDBDatabase, FakeDb>(db);
      if (needsUpgrade) {
        const upgradeEvent = Object.assign(new Event("upgradeneeded"), {
          oldVersion,
          newVersion: version,
        });
        req.onupgradeneeded?.(upgradeEvent);
      }
      req.onsuccess?.(new Event("success"));
    });

    return asIdb<IDBOpenDBRequest, FakeOpenReq>(req);
  }

  deleteDatabase(name: string): IDBOpenDBRequest {
    const req = new FakeOpenReq();
    queueMicrotask(() => {
      this.#dbs.delete(name);
      req.onsuccess?.(new Event("success"));
    });
    return asIdb<IDBOpenDBRequest, FakeOpenReq>(req);
  }

  databases(): Promise<Array<IDBDatabaseInfo>> {
    return Promise.resolve(
      Arr.map([...this.#dbs.entries()], ([name, info]) => ({ name, version: info.version })),
    );
  }
}

describe("mobile web local adapters", () => {
  test("a feed reset retains only payment drafts and a session wipe clears them", async () => {
    const result = await Effect.runPromise(
      exerciseFeedReset.pipe(
        Effect.provide(
          idbLayer({
            indexedDB: asIdb<IDBFactory, FakeIDBFactory>(new FakeIDBFactory()),
            storage: undefined,
          }),
        ),
      ),
    );
    expect(result).toEqual(expectedReset);
  });

  test("key-value.web reads, writes, removes, and tolerates missing/throwing storage", async () => {
    const local = new MemoryStorage();
    const session = new MemoryStorage();
    const runKv = <A>(env: KeyValueEnvironment, fn: (kv: KeyValueShape) => Effect.Effect<A>) =>
      Effect.runPromise(
        Effect.gen(function* () {
          const kv = yield* KeyValue;
          return yield* fn(kv);
        }).pipe(Effect.provide(kvLayer(env))),
      );

    const out = await runKv({ local: () => local, session: () => session }, (kv) =>
      Effect.gen(function* () {
        for (const marker of [
          "kvitbit.cleanup:kvitbit-web:u1:w1",
          "kvitbit.redact:kvitbit-web:u1:w1",
        ]) {
          local.setItem(marker, "web");
          const absent = yield* kv.localPresence(marker);
          expect(absent).toEqual(Option.some(false));
          const before = yield* kv.get("local", marker);
          expect(before).toEqual(Option.none());
          yield* kv.set("local", marker, "pending");
          const present = yield* kv.localPresence(marker);
          expect(present).toEqual(Option.some(true));
          const during = yield* kv.get("local", marker);
          expect(during).toEqual(Option.some("pending"));
          yield* kv.remove("local", marker);
          expect(local.getItem(marker)).toBe("web");
        }
        yield* kv.set("local", "k", "v1");
        yield* kv.set("session", "k", "v2");
        const a = yield* kv.get("local", "k");
        const b = yield* kv.get("session", "k");
        yield* kv.remove("local", "k");
        const c = yield* kv.get("local", "k");
        return { a, b, c };
      }),
    );
    expect(out.a).toEqual(Option.some("v1"));
    expect(out.b).toEqual(Option.some("v2"));
    expect(out.c).toEqual(Option.none());

    const missing = await runKv(
      {
        local: () => {
          throw new Error("denied");
        },
        session: () => undefined,
      },
      (kv) => kv.get("local", "k"),
    );
    expect(missing).toEqual(Option.none());
    const unknown = await runKv({ local: () => undefined, session: () => undefined }, (kv) =>
      kv.localPresence("k"),
    );
    expect(unknown).toEqual(Option.none());
  });

  test("coordination.web acquires exclusive locks, handles busy/abort, and fails closed without locks", async () => {
    const runCoord = <A, E>(
      env: CoordinationEnvironment,
      fn: (coord: LocalCoordinationShape) => Effect.Effect<A, E>,
    ) =>
      Effect.runPromise(
        Effect.gen(function* () {
          const coord = yield* LocalCoordination;
          return yield* fn(coord);
        }).pipe(Effect.provide(coordinationLayer(env))),
      );

    const { locks } = makeFakeLocks();
    const listeners: Array<(ev: MessageEvent) => void> = [];
    const channel: NoticeChannel = {
      postMessage: (msg) => {
        for (const l of listeners) l(new MessageEvent("message", { data: msg }));
      },
      addEventListener: (_t, l) => listeners.push(l),
      removeEventListener: (_t, l) => {
        const i = listeners.indexOf(l);
        if (i >= 0) listeners.splice(i, 1);
      },
      close: () => {
        listeners.length = 0;
      },
    };

    const result = await runCoord(
      { locks, channel: () => channel, onLine: () => true, connectivity: undefined },
      (coord) =>
        Effect.gen(function* () {
          expect(coord.locksAvailable).toBe(true);
          const acquired = yield* coord.withLock("db-1", { wait: true }, Effect.succeed("ok"));
          const busy = yield* coord.withLock(
            "db-1",
            { wait: true },
            coord.withLock("db-1", { wait: false }, Effect.succeed("inner")),
          );
          const waiter = yield* Effect.forkChild(
            coord.withLock("db-1", { wait: true }, Effect.never),
          );
          yield* Fiber.interrupt(waiter);
          yield* coord.notify({ database: "db-1", store: "cache", generation: 1 });
          return { acquired, busy };
        }),
    );
    expect(result.acquired).toEqual({ _tag: "Acquired", value: "ok" });
    expect(result.busy).toEqual({ _tag: "Acquired", value: { _tag: "Busy" } });

    const unsupported = await runCoord(
      { locks: undefined, channel: undefined, onLine: () => false, connectivity: undefined },
      (coord) => coord.withLock("db-1", { wait: true }, Effect.succeed("nope")),
    );
    expect(unsupported).toEqual({ _tag: "Unsupported" });
  });

  test("idb persistence opens scopes, persists cache/outbox, lists scopes, and deletes", async () => {
    const fake = new FakeIDBFactory();
    const env: IdbEnvironment = {
      indexedDB: asIdb<IDBFactory, FakeIDBFactory>(fake),
      storage: { persist: () => Promise.resolve(true) },
    };
    const scope: StorageScope = { _tag: "Workspace", userId: "u1", workspaceId: "w1" };

    const runIdb = <A, E>(fn: (p: LocalPersistenceShape) => Effect.Effect<A, E>) =>
      Effect.runPromise(
        Effect.gen(function* () {
          const p = yield* LocalPersistence;
          return yield* fn(p);
        }).pipe(Effect.provide(idbLayer(env))),
      );

    await runIdb((p) =>
      Effect.gen(function* () {
        const storage = yield* p.open(scope);
        const checkpoint = yield* storage.readCheckpoint;
        expect(checkpoint).toEqual(Option.none());
        const outbox = yield* storage.readOutbox;
        expect(outbox).toEqual([]);

        const scopes = yield* p.scopes;
        expect(scopes).toEqual([scope]);

        // A v3 tab cannot decode price list or expense intents and must receive versionchange.
        expect(fake.openedDbs[0]?.version).toBeGreaterThan(3);
        fake.openedDbs[0]?.triggerVersionChange();
        const failure = yield* Effect.flip(storage.readOutbox);
        expect(failure._tag).toBe("StorageVersionChanged");

        yield* p.drop(scope);
        const after = yield* p.scopes;
        expect(after).toEqual([]);
      }),
    );

    // Also exercise fallback when indexedDB.databases is absent (uses registry)
    const noDatabases = new FakeIDBFactory();
    Reflect.defineProperty(noDatabases, "databases", { value: undefined });
    await Effect.runPromise(
      Effect.gen(function* () {
        const p = yield* LocalPersistence;
        const storage = yield* p.open(scope);
        yield* storage.readCheckpoint;
        const scopes = yield* p.scopes;
        expect(scopes).toEqual([scope]);
        yield* p.drop(scope);
        const after = yield* p.scopes;
        expect(after).toEqual([]);
      }).pipe(
        Effect.provide(
          idbLayer({
            indexedDB: asIdb<IDBFactory, FakeIDBFactory>(noDatabases),
            storage: undefined,
          }),
        ),
      ),
    );
  });

  test("remote/site executes same-origin requests and rejects cross-origin or contract writes", async () => {
    const http = HttpClient.make((request) =>
      Effect.succeed(
        HttpClientResponse.fromWeb(
          request,
          new Response('{"ok":true}', {
            status: 200,
            headers: { "content-type": "application/json" },
          }),
        ),
      ),
    );
    const site = makeSite({ http, origin: "https://app.kvitbit.test" });

    const ok = await Effect.runPromise(
      site({
        method: "POST",
        path: "/api/auth/sign-in",
        body: { _tag: "Json", value: { email: "a@b.c" } },
      }),
    );
    expect(ok.status).toBe(200);

    const multipart = await Effect.runPromise(
      site({
        method: "POST",
        path: "/api/upload",
        body: {
          _tag: "Multipart",
          parts: [
            { name: "note", value: "hi" },
            {
              name: "file",
              fileName: "r.txt",
              contentType: "text/plain",
              bytes: new Uint8Array([1, 2]),
            },
          ],
        },
      }),
    );
    expect(multipart.status).toBe(200);

    const rejectedCrossOrigin = await Effect.runPromise(
      site({ method: "GET", path: "//evil.example/steal" }).pipe(Effect.flip),
    );
    expect(rejectedCrossOrigin._tag).toBe("Unexpected");

    const rejectedContractWrite = await Effect.runPromise(
      site({ method: "POST", path: "/api/v1/contacts" }).pipe(Effect.flip),
    );
    expect(rejectedContractWrite._tag).toBe("Unexpected");
  });
});

test("PWA resumes a failed batch and opens older expenses and drafts offline", async () => {
  const adapter = idbLayer({
    indexedDB: asIdb<IDBFactory, FakeIDBFactory>(new FakeIDBFactory()),
    storage: undefined,
  });
  const result = await adapter.pipe(olderDetails, Effect.runPromise);
  expect(result).toEqual({
    offset: 50,
    firstOnSecondPage: { id: "e-5-5", status: "complete" },
    cursor: null,
    draft: "0193a000-0000-7000-8000-000000000108",
    source: "cache",
    status: "complete",
    total: 99,
    firstReads: 1,
    quota: { denial: "Forbidden", offline: "Offline", checkpoint: true, status: "quota" },
  });
}, 30000);

test("mobile LocalRemote exposes exactly the approved operations", async () => {
  const { LocalRemoteLive } = await import("./remote");
  const { LocalRemote, LOCAL_POLICY } = await import("@kvitbit/ui-port/local");
  const { layer, sessionCookie } = await import("@kvitbit/ui-port/api/transport");
  const FetchHttpClient = await import("effect/http/FetchHttpClient");
  const Layer = await import("effect/Layer");
  const Rec = await import("effect/Record");
  const transport = layer({
    baseUrl: "https://site.invalid",
    credentials: sessionCookie,
    acceptLanguage: () => "en",
  }).pipe(Layer.provideMerge(FetchHttpClient.layer));
  const client = await Effect.runPromise(
    LocalRemote.useSync((r) => r.online(() => Effect.void)).pipe(
      Effect.provide(LocalRemoteLive.pipe(Layer.provide(transport))),
    ),
  );
  for (const [group, ops] of Rec.toEntries(LOCAL_POLICY)) {
    const approved = Arr.filter(
      Rec.toEntries<string, object>(ops),
      ([, decision]) => "authority" in decision,
    );
    expect(new Set(Reflect.ownKeys(client[group]))).toEqual(
      new Set(Arr.map(approved, ([key]) => key)),
    );
  }
});
