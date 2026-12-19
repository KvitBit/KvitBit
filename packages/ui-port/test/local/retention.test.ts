import { describe, expect, test } from "bun:test";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Fn from "effect/Function";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";

import {
  CachePlanner,
  type Intent,
  type Origin,
  OutboxReducer,
  RETAIN_AFTER_LOSS_MS,
  RETAIN_AFTER_NEWEST_MS,
} from "../../src/local";
import { EngineContext } from "../../src/local/engine/context";
import { LocalEngineTesting } from "../../src/testing";
import { Fake, run, type Server, setup, USER, WS } from "./support";

const HOUR = 60 * 60 * 1000;
const workspace = { _tag: "Workspace", workspaceId: WS } as const;
const scope = { _tag: "Workspace", userId: USER, workspaceId: WS } as const;
const DB = `kvitbit-web:${USER}:${WS}`;

const create = (name: string) => ({ workspaceId: WS, payload: { name } });

const goOffline = (origin: Origin, server: Server) =>
  Effect.sync(() => {
    server.up = false;
  }).pipe(Effect.andThen(Ref.set(origin.online, false)));

const goOnline = (origin: Origin, server: Server) =>
  Effect.sync(() => {
    server.up = true;
  }).pipe(Effect.andThen(Ref.set(origin.online, true)));

const database = (origin: Origin, name = DB) =>
  origin.databases.pipe(
    Ref.get,
    Effect.map((all) => all.get(name)),
  );

/** One queued create, then the session is lost: the outbox is stamped and kept. */
const lostWithQueued = Effect.gen(function* () {
  const env = yield* setup();
  yield* goOffline(env.origin, env.server);
  yield* env.tab.store.write("contacts.create", create("Queued"));
  yield* goOnline(env.origin, env.server);
  yield* env.tab.session.onSessionLost;
  return env;
});

const intentAt = (createdAt: number): ReadonlyArray<Intent> =>
  OutboxReducer.enqueue(
    [],
    {
      id: "a",
      kind: "contacts.create",
      scope,
      aggregate: null,
      target: null,
      requestKey: "key-a",
      expectedRevision: null,
      payload: {},
    },
    createdAt,
  ).outbox;

describe("retention rule", () => {
  test("an outbox lives a week past its newest intent or 72 h past the loss, whichever is later", () => {
    const lostAt = 1_000 * HOUR;
    const old = intentAt(lostAt - 200 * HOUR);
    const recent = intentAt(lostAt - HOUR);
    const { retentionExpired } = OutboxReducer;
    expect(retentionExpired(old, lostAt, lostAt + RETAIN_AFTER_LOSS_MS - 1)).toBe(false);
    expect(retentionExpired(old, lostAt, lostAt + RETAIN_AFTER_LOSS_MS)).toBe(true);
    const newestDeadline = lostAt - HOUR + RETAIN_AFTER_NEWEST_MS;
    expect(retentionExpired(recent, lostAt, newestDeadline - 1)).toBe(false);
    expect(retentionExpired(recent, lostAt, newestDeadline)).toBe(true);
    expect(retentionExpired([], lostAt, lostAt + RETAIN_AFTER_LOSS_MS)).toBe(true);
  });

  test("a stamp ahead of the clock counts from now, not from the future", () => {
    const now = 1_000 * HOUR;
    const ahead = now + 500 * HOUR;
    expect(OutboxReducer.retentionExpired([], ahead, now)).toBe(false);
    expect(OutboxReducer.retentionExpired([], ahead, now + RETAIN_AFTER_LOSS_MS)).toBe(false);
  });
});

