import { expect, test } from "bun:test";
import { NotFound } from "@kvitbit/domain/contract";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as TestClock from "effect/testing/TestClock";
import { UiError } from "../../src/api/errors";
import {
  databaseName,
  type RemotePushEvent,
  type ScopeStorage,
  type StorageScope,
  StorageUnavailable,
  type StoreNotice,
} from "../../src/local";
import { Push } from "../../src/local/engine/push";
import { LocalEngineTesting } from "../../src/testing";
import { Fake, run, setup, type Tab, USER, WS, WS2 } from "./support";

const scope = { _tag: "Workspace", workspaceId: WS, userId: USER } as const;

const wire = Effect.fn("test.push")(function* (tab: Tab) {
  const events = yield* Queue.unbounded<RemotePushEvent>();
  const opened = yield* Queue.unbounded<string | null>();
  const closed = yield* Queue.unbounded<void>();
  const pulls = yield* Ref.make(0);
  const engine = {
    ...tab.engine,
    remote: {
      ...tab.engine.remote,
      changes: (...args: Parameters<typeof tab.engine.remote.changes>) =>
        pulls.pipe(
          Ref.update((n) => n + 1),
          Effect.andThen(tab.engine.remote.changes(...args)),
        ),
      subscribeChanges: (_id: string, cursor: string | null) =>
        Stream.fromQueue(events).pipe(
          Stream.onStart(Queue.offer(opened, cursor)),
          Stream.ensuring(Queue.offer(closed, undefined)),
        ),
    },
  };
  return { engine, events, opened, closed, pulls };
});

test("a single leader catches up on takeover and followers poll only after health expires", () =>
  run(
    Effect.gen(function* () {
      const { tab, server, origin, clock } = yield* setup();
      const other = yield* Fake.openTab(origin, server, clock);
      const hearing = yield* Effect.forkChild(Stream.runHead(tab.engine.coordination.notices), {
        startImmediately: true,
      });
      yield* other.session.activate(USER);
      const activation = yield* Fiber.join(hearing);
      yield* LocalEngineTesting.onNotice(tab.engine, Option.getOrThrow(activation));
      yield* tab.session.sync(WS);
      yield* other.session.sync(WS);
      const a = yield* wire(tab);
      const b = yield* wire(other);
      const leader = yield* Effect.forkChild(Push.run(a.engine));
      const first = yield* Queue.take(a.opened);
      expect(first).toBe("0");
      yield* Effect.forkChild(Push.run(b.engine));
      const notice = yield* Effect.forkChild(Stream.runHead(b.engine.coordination.notices), {
        startImmediately: true,
      });
      yield* Queue.offer(a.events, { _tag: "Heartbeat" });
      const result = yield* Fiber.join(notice);
      const heartbeat = Option.getOrThrow(result);
      expect(heartbeat.store).toBe("sseHealth");
      yield* LocalEngineTesting.onNotice(b.engine, heartbeat);
      yield* LocalEngineTesting.tick(b.engine);
      const before = yield* Ref.get(b.pulls);
      expect(before).toBe(0);
      // Lose the nudge while the leader still holds the lock. The follower's periodic
      // pull must commit the missed row before any leadership change or reconnect.
      Fake.serverPut(server, "01932f5e-7b6a-7c3d-8e9f-000000000001", "Missed");
      yield* clock.advance(45_000);
      yield* LocalEngineTesting.tick(b.engine);
      const after = yield* Ref.get(b.pulls);
      expect(after).toBe(1);
      const storage = yield* a.engine.persistence.open(scope);
      const caughtUp = yield* storage.readRecord(
        "contacts",
        "01932f5e-7b6a-7c3d-8e9f-000000000001",
      );
      expect(Option.getOrThrow(caughtUp).body).toEqual(
        Fake.contactBody("01932f5e-7b6a-7c3d-8e9f-000000000001", 1, "Missed"),
      );
      Fake.serverPut(server, "01932f5e-7b6a-7c3d-8e9f-000000000002", "During takeover");
      yield* Fiber.interrupt(leader);
      const next = yield* Queue.take(b.opened);
      expect(next).toBe("2");
    }),
  ));

test("a burst while pulling schedules one more pull, including a compacted cursor", () =>
  run(
    Effect.gen(function* () {
      const { tab, server } = yield* setup();
      yield* tab.session.sync(WS);
      const { engine, opened, events, pulls } = yield* wire(tab);
      const waiting = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      const completed = yield* Deferred.make<void>();
      const changes = Effect.fn("test.pull")(function* (
        ...args: Parameters<typeof engine.remote.changes>
      ) {
        const reply = yield* engine.remote.changes(...args);
        const n = yield* Ref.get(pulls);
        if (n === 2) {
          yield* Deferred.succeed(waiting, undefined);
          yield* Deferred.await(release);
        }
        if (n === 4) yield* Deferred.succeed(completed, undefined);
        return reply;
      });
      yield* Effect.forkChild(Push.run({ ...engine, remote: { ...engine.remote, changes } }));
      yield* Queue.take(opened);
      yield* Queue.offer(events, { _tag: "Nudge" });
      yield* Deferred.await(waiting);
      Fake.serverPut(server, "01932f5e-7b6a-7c3d-8e9f-000000000001", "Changed");
      server.forgottenBefore = 1;
      for (let i = 0; i < 20; i++) yield* Queue.offer(events, { _tag: "Nudge" });
      yield* Effect.yieldNow;
      yield* Deferred.succeed(release, undefined);
      yield* Deferred.await(completed);
      yield* engine.syncGate.withPermits(1)(Effect.void);
      const storage = yield* engine.persistence.open(scope);
      const head = yield* storage.readCheckpoint;
      expect(Option.getOrThrow(head).cursor).toBe("1");
      const count = yield* Ref.get(pulls);
      expect(count).toBe(4);
    }),
  ));

