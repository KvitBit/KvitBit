import { describe, expect, test } from "bun:test";
import {
  Bodies,
  type Connection,
  classify,
  type IdbEnvironment,
  makeConnection,
  parseScope,
  persistenceLayer,
  SCOPE_VERSION,
  scopeStorage,
  type TxBody,
  type TxSpec,
  WEB_NAMESPACE,
} from "@kvitbit/local-adapters/browser";
import {
  type CachePlan,
  CachePlanner,
  type CacheState,
  databaseName,
  emptyCache,
  emptyPlan,
  INTENT_KINDS,
  type Intent,
  LocalMemory,
  LocalPersistence,
  type LocalPersistenceService,
  type PersistenceEvent,
  type ScopeStorage,
  type StorageError,
  StorageQuota,
} from "@kvitbit/ui-port/local";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";
import * as References from "effect/References";
import * as Stream from "effect/Stream";
import { IDBFactory } from "fake-indexeddb";
import * as fc from "fast-check";
import { account, fakeIndexedDb, Rows, withoutDatabasesList, workspace } from "./fixtures";

const { checkpoint, intent, list, record } = Rows;

/** Every run forces a scheduler yield after each operation (ADR-0014 invariant 1 test). */
const run = <A, E>(
  environment: IdbEnvironment,
  program: (persistence: LocalPersistenceService) => Effect.Effect<A, E>,
) =>
  Effect.runPromise(
    Effect.gen(function* () {
      const persistence = yield* LocalPersistence;
      return yield* program(persistence);
    }).pipe(
      Effect.provide(persistenceLayer({ namespace: WEB_NAMESPACE, environment })),
      Effect.provideService(References.MaxOpsBeforeYield, 1),
    ),
  );

const runExit = <A, E>(
  environment: IdbEnvironment,
  program: (persistence: LocalPersistenceService) => Effect.Effect<A, E>,
) => run(environment, (persistence) => Effect.exit(program(persistence)));

const failureTag = <A, E extends { readonly _tag: string }>(exit: Exit.Exit<A, E>) =>
  Exit.isFailure(exit)
    ? exit.pipe(
        Exit.findErrorOption,
        Option.map((e) => e._tag),
      )
    : Option.none();

const idsOf = (rows: ReadonlyArray<{ readonly id: string }>) => Arr.map(rows, (row) => row.id);

/** Opens and closes a database directly, as another bundle or the capture adapter would. */
const touchDatabase = (factory: IDBFactory, name: string, version: number) =>
  Effect.runPromise(
    Effect.callback<void>((resume) => {
      const open = factory.open(name, version);
      open.onsuccess = () => {
        open.result.close();
        resume(Effect.void);
      };
    }),
  );

const COLLECTIONS = ["contacts", "documents"] as const;
const IDS = ["a", "b", "c"] as const;
const LIST_KEYS = ["k1", "k2"] as const;

/** Everything the plans below can touch, read back through the adapter. */
const snapshot = (storage: ScopeStorage) =>
  Effect.gen(function* () {
    const records = new Map<string, unknown>();
    const lists = new Map<string, unknown>();
    for (const collection of COLLECTIONS) {
      for (const id of IDS) {
        const row = yield* storage.readRecord(collection, id);
        if (Option.isSome(row)) records.set(CachePlanner.recordKey(collection, id), row.value);
      }
      for (const key of LIST_KEYS) {
        const row = yield* storage.readList(collection, key);
        if (Option.isSome(row)) lists.set(CachePlanner.recordKey(collection, key), row.value);
      }
    }
    return { records, lists, checkpoint: yield* storage.readCheckpoint };
  });

const asComparable = (state: CacheState) => ({
  records: new Map(state.records),
  lists: new Map(state.lists),
  checkpoint: state.checkpoint,
});

const ref = fc.record({ collection: fc.constantFrom(...COLLECTIONS), id: fc.constantFrom(...IDS) });
const planArbitrary: fc.Arbitrary<CachePlan> = fc.record({
  putRecords: fc.array(
    fc
      .record({ ref, revision: fc.nat(3), stale: fc.boolean() })
      .map(({ ref: r, revision, stale }) => record(r.collection, r.id, revision, stale)),
    { maxLength: 4 },
  ),
  deleteRecords: fc.array(ref, { maxLength: 2 }),
  staleRecords: fc.array(ref, { maxLength: 2 }),
  putLists: fc.array(
    fc
      .record({
        collection: fc.constantFrom(...COLLECTIONS),
        key: fc.constantFrom(...LIST_KEYS),
        ids: fc.subarray([...IDS]),
      })
      .map(({ collection, key, ids }) => list(collection, key, ids)),
    { maxLength: 2 },
  ),
  staleLists: fc.subarray([...COLLECTIONS]),
  dropListsWith: fc.array(ref, { maxLength: 2 }),
  readAtCursor: fc.constantFrom<Option.Option<string | null>>(
    Option.none(),
    Option.some(null),
    Option.some("c1"),
    Option.some("c2"),
  ),
  checkpointAfter: fc.constantFrom<Option.Option<string | null>>(
    Option.none(),
    Option.some(null),
    Option.some("c1"),
    Option.some("c2"),
  ),
  checkpoint: fc
    .option(fc.constantFrom("c1", "c2"), { nil: undefined })
    .map((cursor) => (cursor === undefined ? Option.none() : Option.some(checkpoint(cursor)))),
});

