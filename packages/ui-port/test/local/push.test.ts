import { expect, test } from "bun:test";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import { databaseName, LocalEngine, type RemotePushEvent } from "../../src/local";
import { Push } from "../../src/local/engine/push";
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
        Effect.andThen(
          Ref.update(pulls, (n) => n + 1),
          tab.engine.remote.changes(...args),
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
      yield* LocalEngine.onNotice(tab.engine, Option.getOrThrow(activation));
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
      yield* LocalEngine.onNotice(b.engine, heartbeat);
      yield* LocalEngine.tick(b.engine);
      const before = yield* Ref.get(b.pulls);
      expect(before).toBe(0);
      yield* clock.advance(45_000);
      yield* LocalEngine.tick(b.engine);
      const after = yield* Ref.get(b.pulls);
      expect(after).toBe(1);
      Fake.serverPut(server, "c-1", "Missed");
      yield* Fiber.interrupt(leader);
      const next = yield* Queue.take(b.opened);
      expect(next).toBe("1");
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
      Fake.serverPut(server, "c-1", "Changed");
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
      const paused = yield* Ref.get(engine.paused);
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
        LocalEngine.background({
          ...engine,
          coordination: { ...engine.coordination, foreground: Stream.fromQueue(foreground) },
        }),
      );
      yield* Queue.offer(foreground, true);
      yield* Queue.take(opened);
      yield* Queue.offer(foreground, false);
      yield* Queue.take(closed);
      Fake.serverPut(server, "c-1", "Hidden");
      yield* Queue.offer(foreground, true);
      const cursor = yield* Queue.take(opened);
      expect(cursor).toBe("1");
      yield* Queue.offer(events, { _tag: "Unauthorized" });
      yield* Queue.take(closed);
      const paused = yield* Ref.get(engine.paused);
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
      yield* LocalEngine.onNotice(engine, { database, store: "sseHealth", generation });
      const live = yield* Push.live(engine, WS);
      expect(live).toBe(false);
      yield* clock.advance(45_000);
      yield* LocalEngine.onNotice(engine, { database, store: "cache", generation: 1 });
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
      Fake.serverPut(server, "c-1", "Between streams");
      yield* TestClock.adjust("2 seconds");
      const cursor = yield* Queue.take(opened);
      expect(cursor).toBe("1");
      Fake.serverDelete(server, "c-1");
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
      yield* LocalEngine.tick(engine);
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
      const store = LocalEngine.makeStore({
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