test("AccessLost blocks workspace intents, stops reconnects and leaves the other workspace intact", () =>
  run(
    Effect.gen(function* () {
      const { tab, origin } = yield* setup();
      yield* Effect.yieldNow;
      yield* tab.session.sync(WS);
      yield* tab.session.sync(WS2);
      yield* Ref.set(origin.online, false);
      yield* tab.store.write("contacts.create", { workspaceId: WS, payload: { name: "Pending" } });
      yield* Ref.set(origin.online, true);
      const { engine, opened, events, closed } = yield* wire(tab);
      yield* Effect.forkChild(
        Push.run({
          ...engine,
          remote: {
            ...engine.remote,
            subscribeChanges: (id, cursor) =>
              id === WS ? engine.remote.subscribeChanges(id, cursor) : Stream.never,
          },
        }),
      );
      yield* Queue.take(opened);
      yield* Queue.offer(events, { _tag: "AccessLost" });
      yield* Queue.take(closed);
      yield* tab.session.sync(WS);
      const storage = yield* engine.persistence.open(scope);
      const other = yield* engine.persistence.open({ ...scope, workspaceId: WS2 });
      const rows = yield* storage.readOutbox;
      const head = yield* storage.readCheckpoint;
      const otherHead = yield* other.readCheckpoint;
      const active = yield* Ref.get(engine.active);
      const paused = (yield* Ref.get(engine.session)).paused;
      expect(rows[0]?.state).toMatchObject({ _tag: "Blocked", reason: "lostAccess" });
      expect(Option.isNone(head)).toBe(true);
      expect(Option.isSome(otherHead)).toBe(true);
      expect([...active]).toEqual([WS2]);
      expect(paused).toBe(false);
    }),
  ));

test("foreground and session boundaries release the lock and reconnect catches missed writes", () =>
  run(
    Effect.gen(function* () {
      const { tab, server } = yield* setup();
      yield* tab.session.sync(WS);
      const { engine, opened, closed, events } = yield* wire(tab);
      const foreground = yield* Queue.unbounded<boolean>();
      yield* Ref.set(engine.push.foreground, false);
      yield* Effect.forkChild(
        LocalEngineTesting.background({
          ...engine,
          coordination: { ...engine.coordination, foreground: Stream.fromQueue(foreground) },
        }),
      );
      yield* Queue.offer(foreground, true);
      yield* Queue.take(opened);
      yield* Queue.offer(foreground, false);
      yield* Queue.take(closed);
      Fake.serverPut(server, "01932f5e-7b6a-7c3d-8e9f-000000000001", "Hidden");
      yield* Queue.offer(foreground, true);
      const cursor = yield* Queue.take(opened);
      expect(cursor).toBe("1");
      yield* Queue.offer(events, { _tag: "Unauthorized" });
      yield* Queue.take(closed);
      const paused = (yield* Ref.get(engine.session)).paused;
      expect(paused).toBe(true);
      yield* tab.session.activate(USER);
      yield* Queue.take(opened);
      yield* tab.session.activate("other");
      yield* Queue.take(closed);
      const active = yield* Ref.get(engine.active);
      expect(active.size).toBe(0);
    }),
  ));

test("a heartbeat without a lock cannot suppress fallback and cache notices never extend health", () =>
  run(
    Effect.gen(function* () {
      const { tab, clock } = yield* setup();
      yield* tab.session.sync(WS);
      const { engine } = yield* wire(tab);
      const database = databaseName(scope);
      const generation = yield* clock.now;
      yield* LocalEngineTesting.onNotice(engine, { database, store: "sseHealth", generation });
      const live = yield* Push.live(engine, WS);
      expect(live).toBe(false);
      yield* clock.advance(45_000);
      yield* LocalEngineTesting.onNotice(engine, { database, store: "cache", generation: 1 });
      const health = yield* Ref.get(engine.push.health);
      expect(health.get(WS)).toBe(generation);
    }),
  ));

test("graceful reconnect and heartbeat timeout release the lock, then pull before resubscribing", () =>
  run(
    Effect.gen(function* () {
      const { tab, server } = yield* setup();
      yield* tab.session.sync(WS);
      const { engine, opened, closed, events } = yield* wire(tab);
      yield* Effect.forkChild(Push.run(engine));
      yield* Queue.take(opened);
      yield* Queue.offer(events, { _tag: "Reconnect" });
      yield* Queue.take(closed);
      Fake.serverPut(server, "01932f5e-7b6a-7c3d-8e9f-000000000001", "Between streams");
      yield* TestClock.adjust("2 seconds");
      const cursor = yield* Queue.take(opened);
      expect(cursor).toBe("1");
      Fake.serverDelete(server, "01932f5e-7b6a-7c3d-8e9f-000000000001");
      yield* TestClock.adjust("48 seconds");
      yield* Queue.take(closed);
      const recovered = yield* Queue.take(opened);
      expect(recovered).toBe("2");
    }).pipe(Effect.provide(TestClock.layer())),
  ));

test("without Web Locks the visible tick pulls and never subscribes", () =>
  run(
    Effect.gen(function* () {
      const { tab } = yield* setup({ locksAvailable: false });
      yield* tab.session.sync(WS);
      const { engine, opened, pulls } = yield* wire(tab);
      yield* Push.run(engine);
      yield* LocalEngineTesting.tick(engine);
      const count = yield* Ref.get(pulls);
      const connected = yield* Queue.size(opened);
      expect(count).toBe(1);
      expect(connected).toBe(0);
    }),
  ));

test("revocation wipes immediately and blocks a failed in-flight write after it settles", () =>
  run(
    Effect.gen(function* () {
      const { tab, server } = yield* setup();
      yield* Effect.yieldNow;
      yield* tab.session.sync(WS);
      const { engine, opened, closed, events } = yield* wire(tab);
      yield* Effect.forkChild(Push.run(engine));
      yield* Queue.take(opened);
      const sent = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      const store = LocalEngineTesting.makeStore({
        ...engine,
        remote: {
          ...engine.remote,
          send: (intent, id) =>
            Deferred.succeed(sent, undefined).pipe(
              Effect.andThen(Deferred.await(release)),
              Effect.andThen(engine.remote.send(intent, id)),
            ),
        },
      });
      const writing = yield* Effect.forkChild(
        store.write("contacts.create", {
          workspaceId: WS,
          payload: { name: "Pending" },
        }),
      );
      yield* Deferred.await(sent);
      yield* Queue.offer(events, { _tag: "AccessLost" });
      yield* Queue.take(closed);
      const storage = yield* engine.persistence.open(scope);
      const head = yield* storage.readCheckpoint;
      const pending = yield* storage.readOutbox;
      expect(Option.isNone(head)).toBe(true);
      expect(pending[0]?.state._tag).toBe("InFlight");
      server.up = false;
      yield* Deferred.succeed(release, undefined);
      yield* Fiber.join(writing);
      yield* engine.coordination.withLock(databaseName(scope), { wait: true }, Effect.void);
      const rows = yield* storage.readOutbox;
      expect(rows[0]?.state).toMatchObject({ _tag: "Blocked", reason: "lostAccess" });
      const rejected = yield* Effect.result(
        store.write("contacts.create", {
          workspaceId: WS,
          payload: { name: "New" },
        }),
      );
      expect(rejected).toMatchObject({
        _tag: "Failure",
        failure: { _tag: "NotFound", entity: "Workspace" },
      });
    }),
  ));

