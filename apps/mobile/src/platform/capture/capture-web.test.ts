import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { indexedDbBlobRef } from "../transfer/http";
import { blobOf, deleteBlob, putBlob } from "./blob-store.web";
import { onCaptureSessionActivate, onCaptureSessionSignOut } from "./capture-session";
import { captureStorage } from "./capture-storage.web";

const asIdb = <T, V>(value: V): T => {
  const erased: unknown = value;
  // biome-ignore lint/nursery/noUnsafeTypeAssertion: minimal in-memory IDB test double
  return erased as T;
};

type StoredEntry = Blob | string | undefined;

interface FakeStoreData {
  readonly entries: Map<IDBValidKey, StoredEntry>;
}

class FakeOpenRequest {
  result: IDBDatabase | undefined = undefined;
  error: DOMException | null = null;
  onupgradeneeded: ((ev: Event) => void) | null = null;
  onblocked: ((ev: Event) => void) | null = null;
  onerror: ((ev: Event) => void) | null = null;
  onsuccess: ((ev: Event) => void) | null = null;
}

class FakeRequest<T> {
  result: T | undefined = undefined;
  error: DOMException | null = null;
  onsuccess: ((ev: Event) => void) | null = null;
  onerror: ((ev: Event) => void) | null = null;
}

class FakeTransaction {
  error: DOMException | null;
  oncomplete: ((ev: Event) => void) | null = null;
  onabort: ((ev: Event) => void) | null = null;
  onerror: ((ev: Event) => void) | null = null;
  #aborted: boolean = false;
  readonly #data: FakeStoreData;

  constructor(data: FakeStoreData, txError: DOMException | null) {
    this.#data = data;
    this.error = txError;
  }

  abort() {
    this.#aborted = true;
  }

  objectStore(): IDBObjectStore {
    const data = this.#data;
    const txError = this.error;
    const schedule = <T>(compute: () => T): IDBRequest<T> => {
      const req = new FakeRequest<T>();
      queueMicrotask(() => {
        if (txError !== null) {
          req.error = txError;
          req.onerror?.(new Event("error"));
          this.onerror?.(new Event("error"));
          return;
        }
        req.result = compute();
        req.onsuccess?.(new Event("success"));
        queueMicrotask(() => {
          if (this.#aborted) this.onabort?.(new Event("abort"));
          else this.oncomplete?.(new Event("complete"));
        });
      });
      return asIdb<IDBRequest<T>, FakeRequest<T>>(req);
    };
    const storeObj = {
      transaction: this,
      get: (key: IDBValidKey) => schedule<StoredEntry>(() => data.entries.get(key)),
      put: (value: StoredEntry, key: IDBValidKey) =>
        schedule<IDBValidKey>(() => {
          data.entries.set(key, value);
          return key;
        }),
      delete: (key: IDBValidKey) =>
        schedule<undefined>(() => {
          data.entries.delete(key);
        }),
      clear: () =>
        schedule<undefined>(() => {
          data.entries.clear();
        }),
      getAllKeys: () => schedule<Array<IDBValidKey>>(() => [...data.entries.keys()]),
    };
    return asIdb<IDBObjectStore, typeof storeObj>(storeObj);
  }
}

class FakeDatabase {
  onversionchange: ((ev: Event) => void) | null = null;
  onclose: ((ev: Event) => void) | null = null;
  readonly objectStoreNames: { contains: (n: string) => boolean };
  readonly #stores: Map<string, FakeStoreData>;
  readonly #takeTxError: () => DOMException | null;

  constructor(stores: Map<string, FakeStoreData>, takeTxError: () => DOMException | null) {
    this.#stores = stores;
    this.#takeTxError = takeTxError;
    this.objectStoreNames = { contains: (storeName: string) => stores.has(storeName) };
  }

