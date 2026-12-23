/**
 * The PWA's file store (ui-port-contracts 5.3 Capture.persist, PWA column): queued receipts live
 * in IndexedDB as `IndexedDbBlob` refs so they survive reloads; other web refs are `ObjectUrl`s.
 * Handlers are attached synchronously in the same turn as `open()` / `transaction()` (ADR-0014).
 */
import * as Effect from "effect/Effect";
import * as Fn from "effect/Function";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Schema from "effect/Schema";
import * as EffectString from "effect/String";
import { fromMobilePromise, runMobileEffect } from "../../runtime/request-intent";
import { PlatformOperationFailed, tryPlatform } from "../platform-effect";
import {
  type IndexedDbBlobRef,
  idbBlobStoreKey,
  indexedDbBlobRef,
  type SavedFileRef,
} from "../transfer/http";
import {
  activeCaptureUserId,
  isCaptureEphemeral,
  registerCapturePurgeHook,
} from "./capture-session";

const isStringKey = Schema.is(Schema.String);

const DB_NAME = "kvitbit-capture";
const STORE = "blobs";

let cachedDb: IDBDatabase | null = null;

const openDb = (): Effect.Effect<IDBDatabase, PlatformOperationFailed> =>
  Effect.callback<IDBDatabase, PlatformOperationFailed>((resume) => {
    if (cachedDb !== null) {
      resume(Effect.succeed(cachedDb));
      return;
    }
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE);
    };
    request.onblocked = () => {
      resume(Effect.fail(PlatformOperationFailed.make({ cause: "Blob DB upgrade blocked" })));
    };
    request.onerror = () => {
      resume(Effect.fail(PlatformOperationFailed.make({ cause: request.error })));
    };
    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => {
        db.close();
        if (cachedDb === db) cachedDb = null;
      };
      db.onclose = () => {
        if (cachedDb === db) cachedDb = null;
      };
      cachedDb = db;
      resume(Effect.succeed(db));
    };
  });

const run = <A>(
  mode: IDBTransactionMode,
  requestFor: (store: IDBObjectStore) => IDBRequest<A>,
): Effect.Effect<A, PlatformOperationFailed> =>
  openDb().pipe(
    Effect.flatMap((db) =>
      Effect.callback<A, PlatformOperationFailed>((resume) => {
        const tx = db.transaction(STORE, mode);
        const request = requestFor(tx.objectStore(STORE));
        tx.oncomplete = () => resume(Effect.succeed(request.result));
        tx.onabort = () =>
          resume(
            Effect.fail(
              PlatformOperationFailed.make({
                cause: tx.error ?? request.error ?? "IndexedDB transaction aborted",
              }),
            ),
          );
        tx.onerror = () =>
          resume(Effect.fail(PlatformOperationFailed.make({ cause: tx.error ?? request.error })));
      }),
    ),
  );

const purgeOtherUserBlobs = (userId: string): Promise<void> =>
  runMobileEffect(
    openDb().pipe(
      Effect.flatMap((db) =>
        Effect.callback<void, PlatformOperationFailed>((resume) => {
          const tx = db.transaction(STORE, "readwrite");
          const store = tx.objectStore(STORE);
          const keysReq = store.getAllKeys();
          const prefix = `${userId}:`;
          keysReq.onsuccess = () => {
            for (const key of keysReq.result) {
              if (isStringKey(key) && !EffectString.startsWith(prefix)(key)) {
                store.delete(key);
              }
            }
          };
          tx.oncomplete = () => resume(Effect.void);
          tx.onabort = () => resume(Effect.void);
          tx.onerror = () => resume(Effect.void);
        }),
      ),
      Effect.orElseSucceed(() => undefined),
    ),
  );

registerCapturePurgeHook({
  purgeAll: () =>
    runMobileEffect(
      run("readwrite", (store) => store.clear()).pipe(
        Effect.asVoid,
        Effect.orElseSucceed(() => undefined),
      ),
    ),
  purgeOtherUsers: purgeOtherUserBlobs,
});

const read = Effect.fn("BlobStore.read")(function* (ref: SavedFileRef) {
  switch (ref._tag) {
    case "IndexedDbBlob": {
      const key = idbBlobStoreKey(ref);
      const value = yield* run<unknown>("readonly", (store) => store.get(key));
      return value instanceof Blob ? value : null;
    }
    case "ObjectUrl": {
      const fetch = yield* FetchHttpClient.Fetch;
      const response = yield* fromMobilePromise(() => fetch(ref.url));
      return yield* fromMobilePromise(() => response.blob());
    }
    case "FileUri":
    case "UnavailableReceipt":
      return null;
  }
});

export const blobOf = (ref: SavedFileRef): Promise<Blob | null> =>
  runMobileEffect(read(ref).pipe(Effect.orElseSucceed(() => null)));

export const putBlob: {
  (blob: Blob): (key: string) => Promise<IndexedDbBlobRef>;
  (key: string, blob: Blob): Promise<IndexedDbBlobRef>;
} = Fn.dual(2, (key: string, blob: Blob): Promise<IndexedDbBlobRef> => {
  const ref = indexedDbBlobRef({ userId: activeCaptureUserId() ?? "anon", key });
  const scopedKey = idbBlobStoreKey(ref);
  return runMobileEffect(
    isCaptureEphemeral()
      ? Effect.fail(
          PlatformOperationFailed.make({
            cause: "Capture persistence disabled in shared-device mode",
          }),
        )
      : run("readwrite", (store) => store.put(blob, scopedKey)).pipe(Effect.as(ref)),
  );
});

const remove = Effect.fn("BlobStore.remove")(function* (ref: SavedFileRef) {
  switch (ref._tag) {
    case "IndexedDbBlob": {
      const key = idbBlobStoreKey(ref);
      yield* Effect.ignore(run("readwrite", (store) => store.delete(key)));
      return;
    }
    case "ObjectUrl":
      yield* tryPlatform(() => URL.revokeObjectURL(ref.url));
      return;
    case "FileUri":
    case "UnavailableReceipt":
      return;
  }
});

export const deleteBlob = (ref: SavedFileRef): Promise<void> => runMobileEffect(remove(ref));
