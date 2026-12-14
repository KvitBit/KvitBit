import { describe, expect, test } from "bun:test";
import {
  LocalMemory,
  LocalPersistence,
  type ScopeStorage,
  StorageUnavailable,
} from "@kvitbit/ui-port/local";
import AsyncStorage from "@react-native-async-storage/async-storage";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Schema from "effect/Schema";
import { legacySource } from "../src/local/legacy-fence";
import { defaultLayer } from "../src/local/persistence";
import { upgradePersistence } from "../src/local/sqlite-import";
import { sqlitePersistence } from "../src/local/sqlite-persistence";
import { makeSqliteLocks } from "../src/platform/sqlite-lock-factory";
import { database } from "../src/testing/sqlite";
import {
  initialProgress,
  make,
  type Progress,
  ProgressSchema,
  type Workload,
  WorkloadMismatch,
} from "./workload";

const memory = Effect.gen(function* () {
  const origin = yield* LocalMemory.makeOrigin;
  const ports = yield* LocalMemory.tab(origin, { locksAvailable: true });
  return yield* LocalPersistence.pipe(Effect.provide(ports));
});

/** A timed-run shape: reads of every kind, edits past one full pass, enqueue and drain. */
const exercise = Effect.fnUntraced(function* (workload: Workload, storage: ScopeStorage) {
  let progress: Progress = initialProgress;
  for (let i = 0; i < workload.config.records + 3; i++) {
    yield* workload.pointRead(storage, i);
    yield* workload.listRead(storage, i);
    progress = yield* workload.feedEdit(storage, progress);
  }
  yield* workload.lookupRead(storage);
  progress = yield* workload.enqueue(storage, progress);
  progress = yield* workload.enqueue(storage, progress);
  progress = yield* workload.drain(storage, progress);
  return progress;
});

const ProgressJson = Schema.fromJsonString(ProgressSchema);

describe("synthetic workload", () => {
  test("is a pure function of its config", () =>
    Effect.gen(function* () {
      const a = yield* make({ records: 10, pageSize: 2 });
      const b = yield* make({ records: 10, pageSize: 2 });
      expect(a.ids).toEqual(b.ids);
      expect(a.lists).toEqual(b.lists);
      expect(Arr.map(a.ids, (ref) => ref.collection)).toEqual([
        "contacts",
        "priceListItems",
        "expenses",
        "documents",
        "contacts",
        "priceListItems",
        "expenses",
        "documents",
        "contacts",
        "priceListItems",
      ]);
      // contacts 3 ids -> 2 pages; priceListItems unpaged; expenses and documents 2 ids -> 1 page each.
      expect(Arr.map(a.lists, (list) => [list.collection, list.ids.length])).toEqual([
        ["contacts", 2],
        ["contacts", 1],
        ["priceListItems", 3],
        ["expenses", 2],
        ["documents", 2],
      ]);
      expect(new Set(Arr.map(a.lists, (list) => `${list.collection}${list.key}`)).size).toBe(5);
      expect(a.expectedOutbox({ edits: 0, enqueued: 2, drained: 3 })).toEqual([]);
    }).pipe(Effect.runPromise));

  test("rejects an invalid config as a defect", async () => {
    const exit = await Effect.runPromiseExit(make({ records: 0 }));
    expect(Exit.hasDies(exit)).toBe(true);
  });

  test("seeds, runs and verifies against the in-memory store", () =>
    Effect.gen(function* () {
      const persistence = yield* memory;
      const workload = yield* make({ records: 9, pageSize: 2, pendingEdits: 2, batchSize: 4 });
      const report = yield* workload.seed(persistence);
      expect(report).toEqual({ records: 9, lists: 5, intents: 2 });
      const storage = yield* persistence.open(workload.config.scope);
      yield* workload.verify(storage, initialProgress);
      const progress = yield* exercise(workload, storage);
      expect(progress).toEqual({ edits: 12, enqueued: 2, drained: 1 });
      const verified = yield* workload.verify(storage, progress);
      expect(verified).toEqual({ records: 9, lists: 5, intents: 3, cursor: "c12" });
    }).pipe(Effect.runPromise));

  test("reports a mismatch instead of passing on the wrong progress", () =>
    Effect.gen(function* () {
      const persistence = yield* memory;
      const workload = yield* make({ records: 5, pendingEdits: 0 });
      yield* workload.seed(persistence);
      const storage = yield* persistence.open(workload.config.scope);
      const ahead = yield* Effect.flip(workload.verify(storage, { ...initialProgress, edits: 1 }));
      expect(ahead).toBeInstanceOf(WorkloadMismatch);
      expect(ahead).toMatchObject({ check: "checkpoint", expected: "c1", actual: "c0" });
      const queued = yield* Effect.flip(
        workload.verify(storage, { ...initialProgress, enqueued: 1 }),
      );
      expect(queued).toMatchObject({ check: "outbox" });
      const empty = yield* Effect.flip(workload.drain(storage, initialProgress));
      expect(empty).toMatchObject({ check: "drain", actual: null });
      const skipped = yield* Effect.flip(
        workload.enqueue(storage, { ...initialProgress, enqueued: 1 }),
      );
      expect(skipped).toMatchObject({ check: "enqueue", expected: 1, actual: 0 });
      const other = yield* persistence.open({ _tag: "Account", userId: "x" });
      const missing = yield* Effect.flip(workload.pointRead(other, 0));
      expect(missing).toMatchObject({ check: "pointRead", actual: null });
    }).pipe(Effect.runPromise));

  test("survives a SQLite restart with progress persisted as JSON", () =>
    database((a, b) =>
      Effect.gen(function* () {
        const workload = yield* make({ records: 13, pageSize: 3, pendingEdits: 1, batchSize: 5 });
        const first = yield* sqlitePersistence(a);
        yield* workload.seed(first);
        const opened = yield* first.open(workload.config.scope);
        const progress = yield* exercise(workload, opened);
        const saved = yield* Schema.encodeEffect(ProgressJson)(progress);
        const restarted = yield* sqlitePersistence(b);
        const storage = yield* restarted.open(workload.config.scope);
        const verified = yield* Schema.decodeEffect(ProgressJson)(saved).pipe(
          Effect.flatMap((restored) => workload.verify(storage, restored)),
        );
        expect(verified).toEqual({ records: 13, lists: 5, intents: 2, cursor: "c16" });
        yield* workload.pointRead(storage, 7);
        yield* workload.lookupRead(storage);
      }),
    ));
});

