import { expect, test } from "bun:test";
import {
  CachePlanner,
  type Intent,
  type IntentState,
  LocalClock,
  LocalEngine,
  LocalMemory,
  LocalPersistence,
  LocalRemote,
  OutboxReducer,
  StorageQuota,
  StorageUnavailable,
} from "@kvitbit/ui-port/local";
import AsyncStorage from "@react-native-async-storage/async-storage";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import { makeServer, remoteOf, USER, WS } from "../../../../packages/ui-port/test/local/support";
import { makeSqliteLocks } from "../platform/sqlite-lock-factory";
import { database } from "../testing/sqlite";
import { type ImportSource, legacyAccess, legacySource } from "./legacy-fence";
import type { LegacyCache } from "./legacy-import";
import { defaultLayer } from "./persistence";
import { type Boundary, upgradePersistence } from "./sqlite-import";

const scope = { _tag: "Workspace", userId: USER, workspaceId: WS } as const;
const base = `kvitbit-native:scope:${USER}:${WS}`;
const now = 1700000000000;
const pending = OutboxReducer.enqueue(
  [],
  {
    scope,
    id: "original",
    kind: "contacts.create",
    requestKey: "original-key",
    aggregate: null,
    target: null,
    expectedRevision: null,
    payload: { name: "Sample" },
  },
  now,
).intent;
const states: readonly IntentState[] = [
  { _tag: "Queued" },
  { _tag: "InFlight", since: now },
  { _tag: "Backoff", until: now + 60 },
  { _tag: "NeedsSignIn" },
  { _tag: "Stale", reason: "revisionChanged" },
  { _tag: "Blocked", reason: "rejected", status: 400, code: null },
  { _tag: "Unconfirmed" },
];
const rows: readonly Intent[] = Arr.map(states, (state, seq) => ({
  ...pending,
  state,
  seq,
  id: String(seq),
  requestKey: `key-${seq}`,
  kind: seq === 0 ? "documents.createDraft" : "contacts.update",
  base: { name: "previous" },
  attempts: seq,
  firstSentAt: seq === 0 ? null : now,
}));
const confirmations = [
  { intentId: "sent", collection: "expenses", id: "expense", revision: 4 },
] as const;
const cache: LegacyCache = {
  records: CachePlanner.planRecord("contacts", "c-1", 2, { name: "Acme" }, now).putRecords,
  lists: [
    {
      collection: "documents",
      key: "page",
      ids: ["b", "a"],
      body: { items: [] },
      tag: null,
      storedAt: now,
      stale: false,
    },
  ],
  lookups: [
    {
      id: "config",
      generation: 2,
      body: { profile: "cached" },
      stale: false,
      storedAt: now,
    },
  ],
  progress: [],
  views: [],
  checkpoint: Option.getOrNull(
    CachePlanner.planCheckpoint("cursor", "tag", now, "view").checkpoint,
  ),
};
const other = { ...scope, workspaceId: "other" };
const redacted = {
  id: "config",
  generation: 7,
  body: null,
  storedAt: now,
  stale: true,
} as const;
const encode = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));
const fixture = Effect.fnUntraced(function* (intents: readonly Intent[] = rows) {
  const registry = yield* encode([base]);
  const cached = yield* encode(cache);
  const outbox = yield* encode({ rows: intents, confirmations });
  const values = new Map([
    ["kvitbit-native:scopes", registry],
    [base + ":cache", cached],
    [base + ":lostAt", String(now)],
    [base + ":outbox", outbox],
    ["preferences", "kept"],
  ]);
  let marker: string | null = null;
  const source: ImportSource = {
    keys: Effect.sync(() => [...values.keys()]),
    get: (key) => Effect.sync(() => values.get(key) ?? null),
    remove: (key) =>
      Effect.sync(() => {
        values.delete(key);
      }),
    marker: Effect.sync(() => marker),
    mark: (phase) =>
      Effect.sync(() => {
        marker = phase;
      }),
  };
  let held = false;
  const locks = makeSqliteLocks({
    tryAcquire: () => {
      const free = !held;
      held = true;
      return Promise.resolve(free);
    },
    release: () => {
      held = false;
      return Promise.resolve();
    },
  });
  return { source, values, locks };
});
const boundaries: readonly Boundary[] = [
  "discovered",
  "inserted",
  "validated",
  "marked",
  "committed",
  "readback",
  "sealed",
  "removed",
];
for (const boundary of boundaries)
  test(`restart after ${boundary} preserves the offline snapshot and never restores a dropped scope`, () =>
    database(
      Effect.fnUntraced(function* (a, b) {
        const { source, values, locks } = yield* fixture();
        const staleCache = yield* encode({ ...cache, lookups: [redacted] });
        values.set(`kvitbit-native:scope:${USER}:other:cache`, staleCache);
        const stop = (step: Boundary) =>
          step === boundary ? Effect.fail(StorageQuota.make({})) : Effect.void;
        const failed = yield* upgradePersistence(a, source, locks, undefined, stop).pipe(
          Effect.flip,
        );
        expect(failed._tag).toBe("StorageQuota");
        expect(values.has(base + ":outbox")).toBe(true);
        const store = yield* upgradePersistence(b, source, locks);
        const db = yield* store.open(scope);
        const sibling = yield* store.open(other);
        const stale = yield* sibling.readLookup("config");
        expect(stale).toEqual(Option.some(redacted));
        const saved = yield* db.readOutbox;
        expect(saved).toEqual(rows);
        const loss = yield* db.readLostAt;
        expect(loss).toEqual(Option.some(now));
        const head = yield* db.readCheckpoint;
        expect(Option.getOrNull(head)).toEqual(cache.checkpoint);
        const list = yield* db.readList("documents", "page");
        expect(Option.toArray(list)).toEqual([...cache.lists]);
        const lookup = yield* db.readLookup("config");
        expect(Option.toArray(lookup)).toEqual([...cache.lookups]);
        const record = yield* db.readRecord("contacts", "c-1");
        expect(Option.toArray(record)).toEqual([...cache.records]);
        expect([...values]).toEqual([["preferences", "kept"]]);
        yield* db.updateOutbox(() => [[pending], undefined]);
        const next = yield* upgradePersistence(a, source, locks);
        const newer = yield* (yield* next.open(scope)).readOutbox;
        expect(newer).toEqual([pending]);
        yield* next.drop(scope);
        yield* next.drop(other);
        const again = yield* upgradePersistence(b, source, locks);
        const remaining = yield* again.scopes;
        expect(remaining).toEqual([]);
      }),
    ));