test("the newest tab leads and the older follower accepts only current health and denial", () =>
  run(
    Effect.gen(function* () {
      const { tab, origin, server, clock } = yield* setup();
      const other = yield* Fake.openTab(origin, server, clock);
      const follower = yield* wire(tab);
      const leader = yield* wire(other);
      const notices = yield* Queue.unbounded<StoreNotice>();
      yield* Effect.forkChild(
        Stream.runForEach(follower.engine.coordination.notices, (notice) =>
          Effect.andThen(
            LocalEngineTesting.onNotice(follower.engine, notice),
            Queue.offer(notices, notice),
          ),
        ),
        { startImmediately: true },
      );
      const observe = Effect.fn("test.observe")(function* (store: StoreNotice["store"]) {
        while (true) {
          const notice = yield* Queue.take(notices);
          if (notice.store === store) return notice;
        }
      });
      const stale = {
        database: databaseName(scope),
        generation: yield* clock.now,
        epoch: (yield* Ref.get(tab.engine.session)).sessionAt,
      };
      yield* other.session.activate(USER);
      yield* observe("activated");
      yield* tab.session.sync(WS);
      yield* other.session.sync(WS);
      yield* Effect.forkChild(Push.run(leader.engine));
      yield* Queue.take(leader.opened);
      yield* observe("sseHealth");
      yield* Effect.forkChild(Push.run(follower.engine));
      yield* LocalEngineTesting.onNotice(follower.engine, { ...stale, store: "sseHealth" });
      yield* LocalEngineTesting.onNotice(follower.engine, { ...stale, store: "accessLost" });
      const staleLive = yield* Push.live(follower.engine, WS);
      expect((yield* SubscriptionRef.get(follower.engine.status)).backfill).not.toBe("denied");
      expect(staleLive).toBe(false);
      yield* Queue.offer(leader.events, { _tag: "Heartbeat" });
      yield* observe("sseHealth");
      const live = yield* Push.live(follower.engine, WS);
      expect(live).toBe(true);
      yield* Ref.set(origin.online, false);
      yield* Queue.offer(leader.events, { _tag: "AccessLost" });
      yield* observe("accessLost");
      yield* LocalEngineTesting.tick(follower.engine);
      expect((yield* SubscriptionRef.get(follower.engine.status)).backfill).toBe("denied");
      const write = yield* Effect.result(
        tab.store.write("contacts.create", { workspaceId: WS, payload: { name: "Denied" } }),
      );
      expect(write).toMatchObject({
        _tag: "Failure",
        failure: { _tag: "NotFound", entity: "Workspace" },
      });
    }),
  ));

const withFailure = (tab: Tab, failure: "wipe" | "outbox"): Tab => {
  const unavailable = Effect.fail(StorageUnavailable.make({ reason: failure }));
  const persistence = tab.engine.persistence;
  const open = (target: StorageScope) =>
    Effect.map(
      persistence.open(target),
      (storage): ScopeStorage => ({
        ...storage,
        wipeCache: failure === "wipe" ? unavailable : storage.wipeCache,
        updateOutbox: failure === "outbox" ? () => unavailable : storage.updateOutbox,
        settle: failure === "outbox" ? () => unavailable : storage.settle,
      }),
    );
  const engine = { ...tab.engine, persistence: { ...persistence, open } };
  return {
    engine,
    store: LocalEngineTesting.makeStore(engine),
    session: LocalEngineTesting.makeSession(engine),
  };
};

for (const failure of ["wipe", "outbox"] as const) {
  test(`AccessLost survives a failed ${failure} across activation and a new tab until offline cleanup`, () =>
    run(
      Effect.gen(function* () {
        const { tab, origin, server, clock } = yield* setup();
        yield* Effect.yieldNow;
        Fake.serverPut(server, "01932f5e-7b6a-7c3d-8e9f-000000000001", "Confidential");
        yield* tab.session.sync(WS);
        yield* Ref.set(origin.online, false);
        const input = { workspaceId: WS, payload: { name: "Pending" } };
        yield* tab.store.write("contacts.create", input);
        yield* Ref.set(origin.online, true);
        const leader = yield* wire(withFailure(tab, failure));
        yield* Effect.forkChild(Push.run(leader.engine));
        yield* Queue.take(leader.opened);
        yield* Queue.offer(leader.events, { _tag: "AccessLost" });
        yield* Queue.take(leader.closed);
        server.up = false;
        const second = yield* Fake.openTab(origin, server, clock);
        const broken = withFailure(second, failure);
        yield* broken.session.activate(USER);
        yield* LocalEngineTesting.tick(broken.engine);
        const storage = yield* tab.engine.persistence.open(scope);
        const before = yield* storage.readCheckpoint;
        const pending = yield* storage.readOutbox;
        expect(Option.isSome(before)).toBe(failure === "wipe");
        expect(pending[0]?.state._tag).toBe("Queued");
        const read = yield* Effect.result(
          second.store.get({
            collection: "contacts",
            workspaceId: WS,
            id: "01932f5e-7b6a-7c3d-8e9f-000000000001",
          }),
        );
        expect(read).toMatchObject({ _tag: "Failure", failure: { _tag: "Offline" } });
        yield* Ref.set(origin.online, false);
        const denied = yield* Effect.result(second.store.write("contacts.create", input));
        expect(denied).toMatchObject({ _tag: "Failure", failure: { _tag: "NotFound" } });
        yield* LocalEngineTesting.tick(second.engine);
        const head = yield* storage.readCheckpoint;
        const rows = yield* storage.readOutbox;
        expect(Option.isNone(head)).toBe(true);
        expect(rows[0]?.state).toMatchObject({ _tag: "Blocked", reason: "lostAccess" });
        expect(server.sent).toHaveLength(0);
      }),
    ));
}

