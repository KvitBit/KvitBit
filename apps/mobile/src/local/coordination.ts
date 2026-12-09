/**
 * Native `LocalCoordination`: single-process mutex per database (`locksAvailable: true`) and an
 * in-process PubSub for post-commit notices.
 */

import {
  LocalCoordination,
  type LocalCoordinationShape,
  type LockOutcome,
  type StoreNotice,
} from "@kvitbit/ui-port/local";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

const make = Effect.fn("LocalCoordination.native")(function* () {
  const pubsub = yield* PubSub.unbounded<StoreNotice>();
  const locks = new Map<string, Semaphore.Semaphore>();
  const semaphoreFor = (database: string): Effect.Effect<Semaphore.Semaphore> =>
    Effect.suspend(() => {
      const existing = locks.get(database);
      if (existing !== undefined) return Effect.succeed(existing);
      return Semaphore.make(1).pipe(
        Effect.tap((sem) =>
          Effect.sync(() => {
            if (!locks.has(database)) locks.set(database, sem);
          }),
        ),
        Effect.map(() => locks.get(database) ?? Semaphore.makeUnsafe(1)),
      );
    });

  const withLock = <A, E, R>(
    database: string,
    options: { readonly wait: boolean },
    effect: Effect.Effect<A, E, R>,
  ): Effect.Effect<LockOutcome<A>, E, R> =>
    semaphoreFor(database).pipe(
      Effect.flatMap((sem) =>
        options.wait
          ? sem
              .withPermits(1)(effect)
              .pipe(Effect.map((value): LockOutcome<A> => ({ _tag: "Acquired", value })))
          : sem
              .withPermitsIfAvailable(1)(effect)
              .pipe(
                Effect.map(
                  (opt): LockOutcome<A> =>
                    opt._tag === "Some" ? { _tag: "Acquired", value: opt.value } : { _tag: "Busy" },
                ),
              ),
      ),
    );

  const coordination: LocalCoordinationShape = {
    locksAvailable: true,
    withLock,
    notify: (notice) => PubSub.publish(pubsub, notice).pipe(Effect.asVoid),
    notices: Stream.fromPubSub(pubsub),
    online: Effect.succeed(true),
    reconnects: Stream.empty,
  };
  return coordination;
});

export const defaultLayer: Layer.Layer<LocalCoordination> = Layer.effect(LocalCoordination)(make());
