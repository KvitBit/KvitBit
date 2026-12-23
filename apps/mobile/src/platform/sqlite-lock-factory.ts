import type { LocalCoordinationService, LockOutcome } from "@kvitbit/ui-port/local";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";

export interface ReplayLockModule {
  readonly tryAcquire: (name: string) => Promise<boolean>;
  readonly release: (name: string) => Promise<void>;
}

export type SqliteLocks = Pick<LocalCoordinationService, "withLock" | "locksAvailable">;

interface LockChannel {
  heldInProcess: boolean;
  generation: number;
  readonly waiters: Set<Deferred.Deferred<void>>;
}

const INITIAL_BACKOFF_MS = 10;
const MAX_BACKOFF_MS = 500;

const channelsByModule = new WeakMap<ReplayLockModule, Map<string, LockChannel>>();

const channelFor = (native: ReplayLockModule, name: string): LockChannel => {
  let map = channelsByModule.get(native);
  if (map === undefined) {
    map = new Map<string, LockChannel>();
    channelsByModule.set(native, map);
  }
  let channel = map.get(name);
  if (channel === undefined) {
    channel = { heldInProcess: false, generation: 0, waiters: new Set() };
    map.set(name, channel);
  }
  return channel;
};

const wakeWaiters = (channel: LockChannel): void => {
  channel.heldInProcess = false;
  channel.generation += 1;
  const pending = [...channel.waiters];
  channel.waiters.clear();
  for (const waiter of pending) Deferred.doneUnsafe(waiter, Effect.void);
};

const waitForRelease = Effect.fn("SQLite.waitForRelease")(function* (
  channel: LockChannel,
  observedGeneration: number,
  backoffMs: number,
) {
  if (channel.generation !== observedGeneration) return backoffMs;
  const waiter = yield* Deferred.make<void>();
  channel.waiters.add(waiter);
  const cleanup = Effect.sync(() => {
    channel.waiters.delete(waiter);
  });
  return yield* Effect.suspend(() => {
    if (channel.generation !== observedGeneration) return Effect.succeed(backoffMs);
    if (channel.heldInProcess) {
      return Deferred.await(waiter).pipe(Effect.as(INITIAL_BACKOFF_MS));
    }
    return Deferred.await(waiter).pipe(
      Effect.timeoutOption(`${backoffMs} millis`),
      Effect.as(Math.min(backoffMs * 2, MAX_BACKOFF_MS)),
    );
  }).pipe(Effect.ensuring(cleanup));
});

const tryAcquireLock = (native: ReplayLockModule, name: string, channel: LockChannel) =>
  Effect.tryPromise({
    try: () => native.tryAcquire(name),
    catch: () => "LockUnavailable" as const,
  }).pipe(
    Effect.tap((held) =>
      Effect.sync(() => {
        if (held) channel.heldInProcess = true;
      }),
    ),
    Effect.orElseSucceed(() => null),
  );

const releaseLock = (native: ReplayLockModule, name: string, channel: LockChannel) =>
  Effect.tryPromise({
    try: () => native.release(name),
    catch: (cause) => ({ _tag: "LockReleaseFailed" as const, cause }),
  }).pipe(Effect.ensuring(Effect.sync(() => wakeWaiters(channel))), Effect.orDie);

export const makeSqliteLocks = (native: ReplayLockModule | null): SqliteLocks => {
  if (native === null) {
    return { locksAvailable: false, withLock: () => Effect.succeed({ _tag: "Unsupported" }) };
  }

  const withLock = Effect.fn("SQLite.withLock")(function* <A, E, R>(
    name: string,
    options: { readonly wait: boolean },
    work: Effect.Effect<A, E, R>,
  ) {
    const channel = channelFor(native, name);
    // Mask cancellation through each native probe and release, never through the wait.
    const attempt = Effect.acquireUseRelease(
      tryAcquireLock(native, name, channel),
      (held): Effect.Effect<LockOutcome<A>, E, R> => {
        if (held === false) return Effect.succeed({ _tag: "Busy" });
        if (held !== true) return Effect.succeed({ _tag: "Unsupported" });
        return Effect.map(work, (value) => ({ _tag: "Acquired" as const, value }));
      },
      (held) => releaseLock(native, name, channel).pipe(Effect.when(Effect.succeed(held === true))),
    );
    let backoffMs = INITIAL_BACKOFF_MS;
    let gen = channel.generation;
    let outcome = yield* attempt;
    while (options.wait && outcome._tag === "Busy") {
      backoffMs = yield* waitForRelease(channel, gen, backoffMs);
      gen = channel.generation;
      outcome = yield* attempt;
    }
    return outcome;
  });

  return { locksAvailable: true, withLock };
};