describe("IndexedDB persistence: cache", () => {
  test("commitCache stores what the ui-port reference semantics say, under forced yields", async () => {
    await fc.assert(
      fc.asyncProperty(planArbitrary, planArbitrary, async (first, second) => {
        const { environment } = fakeIndexedDb();
        const stored = await run(environment, (persistence) =>
          Effect.gen(function* () {
            const storage = yield* persistence.open(workspace);
            yield* storage.commitCache(first);
            yield* storage.commitCache(second);
            return yield* snapshot(storage);
          }),
        );
        const expected = CachePlanner.applyCachePlan(
          CachePlanner.applyCachePlan(emptyCache, first),
          second,
        );
        expect(stored).toEqual(asComparable(expected));
      }),
      { numRuns: 60 },
    );
  });

  test("a new record invalidates every query in its collection, including empty results", async () => {
    const { environment } = fakeIndexedDb();
    const result = await run(environment, (persistence) =>
      Effect.gen(function* () {
        const storage = yield* persistence.open(workspace);
        yield* storage.commitCache({
          ...emptyPlan,
          putLists: [
            list("contacts", "k1", []),
            list("contacts", "k2", ["a"]),
            list("documents", "k1", ["b"]),
          ],
          checkpoint: Option.some(checkpoint("c1")),
        });
        yield* storage.commitCache(
          CachePlanner.planChanges(
            {
              _tag: "Page",
              changes: [{ seq: 2, collection: "contacts", id: "c", op: "upsert", revision: 1 }],
              hasMore: false,
              nextCursor: "c2",
              tag: "t2",
            },
            "c1",
            1,
          ),
        );
        return yield* snapshot(storage);
      }),
    );
    expect(result.lists.get("contacts/k1")).toMatchObject({ stale: true });
    expect(result.lists.get("contacts/k2")).toMatchObject({ stale: true });
    expect(result.lists.get("documents/k1")).toEqual(list("documents", "k1", ["b"]));
    expect(Option.map(result.checkpoint, (row) => row.cursor)).toEqual(Option.some("c2"));
  });

  test("a put never lowers a cached revision; equal revisions replace", async () => {
    const { environment } = fakeIndexedDb();
    const rows = await run(environment, (persistence) =>
      Effect.gen(function* () {
        const storage = yield* persistence.open(workspace);
        yield* storage.commitCache({ ...emptyPlan, putRecords: [record("contacts", "a", 5)] });
        yield* storage.commitCache({ ...emptyPlan, putRecords: [record("contacts", "a", 4)] });
        const lower = yield* storage.readRecord("contacts", "a");
        yield* storage.commitCache({
          ...emptyPlan,
          putRecords: [{ ...record("contacts", "a", 5), body: { replaced: true } }],
        });
        return [lower, yield* storage.readRecord("contacts", "a")] as const;
      }),
    );
    expect(Option.map(rows[0], (row) => row.revision)).toEqual(Option.some(5));
    expect(Option.map(rows[1], (row) => row.body)).toEqual(Option.some({ replaced: true }));
  });

  test("the checkpoint commits in the page's transaction and wipeCache keeps the outbox", async () => {
    const { environment } = fakeIndexedDb();
    const result = await run(environment, (persistence) =>
      Effect.gen(function* () {
        const storage = yield* persistence.open(workspace);
        yield* storage.updateOutbox(() => [[intent("i1", 1)], undefined]);
        yield* storage.commitCache({
          ...emptyPlan,
          putRecords: [record("documents", "d1", 1)],
          checkpoint: Option.some(checkpoint("c9")),
        });
        const before = yield* storage.readCheckpoint;
        yield* storage.wipeCache;
        return {
          before,
          after: yield* storage.readCheckpoint,
          record: yield* storage.readRecord("documents", "d1"),
          outbox: yield* storage.readOutbox,
        };
      }),
    );
    expect(result.before).toEqual(Option.some(checkpoint("c9")));
    expect(result.after).toEqual(Option.none());
    expect(result.record).toEqual(Option.none());
    expect(idsOf(result.outbox)).toEqual(["i1"]);
  });
});

// --- ADR-0018 atomic settle ----------------------------------------------------------------------

