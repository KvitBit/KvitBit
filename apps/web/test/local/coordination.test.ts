import { describe, expect, test } from "bun:test";
import {
  type CoordinationEnvironment,
  coordinationLayer,
  type LockRequester,
  WEB_NAMESPACE,
} from "@kvitbit/local-adapters/browser";
import {
  LocalCoordination,
  type LocalCoordinationService,
  type StoreNotice,
} from "@kvitbit/ui-port/local";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as References from "effect/References";
import * as Stream from "effect/Stream";

const NOTICE_CHANNEL = WEB_NAMESPACE.noticeChannel;

import { FakeBrowser } from "./fixtures";

const environment = (
  overrides: Partial<CoordinationEnvironment> = {},
): CoordinationEnvironment => ({
  locks: undefined,
  channel: undefined,
  onLine: () => true,
  connectivity: undefined,
  ...overrides,
});

const run = <A, E>(
  env: CoordinationEnvironment,
  program: (coordination: LocalCoordinationService) => Effect.Effect<A, E>,
) =>
  Effect.runPromise(
    Effect.gen(function* () {
      const coordination = yield* LocalCoordination;
      return yield* program(coordination);
    }).pipe(Effect.provide(coordinationLayer({ namespace: WEB_NAMESPACE, environment: env }))),
  );

describe("browser coordination: Web Locks (ADR-0014 invariant 3)", () => {
  test("withLock runs the effect under an exclusive lock named after the database", async () => {
    const { locks, held, requests } = FakeBrowser.locks();
    const result = await run(environment({ locks }), (coordination) =>
      coordination.withLock(
        "kvitbit-web:u1:w1",
        { wait: true },
        Effect.sync(() => held.size),
      ),
    );
    expect(result).toEqual({ _tag: "Acquired", value: 1 });
    expect(held.size).toBe(0);
    expect(requests[0]).toEqual({
      name: "kvitbit-web:u1:w1",
      options: expect.objectContaining({ mode: "exclusive" }),
    });
  });

  test("wait:false while another tab holds the lock is Busy; wait:true queues", async () => {
    const { locks } = FakeBrowser.locks();
    const result = await run(environment({ locks }), (coordination) =>
      Effect.gen(function* () {
        const holder = yield* Effect.forkChild(
          coordination.withLock("db", { wait: true }, Effect.sleep("30 millis")),
          { startImmediately: true },
        );
        yield* Effect.sleep("5 millis");
        const busy = yield* coordination.withLock("db", { wait: false }, Effect.succeed("x"));
        const queued = yield* coordination.withLock("db", { wait: true }, Effect.succeed("y"));
        yield* Fiber.join(holder);
        return { busy, queued };
      }),
    );
    expect(result.busy).toEqual({ _tag: "Busy" });
    expect(result.queued).toEqual({ _tag: "Acquired", value: "y" });
  });

  test("the lock is released when the effect fails or is interrupted while waiting", async () => {
    const { locks, held } = FakeBrowser.locks();
    const result = await run(environment({ locks }), (coordination) =>
      Effect.gen(function* () {
        const failed = yield* Effect.exit(
          coordination.withLock("db", { wait: true }, Effect.fail("boom")),
        );
        const holder = yield* Effect.forkChild(
          coordination.withLock("db", { wait: true }, Effect.sleep("30 millis")),
          { startImmediately: true },
        );
        yield* Effect.sleep("5 millis");
        const waiter = yield* Effect.forkChild(
          coordination.withLock("db", { wait: true }, Effect.succeed("never")),
          { startImmediately: true },
        );
        yield* Effect.sleep("5 millis");
        yield* Fiber.interrupt(waiter);
        yield* Fiber.join(holder);
        // Web Locks releases once the held promise settles, a microtask after the effect ends.
        yield* Effect.sleep("5 millis");
        const after = yield* coordination.withLock("db", { wait: false }, Effect.succeed("free"));
        return { failed: failed._tag, after };
      }),
    );
    expect(result.failed).toBe("Failure");
    expect(result.after).toEqual({ _tag: "Acquired", value: "free" });
    expect(held.size).toBe(0);
  });

  test("an interruption right after the grant still releases the lock", async () => {
    const grants: Array<() => Promise<void>> = [];
    const counts = { granted: 0, released: 0 };
    const locks: LockRequester = {
      request: (name, _options, callback) =>
        // @effect-diagnostics-next-line newPromise:off -- the test decides when the browser grants.
        new Promise((settled) => {
          grants.push(() => {
            counts.granted += 1;
            return Promise.resolve(callback({ name, mode: "exclusive" })).finally(() => {
              counts.released += 1;
              settled(undefined);
            });
          });
        }),
    };
    await run(environment({ locks }), (coordination) =>
      Effect.gen(function* () {
        // The grant and the interrupt land in one slice of this fiber, before the holder resumes.
        const fiber = yield* Effect.forkChild(
          coordination
            .withLock("db", { wait: true }, Effect.never)
            .pipe(Effect.provideService(References.MaxOpsBeforeYield, 1)),
          { startImmediately: true },
        );
        yield* Effect.repeat(
          Effect.sync(() => grants.length),
          {
            until: (requested) => requested > 0,
          },
        );
        yield* Effect.sync(() => grants[0]?.());
        yield* Fiber.interrupt(fiber);
        // Web Locks releases a microtask after the held promise settles.
        yield* Effect.sleep("2 millis");
      }),
    );
    expect(counts).toEqual({ granted: 1, released: 1 });
  });

  test("without Web Locks the adapter fails closed", async () => {
    const result = await run(environment(), (coordination) =>
      Effect.map(coordination.withLock("db", { wait: true }, Effect.succeed("ran")), (outcome) => ({
        available: coordination.locksAvailable,
        outcome,
      })),
    );
    expect(result).toEqual({ available: false, outcome: { _tag: "Unsupported" } });
  });

  test("a rejected lock request (SecurityError) is Unsupported, never Acquired", async () => {
    const locks: LockRequester = {
      request: () => Promise.reject(new DOMException("denied", "SecurityError")),
    };
    const outcome = await run(environment({ locks }), (coordination) =>
      coordination.withLock("db", { wait: true }, Effect.succeed("ran")),
    );
    expect(outcome).toEqual({ _tag: "Unsupported" });
  });
});