test("an unreadable AccessLost marker blocks cache and drain until another tab retries cleanup", () =>
  run(
    Effect.gen(function* () {
      const { tab, origin, server, clock } = yield* setup();
      yield* Effect.yieldNow;
      Fake.serverPut(server, "01932f5e-7b6a-7c3d-8e9f-000000000001", "Confidential");
      yield* tab.session.sync(WS);
      yield* Ref.set(origin.online, false);
      yield* tab.store.write("contacts.create", { workspaceId: WS, payload: { name: "Pending" } });
      yield* Ref.set(origin.online, true);
      const leader = yield* wire(tab);
      yield* Effect.forkChild(Push.run(leader.engine));
      yield* Queue.take(leader.opened);
      yield* Ref.set(origin.available, false);
      yield* Queue.offer(leader.events, { _tag: "AccessLost" });
      yield* Queue.take(leader.closed);
      yield* Ref.set(origin.available, true);
      const other = yield* Fake.openTab(origin, server, clock);
      const storage = yield* other.engine.persistence.open(scope);
      const unreadable = {
        ...other.engine,
        keyValue: { ...other.engine.keyValue, localPresence: () => Effect.succeedNone },
      };
      yield* Ref.set(origin.online, false);
      server.up = false;
      yield* LocalEngineTesting.makeSession(unreadable).activate(USER);
      const read = yield* Effect.result(
        LocalEngineTesting.makeStore(unreadable).get({
          collection: "contacts",
          workspaceId: WS,
          id: "01932f5e-7b6a-7c3d-8e9f-000000000001",
        }),
      );
      expect(read).toMatchObject({ _tag: "Failure", failure: { _tag: "Offline" } });
      server.up = true;
      yield* Ref.set(origin.online, true);
      yield* LocalEngineTesting.tick(unreadable);
      expect(server.sent).toHaveLength(0);
      const checkpoint = yield* storage.readCheckpoint;
      expect(Option.isSome(checkpoint)).toBe(true);
      yield* other.session.activate(USER);
      yield* LocalEngineTesting.tick(other.engine);
      const head = yield* storage.readCheckpoint;
      const rows = yield* storage.readOutbox;
      expect(Option.isNone(head)).toBe(true);
      expect(rows[0]?.state).toMatchObject({ _tag: "Blocked", reason: "lostAccess" });
      expect(server.sent).toHaveLength(0);
    }),
  ));

for (const available of [true, false]) {
  test(`a dropped cleanup marker still blocks intents ${available ? "immediately" : "after reactivation and storage recovery"}`, () =>
    run(
      Effect.gen(function* () {
        const { tab, origin, server } = yield* setup();
        yield* Effect.yieldNow;
        yield* tab.session.sync(WS);
        yield* Ref.set(origin.online, false);
        yield* tab.store.write("contacts.create", {
          workspaceId: WS,
          payload: { name: "Pending" },
        });
        yield* Ref.set(origin.online, true);
        const leader = yield* wire(tab);
        const engine = {
          ...leader.engine,
          keyValue: { ...leader.engine.keyValue, set: () => Effect.void },
        };
        yield* Effect.forkChild(Push.run(engine));
        yield* Queue.take(leader.opened);
        yield* Ref.set(origin.available, available);
        yield* Queue.offer(leader.events, { _tag: "AccessLost" });
        yield* Queue.take(leader.closed);
        if (!available) {
          yield* LocalEngineTesting.makeSession(engine).activate(USER);
          yield* Ref.set(origin.available, true);
          yield* LocalEngineTesting.tick(engine);
        }
        const storage = yield* engine.persistence.open(scope);
        const head = yield* storage.readCheckpoint;
        const rows = yield* storage.readOutbox;
        expect(Option.isNone(head)).toBe(true);
        expect(rows[0]?.state).toMatchObject({ _tag: "Blocked", reason: "lostAccess" });
        expect(server.sent).toHaveLength(0);
      }),
    ));
}

for (const method of ["get", "list"] as const) {
  test(`a network-only ${method} still invalidates the workspace when the marker probe fails`, () =>
    run(
      Effect.gen(function* () {
        const { tab, origin, server } = yield* setup();
        yield* Effect.yieldNow;
        Fake.serverPut(server, "01932f5e-7b6a-7c3d-8e9f-000000000001", "Confidential");
        yield* tab.session.sync(WS);
        yield* Ref.set(origin.online, false);
        yield* tab.store.write("contacts.create", {
          workspaceId: WS,
          payload: { name: "Pending" },
        });
        yield* Ref.set(origin.online, true);
        const deny = () => Effect.fail(NotFound.make({ entity: "Workspace", id: WS }));
        const engine = {
          ...tab.engine,
          keyValue: { ...tab.engine.keyValue, localPresence: () => Effect.succeedNone },
          remote: { ...tab.engine.remote, get: deny, list: deny },
        };
        const store = LocalEngineTesting.makeStore(engine);
        const result =
          method === "get"
            ? yield* Effect.result(
                store.get({
                  collection: "contacts",
                  workspaceId: WS,
                  id: "01932f5e-7b6a-7c3d-8e9f-000000000001",
                }),
              )
            : yield* Effect.result(
                store.list({ collection: "contacts", workspaceId: WS, query: {} }),
              );
        expect(result).toMatchObject({ _tag: "Failure", failure: { _tag: "NotFound" } });
        const storage = yield* tab.engine.persistence.open(scope);
        const checkpoint = yield* storage.readCheckpoint;
        expect(checkpoint).toEqual(Option.none());
        const rows = yield* storage.readOutbox;
        expect(rows[0]?.state).toMatchObject({ _tag: "Blocked", reason: "lostAccess" });
        yield* LocalEngineTesting.tick(tab.engine);
        expect(server.sent).toHaveLength(0);
      }),
    ));
}