describe("session-loss retention", () => {
  test("a lost session stamps the outbox once; a later loss never extends it", async () => {
    const result = await run(
      Effect.gen(function* () {
        const { tab, origin, clock } = yield* lostWithQueued;
        const first = (yield* database(origin))?.lostAt;
        yield* clock.advance(10 * HOUR);
        yield* tab.session.onSessionLost;
        const second = (yield* database(origin))?.lostAt;
        return { first, second, start: (yield* clock.now) - 10 * HOUR };
      }),
    );
    expect(result.first).toEqual(Option.some(result.start));
    expect(result.second).toEqual(result.first);
  });

  test("a same-user sign-in clears the stamp and the outbox drains", async () => {
    const result = await run(
      Effect.gen(function* () {
        const { tab, origin, server } = yield* lostWithQueued;
        yield* tab.session.activate(USER);
        yield* LocalEngineTesting.drainAll(tab.engine);
        const db = yield* database(origin);
        return { lostAt: db?.lostAt, outbox: db?.outbox.length, created: server.contacts.size };
      }),
    );
    expect(result).toEqual({ lostAt: Option.none(), outbox: 0, created: 1 });
  });

  test("a paused tick keeps the outbox inside its retention and drops it after", async () => {
    const result = await run(
      Effect.gen(function* () {
        const { tab, origin, clock } = yield* lostWithQueued;
        yield* clock.advance(RETAIN_AFTER_NEWEST_MS - HOUR);
        yield* LocalEngineTesting.tick(tab.engine);
        const inside = (yield* database(origin))?.outbox.length;
        const warned = yield* tab.store.deviceUnsynced;
        yield* clock.advance(HOUR);
        const expiredWarning = yield* tab.store.deviceUnsynced;
        yield* LocalEngineTesting.tick(tab.engine);
        return { inside, warned, expiredWarning, after: yield* database(origin) };
      }),
    );
    expect(result.inside).toBe(1);
    expect(result.warned).toBe(true);
    expect(result.expiredWarning).toBe(false);
    expect(result.after).toBeUndefined();
  });

  test("an anonymous boot sweeps outboxes past their retention", async () => {
    const result = await run(
      Effect.gen(function* () {
        const { origin, server, clock } = yield* lostWithQueued;
        yield* clock.advance(RETAIN_AFTER_NEWEST_MS);
        const fresh = yield* Fake.openTab(origin, server, clock);
        yield* fresh.session.onSessionLost;
        return yield* database(origin);
      }),
    );
    expect(result).toBeUndefined();
  });

  test("a stamp left by a clock that ran ahead is clamped when the sweep sees it", async () => {
    const result = await run(
      Effect.gen(function* () {
        const { tab, origin, clock } = yield* lostWithQueued;
        const storage = yield* tab.engine.persistence.open(scope);
        const now = yield* clock.now;
        yield* storage.updateLostAt(() => Option.some(now + 1_000 * HOUR));
        yield* LocalEngineTesting.tick(tab.engine);
        return { lostAt: (yield* database(origin))?.lostAt, now };
      }),
    );
    expect(result.lostAt).toEqual(Option.some(result.now));
  });

  test("a cache wipe keeps the stamp", async () => {
    const result = await run(
      Effect.gen(function* () {
        const { tab, origin } = yield* lostWithQueued;
        const before = (yield* database(origin))?.lostAt;
        const storage = yield* tab.engine.persistence.open(scope);
        yield* storage.wipeCache;
        return { before, after: (yield* database(origin))?.lostAt };
      }),
    );
    expect(result.before?.pipe(Option.isSome)).toBe(true);
    expect(result.after).toEqual(result.before);
  });

  test("the device warning is false with no outbox and true for another user's queued work", async () => {
    const result = await run(
      Effect.gen(function* () {
        const { tab, origin, server, clock } = yield* setup();
        const empty = yield* tab.store.deviceUnsynced;
        yield* goOffline(origin, server);
        yield* tab.store.write("contacts.create", create("Queued"));
        const anonymous = yield* Fake.openTab(origin, server, clock);
        return { empty, queued: yield* anonymous.store.deviceUnsynced };
      }),
    );
    expect(result).toEqual({ empty: false, queued: true });
  });
});