/** Removes `id` from the outbox and reports whether it was there. */
const removeIntent =
  (id: string) =>
  (current: ReadonlyArray<Intent>): readonly [ReadonlyArray<Intent>, boolean] => [
    Arr.filter(current, (row) => row.id !== id),
    Arr.some(current, (row) => row.id === id),
  ];

const settleProgram = (first: CachePlan, settled: CachePlan) => (storage: ScopeStorage) =>
  Effect.gen(function* () {
    yield* storage.updateOutbox(() => [[intent("i1", 1), intent("i2", 2)], undefined]);
    yield* storage.commitCache(first);
    const removed = yield* storage.settle(removeIntent("i1"), (found) => (found ? settled : null));
    const outbox = yield* storage.readOutbox;
    const cache = yield* snapshot(storage);
    return { removed, outbox: idsOf(outbox), cache };
  });

const memoryStorage = Effect.gen(function* () {
  const origin = yield* LocalMemory.makeOrigin;
  const layer = yield* LocalMemory.tab(origin, { locksAvailable: true });
  return yield* Effect.flatMap(LocalPersistence, (persistence) => persistence.open(workspace)).pipe(
    Effect.provide(layer),
  );
});

/**
 * A real connection that logs each transaction and fails the next `failNext` read-write ones
 * (never the wipe) with QuotaExceeded, as `quota.test.ts` does for `commitCache`.
 */
const loggingConnection = Effect.gen(function* () {
  const log: Array<string> = [];
  const quota = { failNext: 0 };
  const real = yield* makeConnection({
    factory: new IDBFactory(),
    name: "kvitbit-web:u1:w1",
    scope: workspace,
    publish: () => undefined,
    opened: Effect.void,
  });
  const runTx = <A>(spec: TxSpec, body: TxBody<A>): Effect.Effect<A, StorageError> =>
    Effect.suspend(() => {
      const name =
        body === Bodies.wipeCache ? "wipe" : `${spec.mode}:${Arr.join(spec.stores, ",")}`;
      log.push(name);
      if (spec.mode === "readwrite" && name !== "wipe" && quota.failNext > 0) {
        quota.failNext -= 1;
        return Effect.fail(StorageQuota.make({}));
      }
      return real.run(spec, body);
    });
  const connection: Connection = { ...real, run: runTx };
  return { storage: scopeStorage(connection), log, quota };
});

const SETTLE_TX = "readwrite:outbox,records,lists,lookups,progress,views,meta";

/** A pre-mutation cached revision, the settle plan that confirms revision 2, and its checkpoint. */
const seeded = {
  ...emptyPlan,
  putRecords: [record("contacts", "a", 1)],
  checkpoint: Option.some(checkpoint("c1")),
};
const confirmed = {
  ...emptyPlan,
  putRecords: [record("contacts", "a", 2)],
  checkpoint: Option.some(checkpoint("c2")),
};

const seedForQuota = Effect.gen(function* () {
  const harness = yield* loggingConnection;
  yield* harness.storage.updateOutbox(() => [[intent("i1", 1), intent("i2", 2)], undefined]);
  yield* harness.storage.commitCache(seeded);
  harness.log.length = 0;
  return harness;
});

const afterSettle = (storage: ScopeStorage, failNext: number, quota: { failNext: number }) =>
  Effect.gen(function* () {
    quota.failNext = failNext;
    const exit = yield* Effect.exit(storage.settle(removeIntent("i1"), () => confirmed));
    const outbox = yield* storage.readOutbox;
    const cached = yield* storage.readRecord("contacts", "a");
    const stored = yield* storage.readCheckpoint;
    return {
      exit,
      outbox: idsOf(outbox),
      revision: Option.map(cached, (row) => row.revision),
      checkpoint: Option.map(stored, (row) => row.cursor),
    };
  });

