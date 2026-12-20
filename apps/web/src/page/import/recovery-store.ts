import type { LocalStoreService } from "@kvitbit/ui-port/local";
import {
  decodePendingImport,
  encodePendingImport,
  type PendingImportRecord,
} from "@kvitbit/ui-port/view-models";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Semaphore from "effect/Semaphore";
import { RecoveryLocks } from "../../app/api";

const MAX_RECOVERY_SLOTS = 8;

const slotKeys = (storageKey: string): ReadonlyArray<string> => [
  storageKey,
  ...Arr.makeBy(MAX_RECOVERY_SLOTS - 1, (index) => `${storageKey}:slot:${index + 1}`),
];

const localLocks = new Map<string, { readonly semaphore: Semaphore.Semaphore; users: number }>();

const withLocalLock = <A>(storageKey: string, work: Effect.Effect<A>): Effect.Effect<A> =>
  Effect.acquireUseRelease(
    Effect.sync(() => {
      const lock = localLocks.get(storageKey) ?? { semaphore: Semaphore.makeUnsafe(1), users: 0 };
      lock.users += 1;
      localLocks.set(storageKey, lock);
      return lock;
    }),
    (lock) => lock.semaphore.withPermits(1)(work),
    (lock) =>
      Effect.sync(() => {
        lock.users -= 1;
        if (lock.users === 0) localLocks.delete(storageKey);
      }),
  );

/** Serializes recovery slot mutations in-process and across tabs via browser Web Locks. */
const withRecoveryLock = <A>(storageKey: string, work: Effect.Effect<A>): Effect.Effect<A> =>
  withLocalLock(
    storageKey,
    Effect.serviceOption(RecoveryLocks).pipe(
      Effect.flatMap((locks) =>
        Option.isSome(locks) ? locks.value.withLock(`import-recovery:${storageKey}`, work) : work,
      ),
    ),
  );

/** Strips historic counts, reasons, and references so storage only retains opaque recovery metadata. */
const toOpaquePending = (record: PendingImportRecord): PendingImportRecord =>
  record.delivery === undefined
    ? {
        handle: record.handle,
        provider: record.provider,
        include: record.include,
        phase: record.phase,
        updatedAt: record.updatedAt,
      }
    : {
        handle: record.handle,
        provider: record.provider,
        include: record.include,
        phase: record.phase,
        updatedAt: record.updatedAt,
        delivery: record.delivery,
      };

export const hasLegacyCachedDetails = (record: PendingImportRecord): boolean =>
  record.status !== undefined || record.reference !== undefined || record.attemptId !== undefined;

const readRaw = (store: LocalStoreService, key: string): Effect.Effect<Option.Option<string>> =>
  store.keyValue.get("local", key).pipe(Effect.catchCause(() => Effect.succeedNone));

const readSlot = (
  store: LocalStoreService,
  key: string,
): Effect.Effect<PendingImportRecord | null> =>
  readRaw(store, key).pipe(
    Effect.map((raw) => raw.pipe(Option.flatMap(decodePendingImport), Option.getOrNull)),
  );

const findSlotForHandle = Effect.fn("Import.findSlotForHandle")(function* (
  store: LocalStoreService,
  keys: ReadonlyArray<string>,
  handle: string,
) {
  let firstEmpty: string | null = null;

  for (const key of keys) {
    const raw = yield* readRaw(store, key);
    if (Option.isNone(raw)) {
      // A failed storage read also returns None. Only explicit absence is safe.
      const present = yield* store.keyValue
        .localPresence(key)
        .pipe(Effect.catchCause(() => Effect.succeedNone));
      if (Option.isSome(present) && !present.value) firstEmpty ??= key;
      continue;
    }
    const decoded = decodePendingImport(raw.value);
    if (Option.isNone(decoded)) continue;
    if (decoded.value.handle === handle) return key;
  }
  return firstEmpty;
});

const readSlotsUnlocked = Effect.fn("Import.readSlotsUnlocked")(function* (
  store: LocalStoreService,
  storageKey: string,
) {
  const seen = new Set<string>();
  const records: Array<PendingImportRecord> = [];
  for (const key of slotKeys(storageKey)) {
    const record = yield* readSlot(store, key);
    if (record === null || seen.has(record.handle)) continue;
    seen.add(record.handle);
    records.push(record);
  }
  return records;
});