test("an unreadable marker after a commit does not erase the checkpoint", () =>
  run(
    Effect.gen(function* () {
      const { tab, server } = yield* setup();
      yield* Effect.yieldNow;
      Fake.serverPut(server, "01932f5e-7b6a-7c3d-8e9f-000000000001", "Existing");
      yield* tab.session.sync(WS);
      const storage = yield* tab.engine.persistence.open(scope);
      const before = yield* storage.readCheckpoint;
      expect(Option.isSome(before)).toBe(true);
      const committed = yield* Ref.make(false);
      const engine = {
        ...tab.engine,
        keyValue: {
          ...tab.engine.keyValue,
          localPresence: (key: string) =>
            committed.pipe(
              Ref.get,
              Effect.flatMap((done) =>
                done ? Effect.succeedNone : tab.engine.keyValue.localPresence(key),
              ),
            ),
        },
        persistence: {
          ...tab.engine.persistence,
          open: () =>
            Effect.succeed<ScopeStorage>({
              ...storage,
              commitCache: (plan) =>
                storage.commitCache(plan).pipe(Effect.tap(() => Ref.set(committed, true))),
            }),
        },
      };
      yield* LocalEngineTesting.makeStore(engine).get({
        collection: "contacts",
        workspaceId: WS,
        id: "01932f5e-7b6a-7c3d-8e9f-000000000001",
        policy: "networkFirst",
      });
      const written = yield* Ref.get(committed);
      expect(written).toBe(true);
      const after = yield* storage.readCheckpoint;
      expect(after).toEqual(before);
    }),
  ));

for (const replacement of ["same user", "peer account"] as const) {
  for (const method of ["list", "get"] as const) {
    test(`late network-only ${method} denial cannot invalidate a replacement session (${replacement})`, () =>
      run(
        Effect.gen(function* () {
          const { tab, origin, server, clock } = yield* setup();
          const started = yield* Deferred.make<void>();
          const release = yield* Deferred.make<void>();
          const peer = replacement === "peer account";
          const fail = Effect.fn("test.lateDenial")(function* () {
            yield* Deferred.succeed(started, undefined);
            yield* Deferred.await(release);
            return yield* peer ? UiError.signedOut : NotFound.make({ entity: "Workspace", id: WS });
          });
          const store = LocalEngineTesting.makeStore({
            ...tab.engine,
            keyValue: { ...tab.engine.keyValue, localPresence: () => Effect.succeedNone },
            remote: { ...tab.engine.remote, get: fail, list: fail },
          });
          const request = { collection: "contacts", workspaceId: WS } as const;
          const pending = yield* Effect.forkChild(
            method === "list"
              ? store.list({ ...request, query: {} }).pipe(Effect.asVoid, Effect.exit)
              : store
                  .get({ ...request, id: "01932f5e-7b6a-7c3d-8e9f-000000000001" })
                  .pipe(Effect.asVoid, Effect.exit),
          );
          yield* Deferred.await(started);
          const current = peer ? yield* Fake.openTab(origin, server, clock) : tab;
          const userId = peer ? "user-2" : USER;
          if (peer) {
            const notice = yield* Effect.forkChild(
              Stream.runHead(tab.engine.coordination.notices),
              { startImmediately: true },
            );
            yield* current.session.activate(userId);
            const activation = yield* Fiber.join(notice);
            yield* LocalEngineTesting.onNotice(tab.engine, Option.getOrThrow(activation));
          } else {
            yield* tab.session.signOut("discardUnsynced");
            yield* tab.session.activate(USER);
          }
          Fake.serverPut(server, "01932f5e-7b6a-7c3d-8e9f-000000000002", "Replacement");
          yield* current.session.sync(WS);
          yield* Ref.set(origin.online, false);
          yield* current.store.write("contacts.create", {
            workspaceId: WS,
            payload: { name: "New edit" },
          });
          const storage = yield* current.engine.persistence.open({ ...scope, userId });
          const before = yield* storage.readCheckpoint;
          expect(Option.isSome(before)).toBe(true);
          yield* Deferred.succeed(release, undefined);
          const result = yield* Fiber.join(pending);
          expect(result._tag).toBe("Failure");
          const after = yield* storage.readCheckpoint;
          const stamp = yield* storage.readLostAt;
          const rows = yield* storage.readOutbox;
          expect(after).toEqual(before);
          expect(stamp).toEqual(Option.none());
          expect(rows[0]?.state._tag).toBe("Queued");
        }),
      ));
  }
}

for (const status of [401, 404]) {
  for (const deliver of [false, true]) {
    test(`current ${status} survives a ${deliver ? "delayed" : "missing"} peer activation notice`, () =>
      run(
        Effect.gen(function* () {
          const { tab, origin, server, clock } = yield* setup();
          const peer = yield* Fake.openTab(origin, server, clock);
          const hearing = yield* Effect.forkChild(Stream.runHead(tab.engine.coordination.notices), {
            startImmediately: true,
          });
          yield* peer.session.activate(USER);
          const notice = yield* Fiber.join(hearing);
          Fake.serverPut(server, "01932f5e-7b6a-7c3d-8e9f-000000000001", "Existing");
          yield* peer.session.sync(WS);
          const storage = yield* tab.engine.persistence.open(scope);
          const before = yield* storage.readCheckpoint;
          expect(Option.isSome(before)).toBe(true);
          const get = Effect.fn("test.currentDenial")(function* () {
            if (deliver) yield* LocalEngineTesting.onNotice(tab.engine, Option.getOrThrow(notice));
            return yield* status === 401
              ? UiError.signedOut
              : NotFound.make({ entity: "Workspace", id: WS });
          });
          const store = LocalEngineTesting.makeStore({
            ...tab.engine,
            remote: { ...tab.engine.remote, get },
          });
          const result = yield* Effect.result(
            store.get({
              collection: "contacts",
              workspaceId: WS,
              id: "01932f5e-7b6a-7c3d-8e9f-000000000001",
              policy: "networkFirst",
            }),
          );
          expect(result._tag).toBe("Failure");
          const after = yield* storage.readCheckpoint;
          expect(after).toEqual(Option.none());
        }),
      ));
  }
}