describe("IndexedDB persistence: atomic settle (ADR-0018)", () => {
  test("settle matches the memory adapter and the ui-port reference semantics, under forced yields", async () => {
    await fc.assert(
      fc.asyncProperty(planArbitrary, planArbitrary, async (first, settled) => {
        const { environment } = fakeIndexedDb();
        const idb = await run(environment, (persistence) =>
          Effect.flatMap(persistence.open(workspace), settleProgram(first, settled)),
        );
        const memory = await Effect.runPromise(
          memoryStorage.pipe(Effect.flatMap(settleProgram(first, settled))),
        );
        const expected = CachePlanner.applyCachePlan(
          CachePlanner.applyCachePlan(emptyCache, first),
          settled,
        );
        expect(idb).toEqual(memory);
        expect(idb).toEqual({ removed: true, outbox: ["i2"], cache: asComparable(expected) });
      }),
      { numRuns: 40 },
    );
  });

  test("the outbox reduction and its cache plan commit in one transaction", async () => {
    const result = await Effect.runPromise(
      Effect.gen(function* () {
        const { storage, log } = yield* loggingConnection;
        yield* storage.updateOutbox(() => [[intent("i1", 1)], undefined]);
        log.length = 0;
        yield* storage.settle(removeIntent("i1"), () => confirmed);
        const withPlan = [...log];
        log.length = 0;
        yield* storage.settle(removeIntent("gone"), () => null);
        return { withPlan, withoutPlan: [...log] };
      }),
    );
    expect(result.withPlan).toEqual([SETTLE_TX]);
    expect(result.withoutPlan).toEqual([SETTLE_TX]);
  });

  test("a cache write that fails inside the settle rolls back the outbox reduction", async () => {
    const { environment } = fakeIndexedDb();
    const result = await run(environment, (persistence) =>
      Effect.gen(function* () {
        const storage = yield* persistence.open(workspace);
        yield* storage.updateOutbox(() => [[intent("i1", 1)], undefined]);
        yield* storage.commitCache(seeded);
        // Structured clone runs the getter: the cache put throws inside the settle transaction.
        const body = {
          get reply(): string {
            throw new Error("unclonable");
          },
        };
        const unclonable = { ...record("contacts", "a", 2), body };
        const exit = yield* Effect.exit(
          storage.settle(removeIntent("i1"), () => ({ ...emptyPlan, putRecords: [unclonable] })),
        );
        const outbox = yield* storage.readOutbox;
        const cached = yield* storage.readRecord("contacts", "a");
        return { exit, outbox: idsOf(outbox), revision: Option.map(cached, (row) => row.revision) };
      }),
    );
    expect(Exit.isFailure(result.exit)).toBe(true);
    expect(result.outbox).toEqual(["i1"]);
    expect(result.revision).toEqual(Option.some(1));
  });

  test("over quota, settle wipes the cache first and retries without the checkpoint", async () => {
    const result = await Effect.runPromise(
      Effect.gen(function* () {
        const { storage, log, quota } = yield* seedForQuota;
        return { ...(yield* afterSettle(storage, 1, quota)), log: [...log] };
      }),
    );
    expect(Exit.isSuccess(result.exit)).toBe(true);
    expect(result.log.slice(0, 3)).toEqual([SETTLE_TX, "wipe", SETTLE_TX]);
    expect(result.outbox).toEqual(["i2"]);
    expect(result.revision).toEqual(Option.some(2));
    expect(result.checkpoint).toEqual(Option.none());
  });

  test("a second quota failure settles the outbox alone, after the wipe, so no stale revision shows", async () => {
    const result = await Effect.runPromise(
      Effect.gen(function* () {
        const { storage, log, quota } = yield* seedForQuota;
        return { ...(yield* afterSettle(storage, 2, quota)), log: [...log] };
      }),
    );
    expect(Exit.isSuccess(result.exit)).toBe(true);
    expect(result.log.slice(0, 4)).toEqual([SETTLE_TX, "wipe", SETTLE_TX, "readwrite:outbox"]);
    expect(result.outbox).toEqual(["i2"]);
    // Neither the pre-mutation revision 1 nor a partial write survives: the cache stays wiped.
    expect(result.revision).toEqual(Option.none());
    expect(result.checkpoint).toEqual(Option.none());
  });

  test("when even the outbox-only settle is over quota, the intent stays queued", async () => {
    const result = await Effect.runPromise(
      Effect.gen(function* () {
        const { storage, quota } = yield* seedForQuota;
        return yield* afterSettle(storage, 3, quota);
      }),
    );
    expect(result.exit).toEqual(Exit.fail(StorageQuota.make({})));
    expect(result.outbox).toEqual(["i1", "i2"]);
    expect(result.revision).toEqual(Option.none());
  });
});