describe("shared-device session", () => {
  test("an ephemeral session writes nothing to IndexedDB and sends writes directly", async () => {
    const result = await run(
      Effect.gen(function* () {
        const { origin, server, clock } = yield* setup();
        const tab = yield* Fake.openTab(origin, server, clock);
        yield* tab.session.activate(USER, { ephemeral: true });
        Fake.serverPut(server, "01932f5e-7b6a-7c3d-8e9f-000000000001", "Acme");
        const read = yield* tab.store.get({
          collection: "contacts",
          workspaceId: WS,
          id: "01932f5e-7b6a-7c3d-8e9f-000000000001",
        });
        const written = yield* tab.store.write("contacts.create", create("Beta"));
        const outbox = yield* tab.store.outbox(workspace);
        yield* LocalEngineTesting.tick(tab.engine);
        const databases = yield* Ref.get(origin.databases);
        return { source: read.source, written: written._tag, outbox, databases: databases.size };
      }),
    );
    expect(result).toEqual({ source: "server", written: "Confirmed", outbox: [], databases: 0 });
  });

  test("an ephemeral sign-in wipes the user's cache and leaves the earlier outbox alone", async () => {
    const result = await run(
      Effect.gen(function* () {
        const { tab, origin, server } = yield* setup();
        Fake.serverPut(server, "01932f5e-7b6a-7c3d-8e9f-000000000001", "Acme");
        yield* tab.store.get({
          collection: "contacts",
          workspaceId: WS,
          id: "01932f5e-7b6a-7c3d-8e9f-000000000001",
        });
        yield* goOffline(origin, server);
        yield* tab.store.write("contacts.create", create("Queued"));
        yield* goOnline(origin, server);
        server.sent.length = 0;
        yield* tab.session.activate(USER, { ephemeral: true });
        yield* LocalEngineTesting.tick(tab.engine);
        const db = yield* database(origin);
        return {
          records: db?.cache.records.size,
          outbox: db?.outbox.length,
          sent: server.sent.length,
        };
      }),
    );
    expect(result).toEqual({ records: 0, outbox: 1, sent: 0 });
  });
});

describe("session boundary", () => {
  test("a signed-out tab refuses writes and online writes with Unauthorized, reads still go", async () => {
    const result = await run(
      Effect.gen(function* () {
        const { tab, server } = yield* setup();
        yield* tab.session.signOut("discardUnsynced");
        server.sent.length = 0;
        const written = yield* Effect.exit(tab.store.write("contacts.create", create("Late")));
        const guardWrite = yield* Effect.exit(
          LocalEngineTesting.guard(tab.engine, {
            group: "contacts",
            endpoint: "create",
            method: "POST",
            request: { payload: { workspaceId: WS } },
          }),
        );
        const guardRead = yield* Effect.exit(
          LocalEngineTesting.guard(tab.engine, {
            group: "contacts",
            endpoint: "list",
            method: "GET",
            request: {},
          }),
        );
        return { written, guardWrite, guardRead, sent: server.sent.length };
      }),
    );
    const failure = Fn.flow(Exit.findErrorOption, Option.getOrNull);
    const written = failure(result.written);
    const guardWrite = failure(result.guardWrite);
    expect(written).toMatchObject({ _tag: "Unauthorized", reason: "missing" });
    expect(guardWrite).toMatchObject({ _tag: "Unauthorized" });
    expect(Exit.isSuccess(result.guardRead)).toBe(true);
    expect(result.sent).toBe(0);
  });

  test("another tab's sign-out pauses this tab, forgets its user and wipes its cache", async () => {
    const result = await run(
      Effect.gen(function* () {
        const { tab, origin, server, clock } = yield* setup();
        Fake.serverPut(server, "01932f5e-7b6a-7c3d-8e9f-000000000001", "Acme");
        yield* tab.store.get({
          collection: "contacts",
          workspaceId: WS,
          id: "01932f5e-7b6a-7c3d-8e9f-000000000001",
        });
        const other = yield* Fake.openTab(origin, server, clock);
        yield* other.session.activate(USER);
        yield* tab.engine.coordination.notices.pipe(
          Stream.runForEach((notice) => LocalEngineTesting.onNotice(tab.engine, notice)),
          Effect.forkChild,
        );
        yield* Effect.yieldNow;
        yield* other.session.signOut("discardUnsynced");
        yield* Effect.yieldNow;
        yield* LocalEngineTesting.drainAll(tab.engine);
        const databases = yield* Ref.get(origin.databases);
        const state = yield* Ref.get(tab.engine.session);
        return {
          paused: state.paused,
          user: state._tag === "SignedOut",
          databases: databases.size,
        };
      }),
    );
    expect(result).toEqual({ paused: true, user: true, databases: 0 });
  });
});

