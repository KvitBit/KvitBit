/**
 * Native coordination shares replay locks with SQLite on compatible Android builds.
 * Older binaries use a single-process mutex per database.
 * Single-process native has no sibling tabs, so `notify` is a no-op and `notices` is empty
 * (matching `BroadcastChannel`, which never echoes a tab's own notices back to itself).
 */

import {
  LocalCoordination,
  type LocalCoordinationService,
  type LockOutcome,
} from "@kvitbit/ui-port/local";
import type * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

import * as Network from "expo-network";
import { AppState } from "react-native";

import { sqliteLocks } from "../platform/sqlite-lock";

const foreground = Stream.callback<boolean>((queue) =>
  Effect.acquireRelease(
    Effect.sync(() => {
      const changed = (state: string | null | undefined) => {
        Queue.offerUnsafe(queue, state === "active");
      };
      const subscription = AppState.addEventListener("change", changed);
      changed(AppState.currentState);
      return subscription;
    }),
    (subscription) => Effect.sync(() => subscription.remove()),
  ),
).pipe(Stream.changes);

interface Connectivity {
  readonly getNetworkStateAsync: typeof Network.getNetworkStateAsync;
  readonly addNetworkStateListener: (listener: (state: Network.NetworkState) => void) => {
    readonly remove: () => void;
  };
}

const reachable = (state: Network.NetworkState) =>
  state.isConnected !== false && state.isInternetReachable !== false;

const current = (network: Connectivity) =>
  Effect.tryPromise({ try: () => network.getNetworkStateAsync(), catch: () => "unavailable" }).pipe(
    Effect.map(reachable),
    // A missing reachability probe must not disable periodic sync.
    Effect.orElseSucceed(() => true),
  );

const reconnects = (network: Connectivity) =>
  Stream.callback<void>(
    Effect.fn("LocalCoordination.listen")(function* (queue: Queue.Queue<void, Cause.Done>) {
      let previous: boolean | undefined;
      const changed = (state: Network.NetworkState) => {
        if (state.isConnected === undefined && state.isInternetReachable === undefined) return;
        const next = reachable(state);
        if (previous === false && next) Queue.offerUnsafe(queue, undefined);
        previous = next;
      };
      yield* Effect.acquireRelease(
        Effect.try({
          try: () => network.addNetworkStateListener(changed),
          catch: () => "unavailable",
        }),
        (listener) =>
          Effect.ignore(Effect.try({ try: () => listener.remove(), catch: () => "closed" })),
      ).pipe(Effect.ignore);
      // Listen first. A late initial probe cannot supersede a newer native event.
      const initial = yield* current(network);
      previous ??= initial;
    }),
  );

const make = Effect.fn("LocalCoordination.native")(function* (network: Connectivity) {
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

  const coordination: LocalCoordinationService = {
    locksAvailable: true,
    withLock: sqliteLocks.locksAvailable ? sqliteLocks.withLock : withLock,
    notify: () => Effect.void,
    notices: Stream.empty,
    online: current(network),
    foreground,
    reconnects: reconnects(network),
  };
  return coordination;
});

export const layer = (network: Connectivity): Layer.Layer<LocalCoordination> =>
  Layer.effect(LocalCoordination)(make(network));

export const defaultLayer = layer(Network);