describe("IndexedDB persistence: lost-session stamp", () => {
  test("updateLostAt replaces the stamp in one transaction; wipeCache keeps it, drop deletes it", async () => {
    const { environment } = fakeIndexedDb();
    const result = await run(environment, (persistence) =>
      Effect.gen(function* () {
        const storage = yield* persistence.open(workspace);
        const initial = yield* storage.readLostAt;
        const first = yield* storage.updateLostAt((current) =>
          Option.orElseSome(current, () => 1000),
        );
        const kept = yield* storage.updateLostAt((current) =>
          Option.orElseSome(current, () => 2000),
        );
        yield* storage.wipeCache;
        const afterWipe = yield* storage.readLostAt;
        yield* persistence.drop(workspace);
        const reopened = yield* persistence.open(workspace);
        const afterDrop = yield* reopened.readLostAt;
        const cleared = yield* reopened.updateLostAt(() => Option.some(5));
        const removed = yield* reopened.updateLostAt(() => Option.none());
        const final = yield* reopened.readLostAt;
        return { initial, first, kept, afterWipe, afterDrop, cleared, removed, final };
      }),
    );
    expect(result).toEqual({
      initial: Option.none(),
      first: Option.some(1000),
      kept: Option.some(1000),
      afterWipe: Option.some(1000),
      afterDrop: Option.none(),
      cleared: Option.some(5),
      removed: Option.none(),
      final: Option.none(),
    });
  });

  test("a version 1 database upgrades in place: its outbox stays and the stamp starts empty", async () => {
    const { real, environment } = fakeIndexedDb();
    const name = databaseName(workspace);
    // The version 1 layout as the previous bundle created it, with one queued intent.
    await Effect.runPromise(
      Effect.callback<void>((resume) => {
        const open = real.open(name, 1);
        open.onupgradeneeded = () => {
          const db = open.result;
          db.createObjectStore("records", { keyPath: ["collection", "id"] });
          db.createObjectStore("lists", { keyPath: ["collection", "key"] }).createIndex(
            "collection",
            "collection",
          );
          db.createObjectStore("meta");
          db.createObjectStore("outbox", { keyPath: "id" }).put(intent("i1", 1));
        };
        open.onsuccess = () => {
          open.result.close();
          resume(Effect.void);
        };
      }),
    );
    const result = await run(environment, (persistence) =>
      Effect.gen(function* () {
        const storage = yield* persistence.open(workspace);
        const before = yield* storage.readLostAt;
        const stamped = yield* storage.updateLostAt(() => Option.some(42));
        const outbox = yield* storage.readOutbox;
        return { before, stamped, outbox: idsOf(outbox) };
      }),
    );
    expect(result).toEqual({ before: Option.none(), stamped: Option.some(42), outbox: ["i1"] });
  });
});

test("a read whose cursor the feed has passed lands stale and keeps the stored lists", async () => {
  const { environment } = fakeIndexedDb();
  const result = await run(environment, (persistence) =>
    Effect.gen(function* () {
      const storage = yield* persistence.open(workspace);
      yield* storage.commitCache({
        ...emptyPlan,
        putLists: [list("contacts", "k1", ["a"])],
        checkpoint: Option.some(checkpoint("c2")),
      });
      yield* storage.commitCache({
        ...emptyPlan,
        putRecords: [record("contacts", "a", 3)],
        putLists: [list("contacts", "k1", ["a", "b"])],
        readAtCursor: Option.some("c1"),
      });
      return {
        record: yield* storage.readRecord("contacts", "a"),
        list: yield* storage.readList("contacts", "k1"),
      };
    }),
  );
  expect(Option.map(result.record, (row) => row.stale)).toEqual(Option.some(true));
  expect(Option.map(result.list, (row) => row.ids)).toEqual(Option.some(["a"]));
});

describe("IndexedDB persistence: outbox", () => {
  test("updateOutbox runs the reducer on the current rows inside one transaction", async () => {
    const { environment } = fakeIndexedDb();
    const outcome = await run(environment, (persistence) =>
      Effect.gen(function* () {
        const storage = yield* persistence.open(workspace);
        yield* storage.updateOutbox(() => [[intent("i2", 2), intent("i1", 1)], undefined]);
        const seen = yield* storage.updateOutbox((current) => [
          Arr.filter(current, (row) => row.id !== "i1"),
          idsOf(current),
        ]);
        return { seen, rows: yield* storage.readOutbox };
      }),
    );
    expect(outcome.seen).toEqual(["i1", "i2"]);
    expect(idsOf(outcome.rows)).toEqual(["i2"]);
  });

  test("concurrent updates under forced yields lose no write", async () => {
    const { environment } = fakeIndexedDb();
    const rows = await run(environment, (persistence) =>
      Effect.gen(function* () {
        const storage = yield* persistence.open(workspace);
        yield* Effect.forEach(
          Arr.range(1, 40),
          (seq) =>
            storage.updateOutbox((current): readonly [ReadonlyArray<Intent>, undefined] => [
              [...current, intent(`i${seq}`, seq)],
              undefined,
            ]),
          { concurrency: "unbounded", discard: true },
        );
        return yield* storage.readOutbox;
      }),
    );
    expect(Arr.map(rows, (row) => row.seq)).toEqual(Arr.range(1, 40));
  });

  test("an undecodable outbox row aborts the update and is never dropped", async () => {
    const { environment, real } = fakeIndexedDb();
    const exit = await runExit(environment, (persistence) =>
      Effect.gen(function* () {
        const storage = yield* persistence.open(workspace);
        yield* storage.updateOutbox(() => [[intent("i1", 1)], undefined]);
        yield* Effect.callback<void>((resume) => {
          const open = real.open("kvitbit-web:u1:w1");
          open.onsuccess = () => {
            const tx = open.result.transaction("outbox", "readwrite");
            tx.objectStore("outbox").put({ id: "broken", kind: "nope" });
            tx.oncomplete = () => {
              open.result.close();
              resume(Effect.void);
            };
          };
        });
        return yield* storage.updateOutbox(() => [[], "cleared"]);
      }),
    );
    const exitTag = failureTag(exit);
    expect(exitTag).toEqual(Option.some("StorageAborted"));
    const kept = await run(environment, (persistence) =>
      Effect.flatMap(persistence.open(workspace), (storage) => Effect.exit(storage.readOutbox)),
    );
    const keptTag = failureTag(kept);
    expect(keptTag).toEqual(Option.some("StorageAborted"));
  });

  test("a reducer that throws rolls the transaction back", async () => {
    const { environment } = fakeIndexedDb();
    const result = await run(environment, (persistence) =>
      Effect.gen(function* () {
        const storage = yield* persistence.open(workspace);
        yield* storage.updateOutbox(() => [[intent("i1", 1)], undefined]);
        const exit = yield* Effect.exit(
          storage.updateOutbox((): readonly [ReadonlyArray<Intent>, undefined] => {
            throw new Error("reducer bug");
          }),
        );
        return { exit, rows: yield* storage.readOutbox };
      }),
    );
    const result_exitTag = failureTag(result.exit);
    expect(result_exitTag).toEqual(Option.some("StorageAborted"));
    expect(idsOf(result.rows)).toEqual(["i1"]);
  });
});