const listen = (tab: { readonly engine: Parameters<typeof LocalEngineTesting.onNotice>[0] }) =>
  tab.engine.coordination.notices.pipe(
    Stream.runForEach((notice) => LocalEngineTesting.onNotice(tab.engine, notice)),
    Effect.forkChild,
    Effect.andThen(Effect.yieldNow),
  );

describe("council fixes", () => {
  test("a same-user tab hearing a shared-device sign-in stops caching and draining", async () => {
    const result = await run(
      Effect.gen(function* () {
        const { tab, origin, server, clock } = yield* setup();
        yield* listen(tab);
        const other = yield* Fake.openTab(origin, server, clock);
        yield* other.session.activate(USER, { ephemeral: true });
        yield* Effect.yieldNow;
        Fake.serverPut(server, "01932f5e-7b6a-7c3d-8e9f-000000000001", "Acme");
        yield* tab.store.get({
          collection: "contacts",
          workspaceId: WS,
          id: "01932f5e-7b6a-7c3d-8e9f-000000000001",
        });
        const written = yield* tab.store.write("contacts.create", create("Beta"));
        const db = yield* database(origin);
        const state = yield* Ref.get(tab.engine.session);
        return {
          ephemeral: state._tag === "Active" && state.mode === "ephemeral",
          paused: state.paused,
          written: written._tag,
          records: db?.cache.records.size ?? 0,
          outbox: db?.outbox.length ?? 0,
        };
      }),
    );
    expect(result).toEqual({
      ephemeral: true,
      paused: false,
      written: "Confirmed",
      records: 0,
      outbox: 0,
    });
  });

  test("a tab that forgets its user on another user's sign-in stamps that user's databases", async () => {
    const result = await run(
      Effect.gen(function* () {
        const { tab, origin, server } = yield* setup();
        yield* goOffline(origin, server);
        yield* tab.store.write("contacts.create", create("Queued"));
        yield* goOnline(origin, server);
        const before = (yield* Ref.get(origin.databases)).size;
        yield* LocalEngineTesting.onNotice(tab.engine, {
          database: "kvitbit-web:user-2:account",
          store: "activated",
          generation: 1,
        });
        const db = yield* database(origin);
        return { before, stamped: db?.lostAt.pipe(Option.isSome), outbox: db?.outbox.length };
      }),
    );
    expect(result).toEqual({ before: 1, stamped: true, outbox: 1 });
  });

  test("an intent dated ahead of a clock set back is re-dated, so its week counts from now", async () => {
    const result = await run(
      Effect.gen(function* () {
        const { tab, origin, server, clock } = yield* setup();
        yield* goOffline(origin, server);
        yield* tab.store.write("contacts.create", create("Queued"));
        yield* goOnline(origin, server);
        yield* clock.advance(-500 * HOUR);
        yield* tab.session.onSessionLost;
        const now = yield* clock.now;
        const redated = (yield* database(origin))?.outbox[0]?.createdAt;
        yield* clock.advance(RETAIN_AFTER_NEWEST_MS);
        yield* LocalEngineTesting.tick(tab.engine);
        return { redated, now, after: yield* database(origin) };
      }),
    );
    expect(result.redated).toBe(result.now);
    expect(result.after).toBeUndefined();
  });

  test("a paused tab refuses direct and online writes; a direct 401 pauses like a lost session", async () => {
    const result = await run(
      Effect.gen(function* () {
        const { origin, server, clock } = yield* setup({ locksAvailable: false });
        const tab = yield* Fake.openTab(origin, server, clock, { locksAvailable: false });
        yield* tab.session.activate(USER);
        server.next.push({ _tag: "Http", status: 401, code: null, lostWorkspace: false });
        const first = yield* tab.store.write("contacts.create", create("A"));
        const paused = (yield* Ref.get(tab.engine.session)).paused;
        server.sent.length = 0;
        const second = yield* Effect.exit(tab.store.write("contacts.create", create("B")));
        const online = yield* Effect.exit(
          LocalEngineTesting.guard(tab.engine, {
            group: "contacts",
            endpoint: "create",
            method: "POST",
            request: { payload: { workspaceId: WS } },
          }),
        );
        return {
          first: first._tag,
          paused,
          second: Exit.isFailure(second),
          online: Exit.isFailure(online),
          sent: server.sent.length,
        };
      }),
    );
    expect(result).toEqual({
      first: "Rejected",
      paused: true,
      second: true,
      online: true,
      sent: 0,
    });
  });

  test("signing a shared-device session out starts the retention clock of the earlier outbox", async () => {
    const result = await run(
      Effect.gen(function* () {
        const { tab, origin, server } = yield* setup();
        yield* goOffline(origin, server);
        yield* tab.store.write("contacts.create", create("Queued"));
        yield* goOnline(origin, server);
        yield* tab.session.activate(USER, { ephemeral: true });
        const during = (yield* database(origin))?.lostAt;
        yield* tab.session.signOut("keepUnsynced");
        const db = yield* database(origin);
        return { during, after: db?.lostAt.pipe(Option.isSome), outbox: db?.outbox.length };
      }),
    );
    expect(result).toEqual({ during: Option.none(), after: true, outbox: 1 });
  });

  test("a signed-out tab's tick sweeps; opening an unlisted scope recreates nothing", async () => {
    const result = await run(
      Effect.gen(function* () {
        const { origin, server, clock } = yield* lostWithQueued;
        const fresh = yield* Fake.openTab(origin, server, clock);
        yield* clock.advance(RETAIN_AFTER_NEWEST_MS);
        yield* LocalEngineTesting.tick(fresh.engine);
        const swept = yield* database(origin);
        const opened = yield* EngineContext.openListed(fresh.engine, scope);
        return {
          swept,
          opened: Option.isNone(opened),
          size: (yield* Ref.get(origin.databases)).size,
        };
      }),
    );
    expect(result).toEqual({ swept: undefined, opened: true, size: 0 });
  });

  test("an intent a stale tab queued after another tab's sign-out is stamped when it hears it", async () => {
    const result = await run(
      Effect.gen(function* () {
        const { tab, origin, server, clock } = yield* setup();
        const other = yield* Fake.openTab(origin, server, clock);
        yield* other.session.activate(USER);
        yield* other.session.signOut("discardUnsynced");
        yield* goOffline(origin, server);
        yield* tab.store.write("contacts.create", create("Late"));
        yield* LocalEngineTesting.onNotice(tab.engine, {
          database: `kvitbit-web:${USER}:account`,
          store: "signedOut",
          generation: 1,
        });
        const db = yield* database(origin);
        return { stamped: db?.lostAt.pipe(Option.isSome), outbox: db?.outbox.length };
      }),
    );
    expect(result).toEqual({ stamped: true, outbox: 1 });
  });

  test("an online write racing this tab's own activation waits for it instead of failing", async () => {
    const result = await run(
      Effect.gen(function* () {
        const { tab } = yield* setup();
        const call = {
          group: "contacts",
          endpoint: "create",
          method: "POST",
          request: { payload: { workspaceId: WS } },
        };
        const waited = yield* tab.engine.activation.withPermits(1)(
          Effect.gen(function* () {
            yield* Ref.update(tab.engine.session, (state) => ({ ...state, paused: true }));
            const fiber = yield* LocalEngineTesting.guard(tab.engine, call).pipe(
              Effect.exit,
              Effect.forkChild,
            );
            yield* Effect.yieldNow;
            yield* Ref.update(tab.engine.session, (state) => ({ ...state, paused: false }));
            return fiber;
          }),
        );
        const exit = yield* Fiber.join(waited);
        yield* Ref.update(tab.engine.session, (state) => ({ ...state, paused: true }));
        const refused = yield* Effect.exit(LocalEngineTesting.guard(tab.engine, call));
        return { waited: Exit.isSuccess(exit), refused: Exit.isFailure(refused) };
      }),
    );
    expect(result).toEqual({ waited: true, refused: true });
  });

  test("a session notice posted before this tab's own sign-in is ignored", async () => {
    const result = await run(
      Effect.gen(function* () {
        const { tab } = yield* setup();
        const since = (yield* Ref.get(tab.engine.session)).sessionAt;
        yield* LocalEngineTesting.onNotice(tab.engine, {
          database: `kvitbit-web:${USER}:account`,
          store: "signedOut",
          generation: 1,
          epoch: since - 1,
        });
        const kept = (yield* Ref.get(tab.engine.session))._tag === "Active";
        yield* LocalEngineTesting.onNotice(tab.engine, {
          database: `kvitbit-web:${USER}:account`,
          store: "signedOut",
          generation: 2,
          epoch: since + 1,
        });
        const forgotten = (yield* Ref.get(tab.engine.session))._tag === "SignedOut";
        return { since: since > 0, kept, forgotten };
      }),
    );
    expect(result).toEqual({ since: true, kept: true, forgotten: true });
  });

  test("a sign-out posted before this tab's later lost session still makes it forget the user", async () => {
    const result = await run(
      Effect.gen(function* () {
        const { tab, origin, server, clock } = yield* setup();
        const other = yield* Fake.openTab(origin, server, clock);
        yield* other.session.activate(USER);
        const notices = yield* tab.engine.coordination.notices.pipe(
          Stream.take(1),
          Stream.runCollect,
          Effect.forkChild,
        );
        yield* Effect.yieldNow;
        yield* other.session.signOut("discardUnsynced");
        const [signedOut] = yield* Fiber.join(notices);
        yield* tab.session.onSessionLost;
        if (signedOut !== undefined) yield* LocalEngineTesting.onNotice(tab.engine, signedOut);
        return {
          store: signedOut?.store,
          forgotten: (yield* Ref.get(tab.engine.session))._tag === "SignedOut",
        };
      }),
    );
    expect(result).toEqual({ store: "signedOut", forgotten: true });
  });

  test("session epochs are shared by the origin's tabs and only move forward", async () => {
    const result = await run(
      Effect.gen(function* () {
        const { tab, origin, server, clock } = yield* setup();
        const first = (yield* Ref.get(tab.engine.session)).sessionAt;
        const other = yield* Fake.openTab(origin, server, clock);
        yield* clock.advance(-1_000 * HOUR);
        yield* other.session.activate(USER);
        return { first, second: (yield* Ref.get(other.engine.session)).sessionAt };
      }),
    );
    expect(result.second).toBeGreaterThan(result.first);
  });

  test("hearing its own user's sign-in clears a stamp a paused tab set", async () => {
    const result = await run(
      Effect.gen(function* () {
        const { tab, origin, server, clock } = yield* setup();
        yield* tab.session.onSessionLost;
        yield* goOffline(origin, server);
        yield* tab.store.write("contacts.create", create("Queued"));
        const stamped = (yield* database(origin))?.lostAt.pipe(Option.isSome);
        const other = yield* Fake.openTab(origin, server, clock);
        yield* other.session.activate(USER);
        yield* LocalEngineTesting.onNotice(tab.engine, {
          database: `kvitbit-web:${USER}:account`,
          store: "activated",
          generation: 1,
          epoch: (yield* Ref.get(other.engine.session)).sessionAt,
        });
        return { stamped, after: (yield* database(origin))?.lostAt };
      }),
    );
    expect(result).toEqual({ stamped: true, after: Option.none() });
  });

  test("hearing a lost session stamps what this tab queued before it heard", async () => {
    const result = await run(
      Effect.gen(function* () {
        const { tab, origin, server } = yield* setup();
        yield* goOffline(origin, server);
        yield* tab.store.write("contacts.create", create("Queued"));
        const before = (yield* database(origin))?.lostAt;
        yield* LocalEngineTesting.onNotice(tab.engine, {
          database: `kvitbit-web:${USER}:account`,
          store: "session",
          generation: 1,
        });
        const db = yield* database(origin);
        return {
          before,
          after: db?.lostAt.pipe(Option.isSome),
          paused: (yield* Ref.get(tab.engine.session)).paused,
        };
      }),
    );
    expect(result).toEqual({ before: Option.none(), after: true, paused: true });
  });

  test("a write a paused tab queues stamps the database it lands in", async () => {
    const result = await run(
      Effect.gen(function* () {
        const { tab, origin, server } = yield* setup();
        yield* tab.session.onSessionLost;
        const before = yield* database(origin);
        yield* goOffline(origin, server);
        const written = yield* tab.store.write("contacts.create", create("Queued"));
        const db = yield* database(origin);
        return {
          before,
          written: written._tag,
          stamped: db?.lostAt.pipe(Option.isSome),
          outbox: db?.outbox.length,
        };
      }),
    );
    expect(result).toEqual({ before: undefined, written: "Queued", stamped: true, outbox: 1 });
  });

  test("a tab hearing a shared-device sign-in of its user wipes the cache it wrote", async () => {
    const result = await run(
      Effect.gen(function* () {
        const { tab, origin, server } = yield* setup();
        Fake.serverPut(server, "01932f5e-7b6a-7c3d-8e9f-000000000001", "Acme");
        const storage = yield* tab.engine.persistence.open(scope);
        yield* storage.commitCache(CachePlanner.planCheckpoint("1", null, 0));
        yield* tab.store.get({
          collection: "contacts",
          workspaceId: WS,
          id: "01932f5e-7b6a-7c3d-8e9f-000000000001",
        });
        const cached = (yield* database(origin))?.cache.records.size;
        yield* LocalEngineTesting.onNotice(tab.engine, {
          database: `kvitbit-web:${USER}:account`,
          store: "activatedEphemeral",
          generation: 1,
        });
        return { cached, after: (yield* database(origin))?.cache.records.size };
      }),
    );
    expect(result).toEqual({ cached: 1, after: 0 });
  });

  test("a session notice heard mid-activation applies only after the activation ends", async () => {
    const result = await run(
      Effect.gen(function* () {
        const { tab } = yield* setup();
        const fiber = yield* tab.engine.activation.withPermits(1)(
          Effect.gen(function* () {
            const heard = yield* LocalEngineTesting.onNotice(tab.engine, {
              database: "kvitbit-web:user-2:account",
              store: "activated",
              generation: 1,
            }).pipe(Effect.forkChild);
            yield* Effect.yieldNow;
            const during = (yield* Ref.get(tab.engine.session))._tag === "Active";
            return { heard, during };
          }),
        );
        yield* Fiber.join(fiber.heard);
        const after = (yield* Ref.get(tab.engine.session))._tag === "SignedOut";
        return { during: fiber.during, after };
      }),
    );
    expect(result).toEqual({ during: true, after: true });
  });

  test("a paused stored tab refuses writes when storage fails to open", async () => {
    const result = await run(
      Effect.gen(function* () {
        const { tab, origin, server } = yield* setup();
        yield* tab.session.onSessionLost;
        yield* Ref.set(origin.available, false);
        const error = yield* tab.store
          .write("contacts.create", create("Blocked"))
          .pipe(Effect.flip);
        return { error, sent: server.sent.length };
      }),
    );
    expect(result.sent).toBe(0);
    expect(result.error).toMatchObject({ _tag: "Unauthorized" });
  });

  test("a lagging tab hearing signedOut after re-activation does not stamp the live outbox", async () => {
    const result = await run(
      Effect.gen(function* () {
        const { tab: a, origin, server, clock } = yield* setup();
        yield* goOffline(origin, server);
        yield* a.store.write("contacts.create", create("Live"));
        const b = yield* Fake.openTab(origin, server, clock);
        yield* b.session.activate(USER, { ephemeral: true });
        yield* a.session.signOut("discardUnsynced").pipe(Effect.ignore);
        // Re-create the queued intent on a fresh stored sign-in of USER.
        yield* a.session.activate(USER);
        yield* a.store.write("contacts.create", create("LiveAgain"));
        // Tab b now hears the earlier signedOut notice (epoch older than a's latest activate).
        yield* LocalEngineTesting.onNotice(b.engine, {
          database: `kvitbit-web:${USER}:account`,
          store: "signedOut",
          generation: 1,
          epoch: (yield* Ref.get(a.engine.session)).sessionAt - 1,
        });
        yield* clock.advance(8 * 24 * HOUR);
        yield* LocalEngineTesting.tick(b.engine);
        const db = yield* database(origin);
        return { lostAt: db?.lostAt, outbox: db?.outbox.length };
      }),
    );
    expect(result).toEqual({ lostAt: Option.none(), outbox: 1 });
  });

  test("a lagging tab wiping cache on activatedEphemeral after forgetting its user leaves no cache", async () => {
    const result = await run(
      Effect.gen(function* () {
        const { tab: a, origin, server, clock } = yield* setup();
        Fake.serverPut(server, "01932f5e-7b6a-7c3d-8e9f-000000000001", "Acme");
        const b = yield* Fake.openTab(origin, server, clock);
        yield* b.session.activate("user-2");
        const c = yield* Fake.openTab(origin, server, clock);
        yield* c.session.activate(USER, { ephemeral: true });
        const storage = yield* a.engine.persistence.open(scope);
        yield* storage.commitCache(CachePlanner.planCheckpoint("1", null, 0));
        yield* a.store.get({
          collection: "contacts",
          workspaceId: WS,
          id: "01932f5e-7b6a-7c3d-8e9f-000000000001",
        });
        const epochC = (yield* Ref.get(c.engine.session)).sessionAt;
        yield* LocalEngineTesting.onNotice(a.engine, {
          database: "kvitbit-web:user-2:account",
          store: "activated",
          generation: 1,
          epoch: epochC - 1,
        });
        yield* LocalEngineTesting.onNotice(a.engine, {
          database: `kvitbit-web:${USER}:account`,
          store: "activatedEphemeral",
          generation: 2,
          epoch: epochC,
        });
        return (yield* database(origin))?.cache.records.size;
      }),
    );
    expect(result).toBe(0);
  });

  test("a pre-loss activated notice does not clear lostAt or extend retention after onSessionLost", async () => {
    const result = await run(
      Effect.gen(function* () {
        const { tab: b, origin, server, clock } = yield* setup();
        const a = yield* Fake.openTab(origin, server, clock);
        yield* a.session.activate(USER);
        const activatedEpoch = (yield* Ref.get(a.engine.session)).sessionAt;
        yield* goOffline(origin, server);
        yield* a.store.write("contacts.create", create("Queued"));
        yield* a.session.onSessionLost;
        const day0 = (yield* database(origin))?.lostAt;
        yield* clock.advance(48 * HOUR);
        yield* LocalEngineTesting.onNotice(b.engine, {
          database: `kvitbit-web:${USER}:account`,
          store: "activated",
          generation: 1,
          epoch: activatedEpoch,
        });
        yield* LocalEngineTesting.onNotice(b.engine, {
          database: `kvitbit-web:${USER}:account`,
          store: "session",
          generation: 2,
          epoch: activatedEpoch + 1,
        });
        return { day0, after: (yield* database(origin))?.lostAt };
      }),
    );
    expect(result.day0).toEqual(result.after);
    expect(result.day0 && Option.isSome(result.day0)).toBe(true);
  });
});