test("an unreadable source and failed committed verification keep the originals", () =>
  database(
    Effect.fnUntraced(function* (a, b) {
      const { source, values, locks } = yield* fixture();
      const unreadable = {
        ...source,
        keys: Effect.fail(StorageUnavailable.make({ reason: "read" })),
      };
      const readError = yield* upgradePersistence(a, unreadable, locks).pipe(Effect.flip);
      expect(readError._tag).toBe("StorageUnavailable");
      const stop = (step: Boundary) =>
        step === "committed" ? Effect.fail(StorageQuota.make({})) : Effect.void;
      yield* upgradePersistence(a, source, locks, undefined, stop).pipe(Effect.flip);
      yield* b`UPDATE local_session SET lost_at=0`;
      const error = yield* upgradePersistence(b, source, locks).pipe(Effect.flip);
      expect(error._tag).toBe("StorageAborted");
      expect(values.has(base + ":outbox")).toBe(true);
    }),
  ));

test("concurrent offline boots resume one request with the original idempotency key", () =>
  database((a, b) =>
    Effect.gen(function* () {
      const { source, locks } = yield* fixture([pending]);
      const [first, second] = yield* Effect.all(
        [upgradePersistence(a, source, locks), upgradePersistence(b, source, locks)],
        { concurrency: 2 },
      );
      const origin = yield* LocalMemory.makeOrigin;
      const server = makeServer();
      const clock = yield* LocalMemory.clock(now + 1);
      const remote = yield* remoteOf(server);
      const boot = Effect.fnUntraced(function* (store: typeof first) {
        const ports = yield* LocalMemory.tab(origin, { locksAvailable: true });
        const engine = yield* LocalEngine.makeEngine.pipe(
          Effect.provideService(LocalPersistence, store),
          Effect.provideService(LocalClock, clock),
          Effect.provideService(LocalRemote, remote),
          Effect.provide(ports),
        );
        yield* LocalEngine.makeSession(engine).activate(USER);
        yield* LocalEngine.drainAll(engine);
      });
      server.up = false;
      yield* Ref.set(origin.online, false);
      yield* boot(first).pipe(Effect.scoped);
      expect(server.sent).toEqual([]);
      server.up = true;
      yield* Ref.set(origin.online, true);
      yield* boot(second).pipe(Effect.scoped);
      const restart = yield* upgradePersistence(a, source, locks);
      yield* boot(restart).pipe(Effect.scoped);
      expect(Arr.map(server.sent, (row) => [row.id, row.requestKey])).toEqual([
        [pending.id, pending.requestKey],
      ]);
    }),
  ));