test("a failed cache read fences the legacy writer and preserves edits for a compatible retry", () =>
  database((a, b) =>
    Effect.gen(function* () {
      const workload = yield* make({ records: 100 });
      const legacy = yield* LocalPersistence;
      yield* workload.seed(legacy);
      const old = yield* legacy.open(workload.config.scope);
      const progress = yield* exercise(workload, old);
      const locks = makeSqliteLocks({
        tryAcquire: () => Promise.resolve(true),
        release: () => Promise.resolve(),
      });
      // The Bun AsyncStorage stub has no key enumeration. Limit this import to our own scope.
      const base = "kvitbit-native:scope:bench-user:bench-ws";
      const cache = `${base}:cache`;
      const outbox = `${base}:outbox`;
      const source = { ...legacySource, keys: Effect.succeed([cache, outbox]) };
      const before = yield* source.get(outbox);
      expect(before).not.toBeNull();
      // Android CursorWindow can reject a single value even when key enumeration succeeds.
      const blocked = {
        ...source,
        get: (key: string) =>
          key === cache
            ? Effect.fail(StorageUnavailable.make({ reason: "unreadable cache" }))
            : source.get(key),
      };
      for (const connection of [a, b]) {
        const error = yield* upgradePersistence(connection, blocked, locks).pipe(Effect.flip);
        expect(error._tag).toBe("StorageUnavailable");
        const marker = yield* source.marker;
        expect(marker).toBe("frozen");
        const remaining = yield* source.get(outbox);
        expect(remaining).toEqual(before);
        const rejected = yield* old.updateOutbox(() => [[], undefined]).pipe(Effect.flip);
        expect(rejected._tag).toBe("StorageVersionChanged");
      }
      yield* upgradePersistence(a, source, locks);
      const next = yield* upgradePersistence(b, source, locks);
      const reopened = yield* next.open(workload.config.scope);
      yield* workload.verify(reopened, progress);
    }).pipe(Effect.provide(defaultLayer)),
  ).finally(() => AsyncStorage.removeItem("kvitbit-native:sqlite-import")));