  createObjectStore(storeName: string) {
    if (!this.#stores.has(storeName)) this.#stores.set(storeName, { entries: new Map() });
  }

  close() {
    this.onclose?.(new Event("close"));
  }

  transaction(storeName: string): IDBTransaction {
    const data = this.#stores.get(storeName) ?? { entries: new Map() };
    const tx = new FakeTransaction(data, this.#takeTxError());
    return asIdb<IDBTransaction, FakeTransaction>(tx);
  }
}

class FakeIDBFactory {
  readonly #dbs = new Map<string, Map<string, FakeStoreData>>();
  nextOpenMode: "ok" | "blocked" | "error" = "ok";
  nextTxError: DOMException | null = null;
  readonly openedDbs: Array<{
    triggerVersionChange: () => void;
    triggerClose: () => void;
  }> = [];

  open(name: string, _version?: number): IDBOpenDBRequest {
    const req = new FakeOpenRequest();

    queueMicrotask(() => {
      const mode = this.nextOpenMode;
      this.nextOpenMode = "ok";
      if (mode === "blocked") {
        req.onblocked?.(new Event("blocked"));
        return;
      }
      if (mode === "error") {
        req.error = new DOMException("open failed", "UnknownError");
        req.onerror?.(new Event("error"));
        return;
      }
      let stores = this.#dbs.get(name);
      const isNew = stores === undefined;
      if (stores === undefined) {
        stores = new Map<string, FakeStoreData>();
        this.#dbs.set(name, stores);
      }
      const db = new FakeDatabase(stores, () => {
        const err = this.nextTxError;
        this.nextTxError = null;
        return err;
      });
      this.openedDbs.push({
        triggerVersionChange: () => db.onversionchange?.(new Event("versionchange")),
        triggerClose: () => db.onclose?.(new Event("close")),
      });
      req.result = asIdb<IDBDatabase, FakeDatabase>(db);
      if (isNew) {
        req.onupgradeneeded?.(new Event("upgradeneeded"));
      }
      req.onsuccess?.(new Event("success"));
    });

    return asIdb<IDBOpenDBRequest, FakeOpenRequest>(req);
  }
}

describe("web capture blob-store and capture-storage", () => {
  const originalIndexedDB = globalThis.indexedDB;
  let fakeIdb: FakeIDBFactory;

  beforeEach(async () => {
    fakeIdb = new FakeIDBFactory();
    Reflect.defineProperty(globalThis, "indexedDB", {
      value: fakeIdb,
      configurable: true,
      writable: true,
    });
    await onCaptureSessionActivate({ userId: "u1", ephemeral: false });
  });

  afterEach(async () => {
    for (const db of fakeIdb.openedDbs) db.triggerClose();
    await onCaptureSessionSignOut();
    Reflect.defineProperty(globalThis, "indexedDB", {
      value: originalIndexedDB,
      configurable: true,
      writable: true,
    });
  });

  test("blob-store saves, reads, deletes, purges other users, and handles DB lifecycle", async () => {
    const blob = new Blob(["hello"], { type: "text/plain" });
    const ref1 = await putBlob("k1", blob);
    expect(ref1).toEqual(indexedDbBlobRef({ userId: "u1", key: "k1" }));
    const read1 = await blobOf(ref1);
    expect(read1).toBeInstanceOf(Blob);

    await onCaptureSessionActivate({ userId: "u2", ephemeral: false });
    const ref2 = await putBlob("k2", blob);
    expect(ref2).toEqual(indexedDbBlobRef({ userId: "u2", key: "k2" }));

    // Activating u2 purged u1's blobs
    expect(await blobOf(ref1)).toBeNull();
    expect(await blobOf(ref2)).toBeInstanceOf(Blob);

    await deleteBlob(ref2);
    expect(await blobOf(ref2)).toBeNull();

    await onCaptureSessionSignOut();

    // Trigger versionchange so cachedDb resets, then test blocked/error open
    for (const db of fakeIdb.openedDbs) db.triggerVersionChange();
    fakeIdb.nextOpenMode = "blocked";
    await expect(putBlob("k3", blob)).rejects.toThrow();

    fakeIdb.nextOpenMode = "error";
    await expect(putBlob("k4", blob)).rejects.toThrow();

    // Reopen and test transaction error
    await putBlob("k5", blob);
    fakeIdb.nextTxError = new DOMException("tx failed", "AbortError");
    await expect(putBlob("k6", blob)).rejects.toThrow();

    // Ephemeral mode rejects writes
    await onCaptureSessionActivate({ userId: "u2", ephemeral: true });
    await expect(putBlob("k7", blob)).rejects.toThrow();
  });

  test("capture-storage loads, saves with CAS, purges other users, and handles DB lifecycle", async () => {
    const scope1 = '{"userId":"u1","workspaceId":"w1"}';
    const scope2 = '{"userId":"u2","workspaceId":"w2"}';
    expect(await captureStorage.load(scope1)).toBeNull();

    await captureStorage.save(scope1, '[{"id":"j1"}]', "[]");
    expect(await captureStorage.load(scope1)).toBe('[{"id":"j1"}]');

    // CAS mismatch aborts transaction
    await expect(captureStorage.save(scope1, '[{"id":"j2"}]', "[]")).rejects.toThrow();

    await captureStorage.save(scope2, '[{"id":"j2"}]', "[]");
    await onCaptureSessionActivate({ userId: "u2", ephemeral: false });
    expect(await captureStorage.load(scope1)).toBeNull();
    expect(await captureStorage.load(scope2)).toBe('[{"id":"j2"}]');

    await onCaptureSessionSignOut();
    expect(await captureStorage.load(scope2)).toBeNull();

    // Trigger versionchange so cachedDb resets, then test blocked/error open
    for (const db of fakeIdb.openedDbs) db.triggerVersionChange();
    fakeIdb.nextOpenMode = "blocked";
    await expect(captureStorage.load(scope1)).rejects.toThrow();

    fakeIdb.nextOpenMode = "error";
    await expect(captureStorage.load(scope1)).rejects.toThrow();

    // Reopen and test transaction error
    expect(await captureStorage.load(scope1)).toBeNull();
    fakeIdb.nextTxError = new DOMException("tx failed", "AbortError");
    await expect(captureStorage.load(scope1)).rejects.toThrow();

    // Ephemeral mode rejects save
    await onCaptureSessionActivate({ userId: "u2", ephemeral: true });
    await expect(captureStorage.save(scope2, "[]", "[]")).rejects.toThrow();
  });
});
