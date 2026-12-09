/**
 * Web PWA `CaptureStorage` over IndexedDB (`kvitbit-expense-capture`) and fail-closed Web Locks.
 * Handlers are attached synchronously in the same turn as `open()` / `transaction()` (ADR-0014
 * invariant 1) with `onversionchange`, `onblocked`, and `onclose` handling.
 */
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import { fromMobilePromise, runMobileEffect } from "../../runtime/request-intent";
import { PlatformOperationFailed } from "../platform-effect";
import {
  isCaptureEphemeral,
  recordCaptureActivity,
  registerCapturePurgeHook,
} from "./capture-session";
import type { CaptureStorage } from "./capture-storage-port";

const DB_NAME = "kvitbit-expense-capture";
const STORE = "jobs";
const isStoredQueue = Schema.is(Schema.String);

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
      resume(Effect.fail(PlatformOperationFailed.make({ cause: "Capture DB upgrade blocked" })));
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

const inStore = <A>(
  mode: IDBTransactionMode,
  run: (store: IDBObjectStore) => IDBRequest<A>,
): Effect.Effect<A, PlatformOperationFailed> =>
  openDb().pipe(
    Effect.flatMap((db) =>
      Effect.callback<A, PlatformOperationFailed>((resume) => {
        const tx = db.transaction(STORE, mode, { durability: "strict" });
        const request = run(tx.objectStore(STORE));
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

const clearAllJobs = (): Promise<void> =>
  runMobileEffect(
    inStore("readwrite", (store) => store.clear()).pipe(
      Effect.asVoid,
      Effect.orElseSucceed(() => undefined),
    ),
  );

const purgeOtherUserJobs = (userId: string): Promise<void> =>
  runMobileEffect(
    openDb().pipe(
      Effect.flatMap((db) =>
        Effect.callback<void, PlatformOperationFailed>((resume) => {
          const tx = db.transaction(STORE, "readwrite", { durability: "strict" });
          const store = tx.objectStore(STORE);
          const keysReq = store.getAllKeys();
          keysReq.onsuccess = () => {
            for (const key of keysReq.result) {
              if (isStoredQueue(key) && !Str.includes(`"${userId}"`)(key)) {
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
  purgeAll: clearAllJobs,
  purgeOtherUsers: purgeOtherUserJobs,
});

const loadJob = (scope: string) =>
  inStore<unknown>("readonly", (store) => store.get(scope)).pipe(
    Effect.flatMap((value) => {
      if (value === undefined || value === null) return Effect.succeed(null);
      return isStoredQueue(value)
        ? Effect.succeed(value)
        : Effect.fail(PlatformOperationFailed.make({ cause: "Invalid receipt queue in storage" }));
    }),
  );

const saveJob = (scope: string, value: string, previous: string) =>
  isCaptureEphemeral()
    ? Effect.fail(
        PlatformOperationFailed.make({
          cause: "Capture persistence disabled in shared-device mode",
        }),
      )
    : inStore<unknown>("readwrite", (store) => {
        const latest = store.get(scope);
        latest.onsuccess = () => {
          if ((latest.result ?? "[]") === previous) store.put(value, scope);
          else store.transaction.abort();
        };
        return latest;
      }).pipe(
        Effect.andThen(fromMobilePromise(() => recordCaptureActivity()).pipe(Effect.ignore)),
        Effect.asVoid,
      );

const acquireJobLock = <A>(scope: string, work: () => Promise<A>) =>
  navigator.locks === undefined
    ? Effect.fail(PlatformOperationFailed.make({ cause: "Web Locks unavailable" }))
    : fromMobilePromise(() =>
        navigator.locks.request(`kvitbit-expense-capture:${scope}`, work),
      ).pipe(Effect.mapError((error) => PlatformOperationFailed.make({ cause: error.cause })));

export const captureStorage: CaptureStorage = {
  load: (scope) => runMobileEffect(loadJob(scope)),
  save: (scope, value, previous) => runMobileEffect(saveJob(scope, value, previous)),
  lock: (scope, work) => runMobileEffect(acquireJobLock(scope, work)),
};
