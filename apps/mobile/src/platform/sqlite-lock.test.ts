import { expect, test } from "bun:test";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as TestClock from "effect/testing/TestClock";
import { makeSqliteLocks } from "./sqlite-lock-factory";

const wait = { wait: true };
const probe = { wait: false };

test("missing and failing locks never run the protected work", async () => {
  const absent = makeSqliteLocks(null);
  expect(absent.locksAvailable).toBe(false);
  const broken = makeSqliteLocks({
    tryAcquire: () => Promise.reject(new Error("storage unavailable")),
    release: () => Promise.reject(new Error("never acquired")),
  });
  const work = Effect.die("unprotected");
  expect(await Effect.runPromise(absent.withLock("db", wait, work))).toEqual({
    _tag: "Unsupported",
  });
  expect(await Effect.runPromise(broken.withLock("db", wait, work))).toEqual({
    _tag: "Unsupported",
  });
});

test("runtimes exclude each other until interruption, then a waiter can acquire", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const held = new Set<string>();
      const blocked = Promise.withResolvers<void>();
      const native = {
        tryAcquire: (name: string) => {
          if (held.has(name)) {
            blocked.resolve();
            return Promise.resolve(false);
          }
          held.add(name);
          return Promise.resolve(true);
        },
        release: (name: string) => {
          held.delete(name);
          return Promise.resolve();
        },
      };
      const first = makeSqliteLocks(native);
      const second = makeSqliteLocks(native);
      expect(first.locksAvailable).toBe(true);
      const started = yield* Deferred.make<void>();
      const holder = yield* Effect.forkChild(
        first.withLock(
          "db",
          wait,
          Deferred.succeed(started, undefined).pipe(Effect.andThen(Effect.never)),
        ),
      );
      yield* Deferred.await(started);
      const waiter = yield* Effect.forkChild(second.withLock("db", wait, Effect.succeed(42)));
      yield* Effect.promise(() => blocked.promise);
      const busy = yield* second.withLock("db", probe, Effect.die("overlap"));
      expect(busy).toEqual({ _tag: "Busy" });
      const other = yield* second.withLock("other", probe, Effect.succeed(1));
      expect(other).toEqual({
        _tag: "Acquired",
        value: 1,
      });
      yield* Fiber.interrupt(holder);
      const acquired = yield* Fiber.join(waiter);
      expect(acquired).toEqual({ _tag: "Acquired", value: 42 });
      expect(held.size).toBe(0);
    }),
  ));

test("same-process waiters wake immediately on release with zero sleep", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const held = new Set<string>();
      const blocked = Promise.withResolvers<void>();
      const native = {
        tryAcquire: (name: string) => {
          if (held.has(name)) {
            blocked.resolve();
            return Promise.resolve(false);
          }
          held.add(name);
          return Promise.resolve(true);
        },
        release: (name: string) => {
          held.delete(name);
          return Promise.resolve();
        },
      };
      const locks = makeSqliteLocks(native);
      const entered = yield* Deferred.make<void>();
      const allowRelease = yield* Deferred.make<void>();
      const holder = yield* Effect.forkChild(
        locks.withLock(
          "db",
          wait,
          Deferred.succeed(entered, undefined).pipe(Effect.andThen(Deferred.await(allowRelease))),
        ),
      );
      yield* Deferred.await(entered);
      const waiter = yield* Effect.forkChild(locks.withLock("db", wait, Effect.succeed("handoff")));
      yield* Effect.promise(() => blocked.promise);
      // Release without ever advancing TestClock: if any sleep were scheduled, join would hang.
      yield* Deferred.succeed(allowRelease, undefined);
      yield* Fiber.join(holder);
      const outcome = yield* Fiber.join(waiter);
      expect(outcome).toEqual({ _tag: "Acquired", value: "handoff" });
      expect(held.size).toBe(0);
    }).pipe(Effect.provide(TestClock.layer())),
  ));

test("external OS lock falls back to bounded exponential backoff", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      let probes = 0;
      const locks = makeSqliteLocks({
        tryAcquire: () => {
          probes += 1;
          return Promise.resolve(probes >= 3);
        },
        release: () => Promise.resolve(),
      });
      const waiter = yield* Effect.forkChild(
        locks.withLock("external", wait, Effect.succeed("acquired")),
      );
      yield* TestClock.adjust("10 millis");
      yield* TestClock.adjust("20 millis");
      const outcome = yield* Fiber.join(waiter);
      expect(outcome).toEqual({ _tag: "Acquired", value: "acquired" });
      expect(probes).toBe(3);
    }).pipe(Effect.provide(TestClock.layer())),
  ));

test("failed work keeps its error and releases the lock", async () => {
  const released: string[] = [];
  const locks = makeSqliteLocks({
    tryAcquire: () => Promise.resolve(true),
    release: (name) => {
      released.push(name);
      return Promise.resolve();
    },
  });
  expect(
    await Effect.runPromise(locks.withLock("db", wait, Effect.fail("offline")).pipe(Effect.flip)),
  ).toBe("offline");
  expect(released).toEqual(["db"]);
});

test("cancellation during the native probe releases a late grant", async () => {
  const started = Promise.withResolvers<void>();
  const grant = Promise.withResolvers<boolean>();
  const released: string[] = [];
  const locks = makeSqliteLocks({
    tryAcquire: () => {
      started.resolve();
      return grant.promise;
    },
    release: (name) => {
      released.push(name);
      return Promise.resolve();
    },
  });
  const pending = Effect.runFork(locks.withLock("db", wait, Effect.never));
  await started.promise;
  const interrupted = pending.pipe(Fiber.interrupt, Effect.runPromise);
  grant.resolve(true);
  await interrupted;
  expect(released).toEqual(["db"]);
});