describe("IndexedDB persistence: connection lifecycle", () => {
  test.each([
    [2, "contacts.create", "templates.removeSchedule"],
    [3, "templates.create", "priceList.create"],
    [3, "templates.create", "expenses.record"],
    [4, "priceList.create", "notifications.updatePreferences"],
    [4, "priceList.create", "workspaceNotifications.updatePreferences"],
    [4, "expenses.record", "workspaceWebhooks.updateWebhook"],
    [4, "expenses.record", "bankMovements.updateFeed"],
  ] as const)(
    "upgrading a live v%i outbox preserves %s and fences old clients before %s",
    async (version, priorKind, newKind) => {
      const { factory, environment } = fakeIndexedDb();
      // Pin the previous tab's open request to the last version with the old intent vocabulary.
      const previous = persistenceLayer({
        namespace: WEB_NAMESPACE,
        environment: {
          ...environment,
          indexedDB: { ...factory, open: (name) => factory.open(name, version) },
        },
      });
      const prior: Intent = { ...intent("prior", 1), kind: priorKind };
      const newer: Intent = { ...intent("newer", 2), kind: newKind };
      await run(environment, (current) =>
        Effect.gen(function* () {
          const oldTab = yield* LocalPersistence;
          const older = yield* oldTab.open(workspace);
          yield* older.updateOutbox(() => [[prior], undefined]);
          const updated = yield* current.open(workspace);
          yield* updated.updateOutbox((rows) => [[...rows, newer], undefined]);
          const write = yield* Effect.exit(older.updateOutbox(() => [[], undefined]));
          expect(failureTag(write)).toEqual(Option.some("StorageVersionChanged"));
          const staleRead = yield* Effect.exit(older.readOutbox);
          const preserved = yield* updated.readOutbox;
          expect(failureTag(staleRead)).toEqual(Option.some("StorageVersionChanged"));
          expect(preserved).toEqual([prior, newer]);
        }).pipe(Effect.provide(previous)),
      );
    },
  );

  test("SCOPE_VERSION matches the known INTENT_KINDS vocabulary (ADR-0014 invariant 2)", () => {
    // Adding an IntentKind must bump SCOPE_VERSION in both apps/web and apps/mobile so older tabs
    // receive versionchange instead of failing to decode the new outbox row.
    expect(SCOPE_VERSION).toBe(6);
    expect([...INTENT_KINDS]).toEqual([
      "priceList.create",
      "priceList.update",
      "expenses.record",
      "expenses.edit",
      "templates.create",
      "templates.update",
      "templates.removeSchedule",
      "notifications.markRead",
      "notifications.updatePreferences",
      "workspaceNotifications.updatePreferences",
      "workspaceWebhooks.updateWebhook",
      "bankMovements.updateFeed",
      "contacts.create",
      "contacts.update",
      "documents.createDraft",
      "documents.editDraft",
      "documents.discardDraft",
      "workspace.updateSettings",
      "branding.updateBranding",
      "account.updatePreferences",
    ]);
  });

  test("versionchange closes the connection and turns the scope read-only", async () => {
    const { environment, real } = fakeIndexedDb();
    const events: Array<PersistenceEvent> = [];
    const exit = await run(environment, (persistence) =>
      Effect.gen(function* () {
        yield* Effect.forkChild(
          Stream.runForEach(persistence.events, (event) => Effect.sync(() => events.push(event))),
          { startImmediately: true },
        );
        const storage = yield* persistence.open(workspace);
        yield* Effect.callback<void>((resume) => {
          const upgrade = real.open("kvitbit-web:u1:w1", SCOPE_VERSION + 1);
          upgrade.onsuccess = () => {
            upgrade.result.close();
            resume(Effect.void);
          };
        });
        const result = yield* Effect.exit(storage.readOutbox);
        yield* Effect.yieldNow;
        return result;
      }),
    );
    expect(exit).toEqual(Exit.fail(expect.objectContaining({ readOnly: true })));
    const exitTag = failureTag(exit);
    expect(exitTag).toEqual(Option.some("StorageVersionChanged"));
    expect(events).toContainEqual({ _tag: "ReadOnly" });
  });

  test("VersionError (an older bundle) is StorageVersionChanged{readOnly}", async () => {
    const { environment, real } = fakeIndexedDb();
    await touchDatabase(real, "kvitbit-web:u1:w1", SCOPE_VERSION + 1);
    const exit = await runExit(environment, (persistence) => persistence.open(workspace));
    const exitTag = failureTag(exit);
    expect(exitTag).toEqual(Option.some("StorageVersionChanged"));
  });

  test("an abnormal close reopens, wipes the suspect cache and keeps the outbox", async () => {
    const { environment, opened } = fakeIndexedDb();
    const events: Array<PersistenceEvent> = [];
    const result = await run(environment, (persistence) =>
      Effect.gen(function* () {
        yield* Effect.forkChild(
          Stream.runForEach(persistence.events, (event) => Effect.sync(() => events.push(event))),
          { startImmediately: true },
        );
        const storage = yield* persistence.open(workspace);
        yield* storage.updateOutbox(() => [[intent("i1", 1)], undefined]);
        yield* storage.commitCache({ ...emptyPlan, putRecords: [record("contacts", "a", 1)] });
        // What the browser does on abnormal closure: the handle dies, then `close` fires.
        for (const request of opened) {
          request.result.close();
          request.result.onclose?.call(request.result, new Event("close"));
        }
        const outbox = yield* storage.readOutbox;
        const cached = yield* storage.readRecord("contacts", "a");
        yield* Effect.yieldNow;
        return { outbox, cached };
      }),
    );
    expect(idsOf(result.outbox)).toEqual(["i1"]);
    expect(result.cached).toEqual(Option.none());
    expect(events).toContainEqual({ _tag: "Reopened", scope: workspace });
  });

  test("a late close event from a replaced handle leaves the reopened handle and cache alone", async () => {
    const { environment, opened } = fakeIndexedDb();
    const events: Array<PersistenceEvent> = [];
    const result = await run(environment, (persistence) =>
      Effect.gen(function* () {
        yield* Effect.forkChild(
          Stream.runForEach(persistence.events, (event) => Effect.sync(() => events.push(event))),
          { startImmediately: true },
        );
        const storage = yield* persistence.open(workspace);
        yield* storage.readOutbox;
        const first = opened[0]?.result;
        first?.close();
        first?.onclose?.call(first, new Event("close"));
        yield* storage.commitCache({ ...emptyPlan, putRecords: [record("contacts", "b", 1)] });
        // The dead handle reports again (or a stale transaction fails on it) after the reopen.
        first?.onclose?.call(first, new Event("close"));
        return { cached: yield* storage.readRecord("contacts", "b"), handles: opened.length };
      }),
    );
    expect(Option.map(result.cached, (row) => row.revision)).toEqual(Option.some(1));
    expect(result.handles).toBe(2);
    expect(Arr.filter(events, (event) => event._tag === "Reopened")).toHaveLength(1);
  });

  test("a connection closed while its open is pending closes the late handle", async () => {
    const { factory, real } = fakeIndexedDb();
    const name = "kvitbit-web:u1:w1";
    // An open handle would block the delete; a closed one lets it through.
    const deleteBlocks = Effect.callback<boolean>((resume) => {
      const request = real.deleteDatabase(name);
      request.onblocked = () => resume(Effect.succeed(true));
      request.onsuccess = () => resume(Effect.succeed(false));
    });
    const { exit, blocked } = await Effect.runPromise(
      Effect.gen(function* () {
        const connection = yield* makeConnection({
          factory,
          name,
          scope: workspace,
          publish: () => undefined,
          opened: Effect.void,
        });
        const pending = yield* Effect.forkChild(Effect.exit(connection.ready), {
          startImmediately: true,
        });
        yield* connection.close;
        const ended = yield* Fiber.join(pending);
        return { exit: ended, blocked: yield* deleteBlocks };
      }),
    );
    const exitTag = failureTag(exit);
    expect(exitTag).toEqual(Option.some("StorageUnavailable"));
    expect(blocked).toBe(false);
  });

  test("a closed handle under a request (Safari UnknownError/InvalidStateError) reopens", async () => {
    const { environment, opened } = fakeIndexedDb();
    const rows = await run(environment, (persistence) =>
      Effect.gen(function* () {
        const storage = yield* persistence.open(workspace);
        yield* storage.updateOutbox(() => [[intent("i1", 1)], undefined]);
        for (const request of opened) request.result.close();
        return yield* storage.readOutbox;
      }),
    );
    expect(idsOf(rows)).toEqual(["i1"]);
  });
});

