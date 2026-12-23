/**
 * Regression tests for the counterexamples TLC found in formal/local-outbox/LocalCache.tla: each
 * test runs the interleaving of one mutant config (named in the test) on the real engine, with a
 * remote whose reply is computed first and returned after a hook ran other tabs' steps.
 */

import { describe, expect, test } from "bun:test";
import * as Arr from "effect/Array";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Scope from "effect/Scope";

import {
  type CachePlan,
  CachePlanner,
  databaseName,
  emptyCache,
  type GettableCollection,
  LocalClock,
  LocalMemory,
  LocalPersistence,
  type LocalPersistenceService,
  LocalRemote,
  type Origin,
  StorageQuota,
} from "../../src/local";
import { EngineContext } from "../../src/local/engine/context";
import { LocalEngineTesting, clock as makeTestClock } from "../../src/testing";
import { Fake, makeServer, remoteOf, run, type Server, type Tab, USER, WS } from "./support";

const scope = { _tag: "Workspace", userId: USER, workspaceId: WS } as const;
const T0 = 1_700_000_000_000;

/** One-shot hooks run after the remote computed a reply and before the tab receives it. */
interface Hooks {
  list: Effect.Effect<void> | null;
  send: Effect.Effect<void> | null;
  get: Effect.Effect<void> | null;
}

const take = (hooks: Hooks, key: keyof Hooks) =>
  Effect.suspend(() => {
    const hook = hooks[key];
    hooks[key] = null;
    return hook ?? Effect.void;
  });

const hookedTab = (
  origin: Origin,
  server: Server,
  hooks: Hooks,
  persistence: (inner: LocalPersistenceService) => LocalPersistenceService = (inner) => inner,
) =>
  Effect.gen(function* () {
    const ports = yield* LocalMemory.tab(origin, { locksAvailable: true });
    const inner = yield* LocalPersistence.pipe(Effect.service, Effect.provide(ports));
    const remote = yield* remoteOf(server);
    const clock = yield* makeTestClock(T0);
    const layer = Layer.mergeAll(
      ports,
      Layer.succeed(LocalPersistence, persistence(inner)),
      Layer.succeed(LocalClock, clock),
      Layer.succeed(LocalRemote, {
        ...remote,
        list: (workspaceId, collection, query, tag) =>
          Effect.tap(remote.list(workspaceId, collection, query, tag), () =>
            collection === "contacts" ? take(hooks, "list") : Effect.void,
          ),
        send: (intent, targetId) =>
          Effect.tap(remote.send(intent, targetId), () => take(hooks, "send")),
        get: (workspaceId, collection, id) =>
          Effect.tap(remote.get(workspaceId, collection, id), () => take(hooks, "get")),
      }),
    );
    const engineScope = yield* Scope.make();
    const engine = yield* LocalEngineTesting.makeEngine.pipe(
      Effect.provide(layer),
      Effect.provideService(Scope.Scope, engineScope),
    );
    const tab: Tab = {
      engine,
      store: LocalEngineTesting.makeStore(engine),
      session: LocalEngineTesting.makeSession(engine),
    };
    yield* tab.session.activate(USER);
    return tab;
  });

const twoTabs = (persistence?: (inner: LocalPersistenceService) => LocalPersistenceService) =>
  Effect.gen(function* () {
    const origin = yield* LocalMemory.makeOrigin;
    const server = makeServer();
    const hooks: Hooks = { list: null, send: null, get: null };
    const a = yield* hookedTab(origin, server, hooks, persistence);
    const b = yield* hookedTab(origin, server, hooks);
    return { origin, server, hooks, a, b };
  });

/** A database on the origin from the start, as an earlier session left it. */
const seed = (
  origin: Origin,
  at:
    | typeof scope
    | { readonly _tag: "Workspace"; readonly userId: string; readonly workspaceId: string },
) =>
  Ref.update(origin.databases, (all) =>
    new Map(all).set(databaseName(at), { cache: emptyCache, outbox: [], lostAt: Option.none() }),
  );

const cacheOf = (origin: Origin) =>
  origin.databases.pipe(
    Ref.get,
    Effect.map((all) => all.get(databaseName(scope))?.cache ?? emptyCache),
  );

