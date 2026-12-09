/**
 * Session lifecycle bridge for the expense-capture queue (ADR-0014).
 * Keeps capture jobs and receipt blobs aligned with LocalSession:
 * - ephemeral (shared-device) sessions write nothing to persistent storage;
 * - signing in as a different user retires other users' capture queues;
 * - signing out wipes the user's capture queue and blobs;
 * - lost sessions stamp `lostAt` once for 72h retention sweeps.
 */
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import { fromMobilePromise, runMobileEffect } from "../../runtime/request-intent";

export interface CapturePurgeHook {
  readonly purgeAll: () => Promise<void>;
  readonly purgeOtherUsers?: (userId: string) => Promise<void>;
}

let activeUserId: string | null = null;
let ephemeralMode = false;
let sessionLostAt: number | null = null;
const hooks = new Set<CapturePurgeHook>();

export const registerCapturePurgeHook = (hook: CapturePurgeHook): (() => void) => {
  hooks.add(hook);
  return () => {
    hooks.delete(hook);
  };
};

export const isCaptureEphemeral = (): boolean => ephemeralMode;

export const captureSessionLostAt = (): number | null => sessionLostAt;

export const onCaptureSessionActivate = (input: {
  readonly userId: string;
  readonly ephemeral?: boolean;
}): Promise<void> =>
  runMobileEffect(
    Effect.gen(function* () {
      ephemeralMode = input.ephemeral ?? false;
      sessionLostAt = null;
      activeUserId = input.userId;
      for (const hook of hooks) {
        if (hook.purgeOtherUsers !== undefined) {
          const purge = hook.purgeOtherUsers;
          yield* fromMobilePromise(() => purge(input.userId)).pipe(Effect.ignore);
        }
      }
    }),
  );

export const onCaptureSessionSignOut = (): Promise<void> =>
  runMobileEffect(
    Effect.gen(function* () {
      activeUserId = null;
      ephemeralMode = false;
      sessionLostAt = null;
      for (const hook of hooks) {
        yield* fromMobilePromise(hook.purgeAll).pipe(Effect.ignore);
      }
    }),
  );

export const onCaptureSessionLost = (now?: number): Promise<void> =>
  runMobileEffect(
    Effect.gen(function* () {
      if (sessionLostAt !== null) return;
      sessionLostAt = now ?? (yield* Clock.currentTimeMillis);
    }),
  );

export const activeCaptureUserId = (): string | null => activeUserId;
