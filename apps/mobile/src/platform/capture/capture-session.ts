/**
 * Session lifecycle bridge for the expense-capture queue (ADR-0014).
 * Keeps capture jobs and receipt blobs aligned with LocalSession:
 * - ephemeral (shared-device) sessions write nothing to persistent storage;
 * - signing in as a different user retires other users' capture queues;
 * - signing out wipes the user's capture queue and blobs;
 * - lost sessions persist `lostAt` once and sweep expired captures after 72 h.
 */
import AsyncStorage from "@react-native-async-storage/async-storage";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { fromMobilePromise, runMobileEffect } from "../../runtime/request-intent";

const LOST_AT_KEY = "kvitbit.capture-lost-at";
const RETENTION_MS = 72 * 60 * 60 * 1000;
const decodeLostAt = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Finite));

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

export const sweepCaptureRetention = (now?: number): Promise<boolean> =>
  runMobileEffect(sweepRetentionEffect(now));

export const onCaptureSessionActivate = (input: {
  readonly userId: string;
  readonly ephemeral?: boolean;
  readonly now?: number;
}): Promise<void> => runMobileEffect(activateEffect(input));

export const onCaptureSessionSignOut = (): Promise<void> => runMobileEffect(signOutEffect);

export const onCaptureSessionLost = (now?: number): Promise<void> =>
  runMobileEffect(sessionLostEffect(now));

const readPersistedLostAt = fromMobilePromise(() => AsyncStorage.getItem(LOST_AT_KEY)).pipe(
  Effect.map((raw) => (raw === null ? Option.none<number>() : decodeLostAt(raw))),
  Effect.orElseSucceed(() => Option.none<number>()),
);

const writePersistedLostAt = (stamp: number) =>
  fromMobilePromise(() => AsyncStorage.setItem(LOST_AT_KEY, String(stamp))).pipe(Effect.ignore);

const clearPersistedLostAt = fromMobilePromise(() => AsyncStorage.removeItem(LOST_AT_KEY)).pipe(
  Effect.ignore,
);

const runPurgeAll = Effect.gen(function* () {
  for (const hook of hooks) {
    yield* fromMobilePromise(hook.purgeAll).pipe(Effect.ignore);
  }
});

const sweepRetentionEffect = Effect.fn("CaptureSession.sweepRetention")(function* (now?: number) {
  const current = now ?? (yield* Clock.currentTimeMillis);
  const persisted = yield* readPersistedLostAt;
  if (Option.isNone(persisted)) return false;
  const clamped = Math.min(persisted.value, current);
  if (clamped !== persisted.value) yield* writePersistedLostAt(clamped);
  sessionLostAt = clamped;
  if (current < clamped + RETENTION_MS) return false;
  yield* runPurgeAll;
  sessionLostAt = null;
  yield* clearPersistedLostAt;
  return true;
});

const activateEffect = Effect.fn("CaptureSession.activate")(function* (input: {
  readonly userId: string;
  readonly ephemeral?: boolean;
  readonly now?: number;
}) {
  yield* sweepRetentionEffect(input.now);
  ephemeralMode = input.ephemeral ?? false;
  sessionLostAt = null;
  yield* clearPersistedLostAt;
  activeUserId = input.userId;
  for (const hook of hooks) {
    if (hook.purgeOtherUsers !== undefined) {
      const purge = hook.purgeOtherUsers;
      yield* fromMobilePromise(() => purge(input.userId)).pipe(Effect.ignore);
    }
  }
});

const signOutEffect = Effect.gen(function* () {
  activeUserId = null;
  ephemeralMode = false;
  sessionLostAt = null;
  yield* clearPersistedLostAt;
  yield* runPurgeAll;
});

const sessionLostEffect = Effect.fn("CaptureSession.sessionLost")(function* (now?: number) {
  const current = now ?? (yield* Clock.currentTimeMillis);
  const persisted = yield* readPersistedLostAt;
  if (Option.isSome(persisted)) {
    const clamped = Math.min(persisted.value, current);
    sessionLostAt = clamped;
    if (clamped !== persisted.value) yield* writePersistedLostAt(clamped);
    yield* sweepRetentionEffect(current);
    return;
  }
  sessionLostAt = current;
  yield* writePersistedLostAt(current);
});