const contact = (origin: Origin) =>
  Effect.map(cacheOf(origin), (cache) =>
    Option.fromNullishOr(
      cache.records.get(
        CachePlanner.recordKey(
          "contacts" satisfies GettableCollection,
          "01932f5e-7b6a-7c3d-8e9f-000000000001",
        ),
      ),
    ),
  );

describe("cache coverage (LocalCache.tla CacheCovered)", () => {
  test("a read begun and settled without a checkpoint stores nothing (unanchored_fresh)", () => {
    const record = {
      collection: "contacts",
      id: "01932f5e-7b6a-7c3d-8e9f-000000000001",
      revision: 2,
      body: {},
      stale: false,
      storedAt: T0,
    } as const;
    const plan = CachePlanner.readAt(
      { ...CachePlanner.planRemove("contacts", "x"), putRecords: [record] },
      null,
    );
    const applied = CachePlanner.applyCachePlan(emptyCache, plan);
    expect(applied.records.has("contacts/c-1")).toBe(false);
    expect(CachePlanner.guardPlan(Option.none(), plan).putLists).toEqual([]);
  });

  test("a rehydrate list read that raced another tab's feed page lands stale (list_unguarded)", async () => {
    const result = await run(
      Effect.gen(function* () {
        const { origin, server, hooks, a, b } = yield* twoTabs();
        Fake.serverPut(server, "01932f5e-7b6a-7c3d-8e9f-000000000001", "Acme");
        // a's list reply holds revision 1; meanwhile c-1 moves to 2 and b's page covers it
        hooks.list = Effect.suspend(() => {
          Fake.serverPut(server, "01932f5e-7b6a-7c3d-8e9f-000000000001", "Acme Ltd");
          return b.session.sync(WS);
        });
        yield* a.session.sync(WS);
        const cache = yield* cacheOf(origin);
        return { record: yield* contact(origin), checkpoint: cache.checkpoint, lists: cache.lists };
      }),
    );
    expect(Option.map(result.checkpoint, (c) => c.cursor)).toEqual(Option.some("2"));
    expect(Option.map(result.record, (r) => [r.revision, r.stale])).toEqual(Option.some([1, true]));
    expect(
      Arr.filter([...result.lists.values()], (list) => list.collection === "contacts"),
    ).toEqual([]);
  });

  test("a write reply that a later feed page overtook lands stale (drain_no_readat)", async () => {
    const result = await run(
      Effect.gen(function* () {
        const { origin, server, hooks, a, b } = yield* twoTabs();
        yield* a.session.sync(WS);
        Fake.serverPut(server, "01932f5e-7b6a-7c3d-8e9f-000000000001", "Acme");
        // our update lands revision 2; another device writes 3 and b's page covers both
        hooks.send = Effect.suspend(() => {
          Fake.serverPut(server, "01932f5e-7b6a-7c3d-8e9f-000000000001", "Elsewhere");
          return b.session.sync(WS);
        });
        yield* a.store.write("contacts.update", {
          workspaceId: WS,
          contactId: "01932f5e-7b6a-7c3d-8e9f-000000000001",
          expectedRevision: 1,
          payload: { name: "Mine" },
        });
        return yield* contact(origin);
      }),
    );
    expect(Option.map(result, (r) => [r.revision, r.stale])).toEqual(Option.some([2, true]));
  });
});