test("a peer activation posted before a denial cannot re-enable offline edits when delivered later", () =>
  run(
    Effect.gen(function* () {
      const { tab, origin, server, clock } = yield* setup();
      const get = () => Effect.fail(NotFound.make({ entity: "Workspace", id: WS }));
      const store = LocalEngineTesting.makeStore({
        ...tab.engine,
        remote: { ...tab.engine.remote, get },
      });
      const deny = Effect.result(
        store.get({
          collection: "contacts",
          workspaceId: WS,
          id: "01932f5e-7b6a-7c3d-8e9f-000000000001",
          policy: "networkFirst",
        }),
      );
      const earlier = yield* deny;
      expect(earlier._tag).toBe("Failure");
      const peer = yield* Fake.openTab(origin, server, clock);
      const hearing = yield* Effect.forkChild(Stream.runHead(tab.engine.coordination.notices), {
        startImmediately: true,
      });
      yield* peer.session.activate(USER);
      const notice = yield* Fiber.join(hearing);
      Fake.serverPut(server, "01932f5e-7b6a-7c3d-8e9f-000000000001", "Repopulated");
      yield* peer.session.sync(WS);
      const storage = yield* peer.engine.persistence.open(scope);
      const before = yield* storage.readCheckpoint;
      expect(Option.isSome(before)).toBe(true);
      const result = yield* deny;
      expect(result._tag).toBe("Failure");
      const after = yield* storage.readCheckpoint;
      expect(after).toEqual(Option.none());
      yield* LocalEngineTesting.onNotice(tab.engine, Option.getOrThrow(notice));
      expect((yield* SubscriptionRef.get(tab.engine.status)).backfill).toBe("denied");
      yield* LocalEngineTesting.tick(tab.engine);
      yield* tab.session.sync(WS);
      expect((yield* SubscriptionRef.get(tab.engine.status)).backfill).toBe("denied");
      yield* Ref.set(origin.online, false);
      const input = { workspaceId: WS, payload: { name: "Pending" } };
      const denied = yield* Effect.result(tab.store.write("contacts.create", input));
      expect(denied).toMatchObject({ _tag: "Failure", failure: { _tag: "NotFound" } });
      const later = yield* Effect.forkChild(Stream.runHead(tab.engine.coordination.notices), {
        startImmediately: true,
      });
      yield* peer.session.activate(USER);
      const next = yield* Fiber.join(later);
      yield* LocalEngineTesting.onNotice(tab.engine, Option.getOrThrow(next));
      expect((yield* SubscriptionRef.get(tab.engine.status)).backfill).not.toBe("denied");
      const edit = yield* tab.store.write("contacts.create", input);
      expect(edit._tag).toBe("Queued");
    }),
  ));

for (const mode of ["sync", "poll"] as const) {
  test(`late ${mode} denial leaves the peer's recovered checkpoint and queued edit intact`, () =>
    run(
      Effect.gen(function* () {
        const { tab, origin, server, clock } = yield* setup();
        yield* tab.session.sync(WS);
        const started = yield* Deferred.make<void>();
        const release = yield* Deferred.make<void>();
        const get = () => Effect.fail(NotFound.make({ entity: "Workspace", id: WS }));
        const changes = Effect.fn("test.lateFeed")(function* () {
          yield* Deferred.succeed(started, undefined);
          yield* Deferred.await(release);
          return yield* get();
        });
        const engine = { ...tab.engine, remote: { ...tab.engine.remote, get, changes } };
        const pull = yield* Effect.forkChild(
          mode === "sync"
            ? LocalEngineTesting.makeSession(engine).sync(WS)
            : LocalEngineTesting.tick(engine),
        );
        yield* Deferred.await(started);
        const first = yield* Effect.result(
          LocalEngineTesting.makeStore(engine).get({
            collection: "contacts",
            workspaceId: WS,
            policy: "networkFirst",
            id: "01932f5e-7b6a-7c3d-8e9f-000000000001",
          }),
        );
        expect(first).toMatchObject({ _tag: "Failure", failure: { _tag: "NotFound" } });
        const peer = yield* Fake.openTab(origin, server, clock);
        const notice = yield* Effect.forkChild(Stream.runHead(tab.engine.coordination.notices), {
          startImmediately: true,
        });
        yield* peer.session.activate(USER);
        const activation = yield* Fiber.join(notice);
        Fake.serverPut(server, "01932f5e-7b6a-7c3d-8e9f-000000000001", "Recovered");
        yield* peer.session.sync(WS);
        const storage = yield* peer.engine.persistence.open(scope);
        yield* Ref.set(origin.online, false);
        yield* peer.store.write("contacts.create", {
          workspaceId: WS,
          payload: { name: "Pending" },
        });
        const before = yield* storage.readCheckpoint;
        expect(Option.isSome(before)).toBe(true);
        yield* Deferred.succeed(release, undefined);
        yield* Fiber.join(pull);
        yield* LocalEngineTesting.onNotice(tab.engine, Option.getOrThrow(activation));
        const after = yield* storage.readCheckpoint;
        const rows = yield* storage.readOutbox;
        expect(rows[0]?.state._tag).toBe("Queued");
        expect(after).toEqual(before);
      }),
    ));
}

for (const status of [401, 404]) {
  for (const early of [true, false]) {
    test(`queued ${status} after peer sign-in preserves edits with ${early ? "early" : "late"} notice`, () =>
      run(
        Effect.gen(function* () {
          const { tab, origin, server, clock } = yield* setup();
          yield* tab.session.sync(WS);
          const started = yield* Deferred.make<void>();
          const release = yield* Deferred.make<void>();
          const send = Effect.fn("test.oldSend")(function* () {
            yield* Deferred.succeed(started, undefined);
            yield* Deferred.await(release);
            return {
              reply: { _tag: "Http", status, code: null, lostWorkspace: status === 404 },
              error:
                status === 404 ? NotFound.make({ entity: "Workspace", id: WS }) : UiError.signedOut,
            } as const;
          });
          const store = LocalEngineTesting.makeStore({
            ...tab.engine,
            remote: { ...tab.engine.remote, send },
          });
          const old = yield* Effect.forkChild(
            store.write("contacts.create", { workspaceId: WS, payload: { name: "Original" } }),
          );
          yield* Deferred.await(started);
          const peer = yield* Fake.openTab(origin, server, clock);
          const hearing = yield* Effect.forkChild(Stream.runHead(tab.engine.coordination.notices), {
            startImmediately: true,
          });
          yield* peer.session.activate(USER);
          const notice = yield* Fiber.join(hearing);
          const activation = Option.getOrThrow(notice);
          Fake.serverPut(server, "01932f5e-7b6a-7c3d-8e9f-000000000001", "Recovered");
          yield* peer.session.sync(WS);
          const storage = yield* peer.engine.persistence.open(scope);
          const before = yield* storage.readCheckpoint;
          expect(Option.isSome(before)).toBe(true);
          if (early) yield* LocalEngineTesting.onNotice(tab.engine, activation);
          yield* Ref.set(origin.online, false);
          yield* peer.store.write("contacts.create", { workspaceId: WS, payload: { name: "New" } });
          const queued = yield* storage.readOutbox;
          expect(queued[0]?.state._tag).toBe("InFlight");
          yield* Deferred.succeed(release, undefined);
          yield* Fiber.join(old);
          if (!early) yield* LocalEngineTesting.onNotice(tab.engine, activation);
          const after = yield* storage.readCheckpoint;
          const rows = yield* storage.readOutbox;
          expect(after).toEqual(before);
          expect(rows[1]?.state._tag).toBe("Queued");
          expect(rows[0]?.state._tag).toBe("Queued");
          yield* Ref.set(origin.online, true);
          yield* LocalEngineTesting.tick(peer.engine);
          const remaining = yield* storage.readOutbox;
          expect(remaining).toEqual([]);
          expect(server.sent[0]?.requestKey).toBe(queued[0]?.requestKey);
        }),
      ));
  }
}