test("frozen and sealed stores reject cached legacy handles, new opens, listing and drop", async () => {
  const marker = "kvitbit-native:sqlite-import";
  const identity = { _tag: "Account", userId: "upgrade-fence" } as const;
  await Effect.runPromise(
    Effect.gen(function* () {
      const legacy = yield* LocalPersistence;
      const old = yield* legacy.open(identity);
      yield* old.readCheckpoint;
      for (const phase of ["frozen", "sealed"] as const) {
        yield* legacySource.mark(phase);
        for (const operation of [
          legacy.scopes,
          legacy.open(identity),
          legacy.drop(identity),
          old.readCheckpoint,
          old.updateOutbox(() => [[], undefined]),
          old.readOutbox,
        ]) {
          const failure = yield* operation.pipe(Effect.asVoid, Effect.flip);
          expect(failure._tag).toBe("StorageVersionChanged");
        }
      }
    }).pipe(Effect.provide(defaultLayer)),
  ).finally(() => AsyncStorage.removeItem(marker));
});

test("session loss and a different user retire imported data after interrupted cleanup", () =>
  database((a, b) =>
    Effect.gen(function* () {
      const { source, values, locks } = yield* fixture([pending]);
      const stop = (step: Boundary) =>
        step === "removed" ? Effect.fail(StorageQuota.make({})) : Effect.void;
      yield* upgradePersistence(a, source, locks, undefined, stop).pipe(Effect.flip);
      const store = yield* upgradePersistence(b, source, locks);
      const origin = yield* LocalMemory.makeOrigin;
      yield* Ref.set(origin.online, false);
      const clock = yield* LocalMemory.clock(now + 1);
      const remote = yield* remoteOf(makeServer());
      const ports = yield* LocalMemory.tab(origin, { locksAvailable: true });
      const engine = yield* LocalEngine.makeEngine.pipe(
        Effect.provideService(LocalPersistence, store),
        Effect.provideService(LocalClock, clock),
        Effect.provideService(LocalRemote, remote),
        Effect.provide(ports),
      );
      const session = LocalEngine.makeSession(engine);
      yield* session.onSessionLost;
      const loss = yield* (yield* store.open(scope)).readLostAt;
      expect(loss).toEqual(Option.some(now));
      yield* session.activate("different-user");
      yield* session.signOut("discardUnsynced");
      const restart = yield* upgradePersistence(a, source, locks);
      const remaining = yield* restart.scopes;
      expect(remaining).toEqual([]);
      expect([...values.keys()]).toEqual(["preferences"]);
    }).pipe(Effect.scoped),
  ));

test("a sealed source cannot initialize a replacement database or downgrade a future reader", () =>
  database(
    Effect.fnUntraced(function* (a, b) {
      const { source, values, locks } = yield* fixture();
      yield* source.mark("sealed");
      const missing = yield* upgradePersistence(a, source, locks).pipe(Effect.flip);
      expect(missing._tag).toBe("StorageVersionChanged");
      yield* b`PRAGMA user_version=6`;
      const future = yield* upgradePersistence(a, source, locks).pipe(Effect.flip);
      expect(future._tag).toBe("StorageVersionChanged");
      expect(values.has(`${base}:outbox`)).toBe(true);
    }),
  ));

test("lost acknowledgement after the final removal resumes without discovering an empty store", () =>
  database(
    Effect.fnUntraced(function* (a, b) {
      const { source, values, locks } = yield* fixture();
      const interrupted = {
        ...source,
        remove: (key: string) =>
          source
            .remove(key)
            .pipe(
              Effect.andThen(
                key === "kvitbit-native:scopes"
                  ? Effect.fail(StorageUnavailable.make({ reason: "lost acknowledgement" }))
                  : Effect.void,
              ),
            ),
      };
      const failure = yield* upgradePersistence(a, interrupted, locks).pipe(Effect.flip);
      expect(failure._tag).toBe("StorageUnavailable");
      expect([...values.keys()]).toEqual(["preferences"]);
      const resumed = yield* upgradePersistence(
        b,
        { ...source, keys: Effect.die("unexpected discovery") },
        locks,
      );
      const retained = yield* (yield* resumed.open(scope)).readOutbox;
      expect(retained).toEqual(rows);
    }),
  ));

test("a legacy writer checks the fence after acquiring the native cutover lock", async () => {
  const marker = "kvitbit-native:sqlite-import";
  const acquired: string[] = [];
  const released: string[] = [];
  const locks = makeSqliteLocks({
    tryAcquire: async (name) => {
      acquired.push(name);
      await AsyncStorage.setItem(marker, "frozen");
      return true;
    },
    release: (name) => {
      released.push(name);
      return Promise.resolve();
    },
  });
  const failure = await Effect.runPromise(
    Effect.die("stale writer ran").pipe(legacyAccess(locks), Effect.flip),
  ).finally(() => AsyncStorage.removeItem(marker));
  expect(failure._tag).toBe("StorageVersionChanged");
  expect(acquired).toEqual(["local-store-cutover"]);
  expect(released).toEqual(acquired);
});