/** Reads every live recovery handle across this user+workspace's slots. */
export const readAllPending = ({
  store,
  storageKey,
}: {
  readonly store: LocalStoreService;
  readonly storageKey: string | null;
}): Effect.Effect<ReadonlyArray<PendingImportRecord>> =>
  storageKey === null
    ? Effect.succeed([])
    : withRecoveryLock(storageKey, readSlotsUnlocked(store, storageKey));

/** Persists a prepared handle into an unoccupied slot and verifies readback before admission. */
export const persistPreparedSlot = Effect.fn("Import.persistPreparedSlot")(function* ({
  store,
  storageKey,
  record,
}: {
  readonly store: LocalStoreService;
  readonly storageKey: string | null;
  readonly record: PendingImportRecord;
}) {
  if (storageKey === null) return false;
  const opaque = toOpaquePending(record);
  const encoded = encodePendingImport(opaque);
  if (Option.isNone(encoded)) return false;
  return yield* withRecoveryLock(
    storageKey,
    Effect.gen(function* () {
      const targetKey = yield* findSlotForHandle(store, slotKeys(storageKey), opaque.handle);
      if (targetKey === null) return false;
      const written = yield* store.keyValue.set("local", targetKey, encoded.value).pipe(
        Effect.as(true),
        Effect.catchCause(() => Effect.succeed(false)),
      );
      if (!written) return false;
      const verified = yield* readSlot(store, targetKey);
      return verified !== null && verified.handle === opaque.handle;
    }),
  );
});

/** Updates an attempt's own opaque slot without ever overwriting another handle's slot. */
export const upsertOpaquePending = ({
  store,
  storageKey,
  record,
}: {
  readonly store: LocalStoreService;
  readonly storageKey: string | null;
  readonly record: PendingImportRecord;
}): Effect.Effect<void> => {
  if (storageKey === null) return Effect.void;
  const opaque = toOpaquePending(record);
  const encoded = encodePendingImport(opaque);
  if (Option.isNone(encoded)) return Effect.void;
  return withRecoveryLock(
    storageKey,
    Effect.gen(function* () {
      const targetKey = yield* findSlotForHandle(store, slotKeys(storageKey), opaque.handle);
      if (targetKey === null) return;
      yield* store.keyValue.set("local", targetKey, encoded.value).pipe(Effect.ignore);
    }),
  );
};

/** Updates an existing slot for `handle` using opaque metadata only; no-op if already cleared. */
export const updateOpaquePending = ({
  store,
  storageKey,
  handle,
  updatedAt,
}: {
  readonly store: LocalStoreService;
  readonly storageKey: string | null;
  readonly handle: string;
  readonly updatedAt: string;
}): Effect.Effect<void> => {
  if (storageKey === null) return Effect.void;
  return withRecoveryLock(
    storageKey,
    Effect.gen(function* () {
      for (const key of slotKeys(storageKey)) {
        const existing = yield* readSlot(store, key);
        if (existing === null || existing.handle !== handle) continue;
        const encoded = encodePendingImport(
          toOpaquePending({ ...existing, phase: "submitted", updatedAt }),
        );
        if (Option.isSome(encoded)) {
          yield* store.keyValue.set("local", key, encoded.value).pipe(Effect.ignore);
        }
        return;
      }
    }),
  );
};

/** Removes only the slot(s) belonging to `handle`; never erases another submission's slot. */
export const removePendingHandle = ({
  store,
  storageKey,
  handle,
}: {
  readonly store: LocalStoreService;
  readonly storageKey: string | null;
  readonly handle: string | null;
}): Effect.Effect<void> => {
  if (storageKey === null || handle === null) return Effect.void;
  return withRecoveryLock(
    storageKey,
    Effect.gen(function* () {
      for (const key of slotKeys(storageKey)) {
        const stored = yield* readSlot(store, key);
        if (stored !== null && stored.handle === handle) {
          yield* store.keyValue.remove("local", key).pipe(Effect.ignore);
        }
      }
    }),
  );
};

/** Removes every recovery slot for this user+workspace (used only on workspace auth revocation). */
export const removeAllPending = ({
  store,
  storageKey,
}: {
  readonly store: LocalStoreService;
  readonly storageKey: string | null;
}): Effect.Effect<void> => {
  if (storageKey === null) return Effect.void;
  return withRecoveryLock(
    storageKey,
    Effect.forEach(
      slotKeys(storageKey),
      (key) => store.keyValue.remove("local", key).pipe(Effect.ignore),
      { concurrency: 1, discard: true },
    ),
  );
};