describe("session loss and sign-out (LocalCache.tla CachesStayEmpty, NoSilentLoss)", () => {
  test("a write reply landing after the session was lost writes no cache (drain_unguarded)", async () => {
    const result = await run(
      Effect.gen(function* () {
        const { origin, server, hooks, a } = yield* twoTabs();
        yield* a.session.sync(WS);
        Fake.serverPut(server, "01932f5e-7b6a-7c3d-8e9f-000000000001", "Acme");
        hooks.send = a.session.onSessionLost;
        yield* a.store.write("contacts.update", {
          workspaceId: WS,
          contactId: "01932f5e-7b6a-7c3d-8e9f-000000000001",
          expectedRevision: 1,
          payload: { name: "Mine" },
        });
        return yield* cacheOf(origin);
      }),
    );
    expect(result.records.size).toBe(0);
  });

  test("a 412's current record landing after the session was lost writes no cache (fetchCurrent)", async () => {
    const result = await run(
      Effect.gen(function* () {
        const { origin, server, hooks, a } = yield* twoTabs();
        Fake.serverPut(server, "01932f5e-7b6a-7c3d-8e9f-000000000001", "Acme");
        yield* a.session.sync(WS);
        // another device moves c-1 to revision 2: our update expecting 1 gets 412
        Fake.serverPut(server, "01932f5e-7b6a-7c3d-8e9f-000000000001", "Elsewhere");
        hooks.get = a.session.onSessionLost;
        const written = yield* a.store.write("contacts.update", {
          workspaceId: WS,
          contactId: "01932f5e-7b6a-7c3d-8e9f-000000000001",
          expectedRevision: 1,
          payload: { name: "Mine" },
        });
        return { written: written._tag, records: (yield* cacheOf(origin)).records.size };
      }),
    );
    expect(result).toEqual({ written: "Stale", records: 0 });
  });

  test("the session notice wipes what landed after the other tab's wipe (notice_only_pauses)", async () => {
    const result = await run(
      Effect.gen(function* () {
        const { origin, server, a, b } = yield* twoTabs();
        Fake.serverPut(server, "01932f5e-7b6a-7c3d-8e9f-000000000001", "Acme");
        yield* a.session.onSessionLost;
        // b has not heard yet: its sync still commits
        yield* b.session.sync(WS);
        const before = (yield* cacheOf(origin)).records.size;
        yield* LocalEngineTesting.onNotice(b.engine, {
          database: databaseName({ _tag: "Account", userId: USER }),
          store: "session",
          generation: 1,
        });
        return {
          before,
          after: yield* cacheOf(origin),
          paused: (yield* Ref.get(b.engine.session)).paused,
        };
      }),
    );
    expect(result.before).toBeGreaterThan(0);
    expect(result.after.records.size).toBe(0);
    expect(result.paused).toBe(true);
  });

  test("a reply landing after sign-out recreates no cache (signout_no_pause)", async () => {
    const result = await run(
      Effect.gen(function* () {
        const { origin, server, hooks, a } = yield* twoTabs();
        Fake.serverPut(server, "01932f5e-7b6a-7c3d-8e9f-000000000001", "Acme");
        hooks.list = Effect.ignore(a.session.signOut("discardUnsynced"));
        yield* a.session.sync(WS);
        return (yield* cacheOf(origin)).records.size;
      }),
    );
    expect(result).toBe(0);
  });

  test("an intent queued while a sign-out drops waits and is kept (signout_no_lock)", async () => {
    const result = await run(
      Effect.gen(function* () {
        const release = yield* Deferred.make<void>();
        const dropping = yield* Deferred.make<void>();
        const gated = (inner: LocalPersistenceService): LocalPersistenceService => ({
          ...inner,
          drop: (dropped) =>
            Deferred.succeed(dropping, undefined).pipe(
              Effect.andThen(Deferred.await(release)),
              Effect.andThen(inner.drop(dropped)),
            ),
        });
        const { origin, a, b } = yield* twoTabs(gated);
        yield* Ref.set(origin.online, false);
        yield* b.store.write("contacts.create", { workspaceId: WS, payload: { name: "First" } });
        const signingOut = yield* Effect.forkChild(a.session.signOut("discardUnsynced"));
        yield* Deferred.await(dropping);
        const writing = yield* Effect.forkChild(
          b.store.write("contacts.create", { workspaceId: WS, payload: { name: "Late" } }),
        );
        yield* Effect.yieldNow;
        const waited = writing.pollUnsafe() === undefined;
        yield* Deferred.succeed(release, undefined);
        yield* Fiber.join(signingOut);
        const written = yield* Fiber.join(writing);
        const all = yield* Ref.get(origin.databases);
        const outbox = all.get(databaseName(scope))?.outbox ?? [];
        return { waited, written: written._tag, kept: outbox.length };
      }),
    );
    expect(result).toEqual({ waited: true, written: "Queued", kept: 1 });
  });

  test("a commit a pause overtook inside its transaction is wiped again (guardCache)", async () => {
    const result = await run(
      Effect.gen(function* () {
        const { origin, a } = yield* twoTabs();
        const storage = yield* a.engine.persistence.open(scope);
        // the session ends while the commit's transaction is open (IndexedDB suspends there)
        const pausing = {
          ...storage,
          commitCache: (plan: CachePlan) =>
            Ref.update(a.engine.session, (state) => ({ ...state, paused: true })).pipe(
              Effect.andThen(storage.commitCache(plan)),
            ),
        };
        yield* EngineContext.guardCache(a.engine, scope, pausing).commitCache(
          CachePlanner.planRecord("contacts", "01932f5e-7b6a-7c3d-8e9f-000000000001", 1, {}, T0),
        );
        return (yield* cacheOf(origin)).records.size;
      }),
    );
    expect(result).toBe(0);
  });

  test("a sign-out whose drop fails gives back the pause it took, not a 401's", async () => {
    const result = await run(
      Effect.gen(function* () {
        const failing = (inner: LocalPersistenceService): LocalPersistenceService => ({
          ...inner,
          drop: () => Effect.fail(StorageQuota.make({})),
        });
        const { origin, a } = yield* twoTabs(failing);
        yield* seed(origin, scope);
        const fresh = yield* Effect.exit(a.session.signOut("discardUnsynced"));
        yield* Ref.update(a.engine.session, (state) => ({ ...state, paused: true }));
        const after401 = yield* Effect.exit(a.session.signOut("discardUnsynced"));
        return {
          failed: Exit.isFailure(fresh) && Exit.isFailure(after401),
          paused: (yield* Ref.get(a.engine.session)).paused,
        };
      }),
    );
    expect(result).toEqual({ failed: true, paused: true });
  });

  test("a sign-out whose drop fails leaves an unpaused tab unpaused", async () => {
    const result = await run(
      Effect.gen(function* () {
        const failing = (inner: LocalPersistenceService): LocalPersistenceService => ({
          ...inner,
          drop: () => Effect.fail(StorageQuota.make({})),
        });
        const { origin, a } = yield* twoTabs(failing);
        yield* seed(origin, scope);
        const exit = yield* Effect.exit(a.session.signOut("discardUnsynced"));
        return {
          failed: Exit.isFailure(exit),
          paused: (yield* Ref.get(a.engine.session)).paused,
        };
      }),
    );
    expect(result).toEqual({ failed: true, paused: false });
  });

  test("activation retires another user's database under its admission lock", async () => {
    const result = await run(
      Effect.gen(function* () {
        const { origin, a } = yield* twoTabs();
        const other = { _tag: "Workspace", userId: "user-2", workspaceId: WS } as const;
        yield* seed(origin, other);
        const release = yield* Deferred.make<void>();
        const held = yield* Deferred.make<void>();
        const holder = yield* Effect.forkChild(
          a.engine.coordination.withLock(
            EngineContext.admissionLock(other),
            { wait: true },
            Deferred.succeed(held, undefined).pipe(Effect.andThen(Deferred.await(release))),
          ),
        );
        yield* Deferred.await(held);
        const activating = yield* Effect.forkChild(a.session.activate(USER));
        yield* Effect.yieldNow;
        const waited = activating.pollUnsafe() === undefined;
        const kept = (yield* Ref.get(origin.databases)).has(databaseName(other));
        yield* Deferred.succeed(release, undefined);
        yield* Fiber.join(holder);
        yield* Fiber.join(activating);
        const gone = !(yield* Ref.get(origin.databases)).has(databaseName(other));
        return { waited, kept, gone };
      }),
    );
    expect(result).toEqual({ waited: true, kept: true, gone: true });
  });

  test("enqueue waits for the admission lock", async () => {
    const result = await run(
      Effect.gen(function* () {
        const { origin, a } = yield* twoTabs();
        yield* Ref.set(origin.online, false);
        const release = yield* Deferred.make<void>();
        const held = yield* Deferred.make<void>();
        const holder = yield* Effect.forkChild(
          a.engine.coordination.withLock(
            EngineContext.admissionLock(scope),
            { wait: true },
            Deferred.succeed(held, undefined).pipe(Effect.andThen(Deferred.await(release))),
          ),
        );
        yield* Deferred.await(held);
        const writing = yield* Effect.forkChild(
          a.store.write("contacts.create", { workspaceId: WS, payload: { name: "Acme" } }),
        );
        yield* Effect.yieldNow;
        const waited = writing.pollUnsafe() === undefined;
        yield* Deferred.succeed(release, undefined);
        yield* Fiber.join(holder);
        return { waited, written: (yield* Fiber.join(writing))._tag };
      }),
    );
    expect(result).toEqual({ waited: true, written: "Queued" });
  });
});