describe("IndexedDB persistence: scopes and drop", () => {
  test("scopes lists only kvitbit-web databases; drop deletes one and spares the capture store", async () => {
    const { environment, real } = fakeIndexedDb();
    await touchDatabase(real, "kvitbit-expense-capture", 1);
    const result = await run(environment, (persistence) =>
      Effect.gen(function* () {
        yield* persistence.open(workspace);
        yield* persistence.open(account);
        const before = yield* persistence.scopes;
        yield* persistence.drop(workspace);
        return { before, after: yield* persistence.scopes };
      }),
    );
    expect(result.before).toEqual(expect.arrayContaining([workspace, account]));
    expect(result.before).toHaveLength(2);
    expect(result.after).toEqual([account]);
    const names = Arr.map(await real.databases(), (info) => info.name);
    expect(names).toContain("kvitbit-expense-capture");
  });

  test("without indexedDB.databases() the registry database lists the scopes", async () => {
    const factory = withoutDatabasesList();
    const environment: IdbEnvironment = { indexedDB: factory, storage: undefined };
    const result = await run(environment, (persistence) =>
      Effect.gen(function* () {
        yield* persistence.open(workspace);
        yield* persistence.open(account);
        yield* persistence.drop(account);
        return yield* persistence.scopes;
      }),
    );
    expect(result).toEqual([workspace]);
  });

  test("a drop blocked by another tab's open connection reports update pending until it closes", async () => {
    const { environment, real } = fakeIndexedDb();
    const events: Array<PersistenceEvent> = [];
    await run(environment, (persistence) =>
      Effect.gen(function* () {
        yield* Effect.forkChild(
          Stream.runForEach(persistence.events, (event) => Effect.sync(() => events.push(event))),
          { startImmediately: true },
        );
        yield* persistence.open(workspace);
        // An older bundle's connection without a versionchange handler.
        const other = yield* Effect.callback<IDBDatabase>((resume) => {
          const open = real.open("kvitbit-web:u1:w1");
          open.onsuccess = () => resume(Effect.succeed(open.result));
        });
        const dropping = yield* Effect.forkChild(persistence.drop(workspace), {
          startImmediately: true,
        });
        yield* Effect.sleep("20 millis");
        other.close();
        yield* Fiber.join(dropping);
        yield* Effect.yieldNow;
      }),
    );
    expect(events).toEqual([
      { _tag: "UpdatePending", pending: true },
      { _tag: "UpdatePending", pending: false },
    ]);
  });

  test("no IndexedDB is StorageUnavailable; persist() is advisory", async () => {
    const exit = await runExit({ indexedDB: undefined, storage: undefined }, (persistence) =>
      Effect.andThen(persistence.persist, persistence.open(workspace)),
    );
    const exitTag = failureTag(exit);
    expect(exitTag).toEqual(Option.some("StorageUnavailable"));
    const { environment, persisted } = fakeIndexedDb();
    await run(environment, (persistence) => persistence.persist);
    expect(persisted).toEqual([true]);
  });

  test("database names parse back to their scopes", () => {
    expect(parseScope(WEB_NAMESPACE, "kvitbit-web:u1:w1")).toEqual(Option.some(workspace));
    expect(parseScope(WEB_NAMESPACE, "kvitbit-web:u1:account")).toEqual(Option.some(account));
    expect(parseScope(WEB_NAMESPACE, "kvitbit-web:nouser")).toEqual(Option.none());
    expect(parseScope(WEB_NAMESPACE, "kvitbit-expense-capture")).toEqual(Option.none());
  });

  test("DOM failures map onto the ui-port storage errors", () => {
    const tag = (name: string) => classify({ name, message: "m" })._tag;
    expect(tag("QuotaExceededError")).toBe("StorageQuota");
    expect(tag("VersionError")).toBe("StorageVersionChanged");
    expect(tag("UnknownError")).toBe("ConnectionLost");
    expect(tag("InvalidStateError")).toBe("ConnectionLost");
    expect(tag("ConstraintError")).toBe("StorageAborted");
    expect(classify(null)._tag).toBe("StorageAborted");
  });
});