for (const status of [401, 404]) {
  test(`current queued ${status} waits for a peer notice in progress`, () =>
    run(
      Effect.gen(function* () {
        const { tab, origin, server, clock } = yield* setup();
        const peer = yield* Fake.openTab(origin, server, clock);
        const hearing = yield* Effect.forkChild(Stream.runHead(tab.engine.coordination.notices), {
          startImmediately: true,
        });
        yield* peer.session.activate(USER);
        const activation = yield* Fiber.join(hearing);
        Fake.serverPut(server, "01932f5e-7b6a-7c3d-8e9f-000000000001", "Existing");
        yield* peer.session.sync(WS);
        const storage = yield* tab.engine.persistence.open(scope);
        const started = yield* Deferred.make<void>();
        const release = yield* Deferred.make<void>();
        server.next.push({ _tag: "Http", status, code: null, lostWorkspace: status === 404 });
        const send = Effect.fn("test.currentSend")(function* (
          ...args: Parameters<typeof tab.engine.remote.send>
        ) {
          yield* Deferred.succeed(started, undefined);
          yield* Deferred.await(release);
          return yield* tab.engine.remote.send(...args);
        });
        const engine = { ...tab.engine, remote: { ...tab.engine.remote, send } };
        const req = yield* Effect.forkChild(
          LocalEngineTesting.makeStore(engine).write("contacts.create", {
            workspaceId: WS,
            payload: { name: "Edit" },
          }),
        );
        yield* Deferred.await(started);
        const resume = yield* peer.engine.coordination.withLock(
          `${databaseName(scope)}:admit`,
          { wait: true },
          Effect.gen(function* () {
            const applying = yield* Effect.forkIn(
              LocalEngineTesting.onNotice(engine, Option.getOrThrow(activation)),
              engine.fibers,
              { startImmediately: true },
            );
            while (!(yield* Ref.get(engine.session)).paused) yield* Effect.yieldNow;
            yield* Deferred.succeed(release, undefined);
            while (server.sent.length === 0) yield* Effect.yieldNow;
            yield* Ref.set(origin.online, false);
            return applying;
          }),
        );
        if (resume._tag === "Acquired") yield* Fiber.join(resume.value);
        yield* Fiber.join(req);
        const after = yield* storage.readCheckpoint;
        const rows = yield* storage.readOutbox;
        expect(after).toEqual(Option.none());
        expect(rows[0]?.state._tag).toBe(status === 401 ? "NeedsSignIn" : "Blocked");
        expect(server.sent).toHaveLength(1);
      }),
    ));

  test(`queued ${status} holds admission across validation and outbox settlement`, () =>
    run(
      Effect.gen(function* () {
        const { tab, origin, server, clock } = yield* setup();
        yield* tab.session.sync(WS);
        const peer = yield* Fake.openTab(origin, server, clock);
        const storage = yield* tab.engine.persistence.open(scope);
        const started = yield* Deferred.make<void>();
        const release = yield* Deferred.make<void>();
        server.next.push({ _tag: "Http", status, code: null, lostWorkspace: status === 404 });
        const delayed: ScopeStorage = {
          ...storage,
          updateOutbox: (update) =>
            Effect.gen(function* () {
              if (server.sent.length === 1) {
                yield* Deferred.succeed(started, undefined);
                yield* Deferred.await(release);
              }
              return yield* storage.updateOutbox(update);
            }),
          settle: (update, cachePlan) =>
            Effect.gen(function* () {
              if (server.sent.length === 1) {
                yield* Deferred.succeed(started, undefined);
                yield* Deferred.await(release);
              }
              return yield* storage.settle(update, cachePlan);
            }),
        };
        const engine = {
          ...tab.engine,
          persistence: { ...tab.engine.persistence, open: () => Effect.succeed(delayed) },
        };
        const req = yield* Effect.forkChild(
          LocalEngineTesting.makeStore(engine).write("contacts.create", {
            workspaceId: WS,
            payload: { name: "Edit" },
          }),
        );
        yield* Deferred.await(started);
        const probe = yield* peer.engine.coordination.withLock(
          `${databaseName(scope)}:admit`,
          { wait: false },
          Effect.void,
        );
        yield* Ref.set(origin.online, false);
        yield* Deferred.succeed(release, undefined);
        yield* Fiber.join(req);
        expect(probe._tag).toBe("Busy");
        yield* peer.session.activate(USER);
        yield* peer.store.write("contacts.create", { workspaceId: WS, payload: { name: "New" } });
        const rows = yield* storage.readOutbox;
        expect(rows[1]?.state._tag).toBe("Queued");
        expect(rows[0]?.state._tag).toBe(status === 401 ? "Queued" : "Blocked");
      }),
    ));
}

