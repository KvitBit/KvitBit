/**
 * Session lifecycle bridge for the expense-capture queue (ADR-0014).
 * Keeps capture jobs and receipt blobs aligned with LocalSession:
 * - ephemeral (shared-device) sessions write nothing to persistent storage and preserve any
 *   earlier normal-session retention stamp;
 * - signing in as a different user retires other users' capture queues;
 * - signing out wipes the user's capture queue and blobs;
 * - lost sessions persist `lostAt` once and sweep expired captures at
 *   `max(newestCaptureAt + 168 h, lostAt + 72 h)` with future-clock clamping.
 */
import AsyncStorage from "@react-native-async-storage/async-storage";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { fromMobilePromise, runMobileEffect } from "../../runtime/request-intent";

const LOST_AT_KEY = "kvitbit.capture-lost-at";
const NEWEST_AT_KEY = "kvitbit.capture-newest-at";
const LOST_RETENTION_MS = 72 * 60 * 60 * 1000;
const NEWEST_RETENTION_MS = 168 * 60 * 60 * 1000;
const decodeStamp = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Finite));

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

export const activeCaptureUserId = (): string | null => activeUserId;

export const recordCaptureActivity = (now?: number): Promise<void> =>
  runMobileEffect(recordActivityEffect(now));

export const sweepCaptureRetention = (now?: number): Promise<boolean> =>
  runMobileEffect(sweepRetentionEffect(now));

export const onCaptureSessionActivate = (input: {
  readonly userId: string;
  readonly ephemeral?: boolean;
  readonly now?: number;
}): Promise<void> => runMobileEffect(activateEffect(input));

export const onCaptureSessionSignOut = (now?: number): Promise<void> =>
  runMobileEffect(signOutEffect(now));

export const onCaptureSessionLost = (now?: number): Promise<void> =>
  runMobileEffect(sessionLostEffect(now));

const readStamp = (key: string) =>
  fromMobilePromise(() => AsyncStorage.getItem(key)).pipe(
    Effect.map((raw) => (raw === null ? Option.none<number>() : decodeStamp(raw))),
    Effect.orElseSucceed(() => Option.none<number>()),
  );

const writeStamp = (key: string, stamp: number) =>
  fromMobilePromise(() => AsyncStorage.setItem(key, String(stamp))).pipe(Effect.ignore);

const clearStamp = (key: string) =>
  fromMobilePromise(() => AsyncStorage.removeItem(key)).pipe(Effect.ignore);

const runPurgeAll = Effect.gen(function* () {
  for (const hook of hooks) {
    yield* fromMobilePromise(hook.purgeAll).pipe(Effect.ignore);
  }
});

const clampPersistedStamp = Effect.fn("CaptureSession.clampStamp")(function* (
  key: string,
  current: number,
) {
  const stored = yield* readStamp(key);
  if (Option.isNone(stored)) return Option.none<number>();
  const clamped = Math.min(stored.value, current);
  if (clamped !== stored.value) yield* writeStamp(key, clamped);
  return Option.some(clamped);
});

const recordActivityEffect = Effect.fn("CaptureSession.recordActivity")(function* (now?: number) {
  const current = now ?? (yield* Clock.currentTimeMillis);
  yield* writeStamp(NEWEST_AT_KEY, current);
});

const sweepRetentionEffect = Effect.fn("CaptureSession.sweepRetention")(function* (now?: number) {
  const current = now ?? (yield* Clock.currentTimeMillis);
  const lostAt = yield* clampPersistedStamp(LOST_AT_KEY, current);
  if (Option.isNone(lostAt)) return false;
  sessionLostAt = lostAt.value;
  const newestAt = yield* clampPersistedStamp(NEWEST_AT_KEY, current);
  const lostDeadline = lostAt.value + LOST_RETENTION_MS;
  const expiry = Option.isSome(newestAt)
    ? Math.max(newestAt.value + NEWEST_RETENTION_MS, lostDeadline)
    : lostDeadline;
  if (current < expiry) return false;
  yield* runPurgeAll;
  sessionLostAt = null;
  yield* clearStamp(LOST_AT_KEY);
  yield* clearStamp(NEWEST_AT_KEY);
  return true;
});

const activateEffect = Effect.fn("CaptureSession.activate")(function* (input: {
  readonly userId: string;
  readonly ephemeral?: boolean;
  readonly now?: number;
}) {
  yield* sweepRetentionEffect(input.now);
  ephemeralMode = input.ephemeral ?? false;
  if (!ephemeralMode) {
    sessionLostAt = null;
    yield* clearStamp(LOST_AT_KEY);
  }
  activeUserId = input.userId;
  for (const hook of hooks) {
    if (hook.purgeOtherUsers !== undefined) {
      const purge = hook.purgeOtherUsers;
      yield* fromMobilePromise(() => purge(input.userId)).pipe(Effect.ignore);
    }
  }
});

const signOutEffect = Effect.fn("CaptureSession.signOut")(function* (now?: number) {
  const wasEphemeral = ephemeralMode;
  activeUserId = null;
  ephemeralMode = false;
  if (wasEphemeral) {
    yield* sessionLostEffect(now);
    return;
  }
  sessionLostAt = null;
  yield* clearStamp(LOST_AT_KEY);
  yield* clearStamp(NEWEST_AT_KEY);
  yield* runPurgeAll;
});

const sessionLostEffect = Effect.fn("CaptureSession.sessionLost")(function* (now?: number) {
  const current = now ?? (yield* Clock.currentTimeMillis);
  const persisted = yield* readStamp(LOST_AT_KEY);
  if (Option.isNone(persisted)) {
    sessionLostAt = current;
    yield* writeStamp(LOST_AT_KEY, current);
  }
  yield* sweepRetentionEffect(current);
});
