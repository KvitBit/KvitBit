import type { LocalCoordinationService, LockOutcome } from "@kvitbit/ui-port/local";
import * as Effect from "effect/Effect";

export interface ReplayLockModule {
  readonly tryAcquire: (name: string) => Promise<boolean>;
  readonly release: (name: string) => Promise<void>;
}

export type SqliteLocks = Pick<LocalCoordinationService, "withLock" | "locksAvailable">;

export const makeSqliteLocks = (native: ReplayLockModule | null): SqliteLocks => {
  if (native === null) {
    return { locksAvailable: false, withLock: () => Effect.succeed({ _tag: "Unsupported" }) };
  }

  const withLock = Effect.fn("SQLite.withLock")(function* <A, E, R>(
    name: string,
    options: { readonly wait: boolean },
    work: Effect.Effect<A, E, R>,
  ) {
    // Mask cancellation through each native probe and release, never through the retry delay.
    const attempt = Effect.acquireUseRelease(
      Effect.tryPromise({
        try: () => native.tryAcquire(name),
        catch: () => "LockUnavailable" as const,
      }).pipe(Effect.orElseSucceed(() => null)),
      (held): Effect.Effect<LockOutcome<A>, E, R> => {
        if (held === false) return Effect.succeed({ _tag: "Busy" });
        if (held !== true) return Effect.succeed({ _tag: "Unsupported" });
        return Effect.map(work, (value) => ({ _tag: "Acquired" as const, value }));
      },
      (held) =>
        Effect.tryPromise({
          try: () => native.release(name),
          catch: (cause) => ({ _tag: "LockReleaseFailed" as const, cause }),
        }).pipe(Effect.orDie, Effect.when(Effect.succeed(held === true))),
    );
    let outcome = yield* attempt;
    while (options.wait && outcome._tag === "Busy") {
      yield* Effect.sleep("50 millis");
      outcome = yield* attempt;
    }
    return outcome;
  });

  return { locksAvailable: true, withLock };
};
