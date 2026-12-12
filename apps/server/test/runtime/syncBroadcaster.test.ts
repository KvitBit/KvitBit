import { expect, test } from "bun:test";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as TestClock from "effect/testing/TestClock";
import { SyncBroadcaster, syncBroadcaster } from "../../src/runtime/syncBroadcaster";

test("the last subscriber releases LISTEN after the reconnect grace period", () => {
  let opened = 0;
  let closed = 0;
  const listen = Effect.acquireRelease(
    Effect.sync(() => {
      opened++;
      return { take: Effect.never };
    }),
    () =>
      Effect.sync(() => {
        closed++;
      }),
  );
  return Effect.runPromise(
    Effect.gen(function* () {
      const broadcaster = yield* SyncBroadcaster;
      expect(opened).toBe(0);
      yield* Effect.scoped(
        Effect.gen(function* () {
          yield* broadcaster.subscribe("first");
          yield* Effect.scoped(broadcaster.subscribe("second"));
          yield* TestClock.adjust("12 seconds");
          expect(opened).toBe(1);
          expect(closed).toBe(0);
        }),
      );
      yield* TestClock.adjust("9 seconds");
      yield* Effect.scoped(broadcaster.subscribe("first"));
      expect(opened).toBe(1);
      yield* TestClock.adjust("9 seconds");
      expect(closed).toBe(0);
      yield* TestClock.adjust("1 second");
      expect(closed).toBe(1);
    }).pipe(
      Effect.provide(syncBroadcaster<never>(listen).pipe(Layer.provideMerge(TestClock.layer()))),
    ),
  );
});