for (const status of [401, 404]) {
  test(`current queued ${status} during checkpoint read applies after peer resume`, () =>
    run(
      Effect.gen(function* () {
        const { tab, origin, server, clock } = yield* setup();
        const peer = yield* Fake.openTab(origin, server, clock);
        const hearing = yield* Effect.forkChild(Stream.runHead(tab.engine.coordination.notices), {
          startImmediately: true,
        });
        yield* peer.session.activate(USER);
        const activation = yield* Fiber.join(hearing);
        Fake.serverPut(server, "01932f5e-7b6a-7c3d-8e9f-000000000001", "Existing");
        yield* peer.session.sync(WS);
        const storage = yield* tab.engine.persistence.open(scope);
        const started = yield* Deferred.make<void>();
        const release = yield* Deferred.make<void>();
        server.next.push({ _tag: "Http", status, code: null, lostWorkspace: status === 404 });
        const resuming = yield* Deferred.make<void>();
        const resumed = yield* Deferred.make<void>();
        const cursorRead = yield* Deferred.make<void>();
        const delayed: ScopeStorage = {
          ...storage,
          readCheckpoint: Effect.gen(function* () {
            yield* Deferred.succeed(started, undefined);
            yield* Deferred.await(release);
            const checkpoint = yield* storage.readCheckpoint;
            yield* Deferred.succeed(cursorRead, undefined);
            return checkpoint;
          }),
          updateLostAt: (update) =>
            Effect.gen(function* () {
              yield* Deferred.succeed(resuming, undefined);
              yield* Deferred.await(resumed);
              return yield* storage.updateLostAt(update);
            }),
        };
        const engine = {
          ...tab.engine,
          persistence: { ...tab.engine.persistence, open: () => Effect.succeed(delayed) },
        };
        const req = yield* Effect.forkChild(
          LocalEngineTesting.makeStore(engine).write("contacts.create", {
            workspaceId: WS,
            payload: { name: "Edit" },
          }),
        );
        yield* Deferred.await(started);
        const applying = yield* Effect.forkChild(
          LocalEngineTesting.onNotice(engine, Option.getOrThrow(activation)),
        );
        yield* Deferred.await(resuming);
        yield* Deferred.succeed(release, undefined);
        yield* Deferred.await(cursorRead);
        yield* Effect.yieldNow;
        yield* Deferred.succeed(resumed, undefined);
        yield* Fiber.join(applying);
        // Deliver the denial before disconnecting to inspect the invalidated cache.
        yield* Fiber.join(req);
        yield* Ref.set(origin.online, false);
        server.up = false;
        const answer = yield* Effect.result(
          tab.store.get({
            collection: "contacts",
            workspaceId: WS,
            id: "01932f5e-7b6a-7c3d-8e9f-000000000001",
          }),
        );
        expect(answer).toMatchObject({ _tag: "Failure", failure: { _tag: "Offline" } });
        const after = yield* storage.readCheckpoint;
        const rows = yield* storage.readOutbox;
        expect(after).toEqual(Option.none());
        expect(rows[0]?.state._tag).toBe(status === 401 ? "NeedsSignIn" : "Blocked");
        expect(server.sent).toHaveLength(1);
      }),
    ));
}

test("unsent create drains when the session resumes after 23h", () =>
  run(
    Effect.gen(function* () {
      const { tab, clock, server } = yield* setup();

      const storage = yield* tab.engine.persistence.open(scope);
      const started = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      const delayed = {
        ...storage,
        readCheckpoint: Effect.gen(function* () {
          yield* Deferred.succeed(started, undefined);
          yield* Deferred.await(release);
          return yield* storage.readCheckpoint;
        }),
      };
      const engine = {
        ...tab.engine,
        persistence: { ...tab.engine.persistence, open: () => Effect.succeed(delayed) },
      };
      const req = yield* Effect.forkChild(
        LocalEngineTesting.makeStore(engine).write("contacts.create", {
          workspaceId: WS,
          payload: { name: "Edit" },
        }),
      );
      yield* Deferred.await(started);
      yield* tab.session.onSessionLost;
      yield* Deferred.succeed(release, undefined);
      const answer = yield* Fiber.join(req);
      const before = yield* storage.readOutbox;
      expect(answer._tag).toBe("Queued");
      expect(server.sent).toHaveLength(0);
      expect(before[0]?.firstSentAt).toBeNull();
      expect(before[0]?.attempts).toBe(0);
      expect(before[0]?.state._tag).toBe("Queued");
      yield* clock.advance(23 * 60 * 60 * 1000);
      yield* tab.session.activate(USER);
      yield* LocalEngineTesting.drainAll(tab.engine);
      const after = yield* storage.readOutbox;
      expect(server.sent).toHaveLength(1);
      expect(server.sent[0]?.requestKey).toBe(before[0]?.requestKey);
      expect(after).toHaveLength(0);
    }),
  ));

test("a delayed feed page cannot replace a peer denial with incomplete coverage", () =>
  run(
    Effect.gen(function* () {
      const { tab, origin, server, clock } = yield* setup();
      const peer = yield* Fake.openTab(origin, server, clock);
      const denied = yield* Deferred.make<void>();
      yield* Effect.forkChild(
        Stream.runForEach(tab.engine.coordination.notices, (notice) =>
          LocalEngineTesting.onNotice(tab.engine, notice).pipe(
            Effect.andThen(
              notice.store === "accessLost" ? Deferred.succeed(denied, undefined) : Effect.void,
            ),
          ),
        ),
        { startImmediately: true },
      );
      yield* peer.session.activate(USER);
      yield* tab.session.sync(WS);
      const leader = LocalEngineTesting.makeSession({
        ...peer.engine,
        remote: {
          ...peer.engine.remote,
          changes: () => Effect.fail(NotFound.make({ entity: "Workspace", id: WS })),
        },
      });
      Fake.serverPut(server, "c", "Acme");
      const remote: typeof tab.engine.remote = {
        ...tab.engine.remote,
        changes: (...args) =>
          tab.engine.remote.changes(...args).pipe(
            Effect.tap(() => leader.sync(WS)),
            Effect.tap(() => Deferred.await(denied)),
          ),
      };
      yield* LocalEngineTesting.tick({ ...tab.engine, remote });
      expect((yield* SubscriptionRef.get(tab.engine.status)).backfill).toBe("denied");
      yield* LocalEngineTesting.tick(tab.engine);
      expect((yield* SubscriptionRef.get(tab.engine.status)).backfill).toBe("denied");
    }),
  ));