describe("browser coordination: notices and connectivity", () => {
  test.each(["quota", "quarantine"] as const)(
    "%s notices reach other tabs only, and malformed messages are ignored",
    async (eviction) => {
      const notice: StoreNotice = {
        database: "kvitbit-web:u1:w1",
        store: "cache",
        generation: 3,
        eviction,
      };
      const received = await Effect.runPromise(
        Effect.gen(function* () {
          const other = yield* LocalCoordination;
          const seen = yield* Effect.forkChild(
            other.notices.pipe(Stream.take(1), Stream.runCollect),
            {
              startImmediately: true,
            },
          );
          yield* Effect.sleep("5 millis");
          const raw = new BroadcastChannel(NOTICE_CHANNEL);
          raw.postMessage({ database: 1 });
          raw.close();
          yield* Effect.provide(
            Effect.gen(function* () {
              const tab = yield* LocalCoordination;
              yield* tab.notify(notice);
            }),
            coordinationLayer({
              namespace: WEB_NAMESPACE,
              environment: environment({ channel: () => new BroadcastChannel(NOTICE_CHANNEL) }),
            }),
          );
          return yield* Fiber.join(seen);
        }).pipe(
          Effect.provide(
            coordinationLayer({
              namespace: WEB_NAMESPACE,
              environment: environment({ channel: () => new BroadcastChannel(NOTICE_CHANNEL) }),
            }),
          ),
          Effect.timeout("2 seconds"),
        ),
      );
      expect(received).toEqual([notice]);
    },
  );

  const STORES: ReadonlyArray<StoreNotice["store"]> = [
    "sseHealth",
    "accessLost",
    "cache",
    "outbox",
    "session",
    "signedOut",
    "activated",
    "activatedEphemeral",
  ];
  test.each(STORES)(
    "a %s notice decodes in the other tab, with its session epoch",
    async (store) => {
      const notice: StoreNotice = {
        database: "kvitbit-web:u1:account",
        store,
        generation: 1,
        epoch: 7,
      };
      const channel = () => new BroadcastChannel(NOTICE_CHANNEL);
      const received = await Effect.runPromise(
        Effect.gen(function* () {
          const other = yield* LocalCoordination;
          const seen = yield* Effect.forkChild(
            other.notices.pipe(Stream.take(1), Stream.runCollect),
            {
              startImmediately: true,
            },
          );
          yield* Effect.sleep("5 millis");
          yield* LocalCoordination.pipe(
            Effect.flatMap((tab) => tab.notify(notice)),
            Effect.provide(
              coordinationLayer({
                namespace: WEB_NAMESPACE,
                environment: environment({ channel }),
              }),
            ),
          );
          return yield* Fiber.join(seen);
        }).pipe(
          Effect.provide(
            coordinationLayer({ namespace: WEB_NAMESPACE, environment: environment({ channel }) }),
          ),
          Effect.timeout("2 seconds"),
        ),
      );
      expect(received).toEqual([notice]);
    },
  );

  test("online reads the platform flag and reconnects fires on the online event", async () => {
    const target = new EventTarget();
    let onLine = false;
    const result = await run(
      environment({ onLine: () => onLine, connectivity: target }),
      (coordination) =>
        Effect.gen(function* () {
          const before = yield* coordination.online;
          const fired = yield* Effect.forkChild(
            coordination.reconnects.pipe(Stream.take(1), Stream.runCollect),
            {
              startImmediately: true,
            },
          );
          yield* Effect.sleep("1 millis");
          onLine = true;
          target.dispatchEvent(new Event("online"));
          return { before, after: yield* coordination.online, fired: yield* Fiber.join(fired) };
        }),
    );
    expect(result).toEqual({ before: false, after: true, fired: [undefined] });
  });
});
