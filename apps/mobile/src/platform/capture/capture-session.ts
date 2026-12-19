/**
 * Session lifecycle bridge for the expense-capture queue (ADR-0014).
 * Keeps capture jobs and receipt blobs aligned with LocalSession using an atomic session state:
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
import * as MutableRef from "effect/MutableRef";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { fromMobilePromise, runMobileEffect } from "../../runtime/request-intent";
import type { CaptureBinding, CaptureStamps } from "./capture-binding";
import { lost as LOST_AT_KEY, newest as NEWEST_AT_KEY } from "./capture-keys";

const LOST_RETENTION_MS = 72 * 60 * 60 * 1000;
const NEWEST_RETENTION_MS = 168 * 60 * 60 * 1000;
const decodeStamp = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Finite));

export interface CapturePurgeHook {
  readonly purgeAll: () => Promise<void>;
  readonly purgeOtherUsers?: (userId: string) => Promise<void>;
}

/** Atomic capture session state mirroring LocalEngine's SessionState (WS-07B). */
export type CaptureSessionState =
  | { readonly _tag: "SignedOut"; readonly lostAt: number | null }
  | {
      readonly _tag: "Active";
      readonly userId: string;
      readonly mode: "stored" | "ephemeral";
      readonly lostAt: number | null;
    };

const sessionState = MutableRef.make<CaptureSessionState>({ _tag: "SignedOut", lostAt: null });
const hooks = new Set<CapturePurgeHook>();

export const registerCapturePurgeHook = (hook: CapturePurgeHook): (() => void) => {
  hooks.add(hook);
  return () => {
    hooks.delete(hook);
  };
};

export const currentCaptureSession = (): CaptureSessionState => MutableRef.get(sessionState);

export const isCaptureEphemeral = (): boolean => {
  const current = MutableRef.get(sessionState);
  return current._tag === "Active" && current.mode === "ephemeral";
};

export const captureSessionLostAt = (): number | null => MutableRef.get(sessionState).lostAt;

export const activeCaptureUserId = (): string | null => {
  const current = MutableRef.get(sessionState);
  return current._tag === "Active" ? current.userId : null;
};

const stampsOf = (binding: Option.Option<CaptureBinding>): CaptureStamps =>
  Option.isSome(binding) ? binding.value.stamps : AsyncStorage;

const withTransition = <A, E>(
  binding: Option.Option<CaptureBinding>,
  work: Effect.Effect<A, E>,
): Promise<A> =>
  Option.isSome(binding)
    ? binding.value.transition(() => runMobileEffect(work))
    : runMobileEffect(work);

// A failed SQLite read must not shorten retention by hiding the newest capture.
const readStamp = (binding: Option.Option<CaptureBinding>, key: string) => {
  const stamps = stampsOf(binding);
  const read = fromMobilePromise(() => stamps.getItem(key)).pipe(
    Effect.map((raw) => (raw === null ? Option.none<number>() : decodeStamp(raw))),
  );
  return Option.isNone(binding)
    ? read.pipe(Effect.orElseSucceed(() => Option.none<number>()))
    : read;
};

const changeStamp = (binding: Option.Option<CaptureBinding>, work: () => Promise<void>) => {
  const change = fromMobilePromise(work);
  return Option.isNone(binding) ? Effect.ignore(change) : change;
};

const writeStamp = (binding: Option.Option<CaptureBinding>, key: string, stamp: number) =>
  changeStamp(binding, () => stampsOf(binding).setItem(key, String(stamp)));

const clearStamp = (binding: Option.Option<CaptureBinding>, key: string) =>
  changeStamp(binding, () => stampsOf(binding).removeItem(key));

const runPurgeAll = Effect.fn("CaptureSession.purgeAll")(function* (
  binding: Option.Option<CaptureBinding>,
) {
  if (Option.isSome(binding)) yield* fromMobilePromise(() => binding.value.retire(null, false));
  for (const hook of hooks) {
    yield* fromMobilePromise(hook.purgeAll).pipe(Effect.ignore);
  }
});

const clampPersistedStamp = Effect.fn("CaptureSession.clampStamp")(function* (
  binding: Option.Option<CaptureBinding>,
  key: string,
  current: number,
) {
  const stored = yield* readStamp(binding, key);
  if (Option.isNone(stored)) return Option.none<number>();
  const clamped = Math.min(stored.value, current);
  if (clamped !== stored.value) yield* writeStamp(binding, key, clamped);
  return Option.some(clamped);
});

const setLostAt = (lostAt: number | null) => {
  MutableRef.update(sessionState, (state) => ({ ...state, lostAt }));
};

const recordActivityEffect = Effect.fn("CaptureSession.recordActivity")(function* (
  binding: Option.Option<CaptureBinding>,
  now?: number,
) {
  const current = now ?? (yield* Clock.currentTimeMillis);
  yield* writeStamp(binding, NEWEST_AT_KEY, current);
});

const sweepRetentionEffect = Effect.fn("CaptureSession.sweepRetention")(function* (
  binding: Option.Option<CaptureBinding>,
  now?: number,
) {
  const current = now ?? (yield* Clock.currentTimeMillis);
  const lostAt = yield* clampPersistedStamp(binding, LOST_AT_KEY, current);
  if (Option.isNone(lostAt)) return false;
  setLostAt(lostAt.value);
  const newestAt = yield* clampPersistedStamp(binding, NEWEST_AT_KEY, current);
  const lostDeadline = lostAt.value + LOST_RETENTION_MS;
  const expiry = Option.isSome(newestAt)
    ? Math.max(newestAt.value + NEWEST_RETENTION_MS, lostDeadline)
    : lostDeadline;
  if (current < expiry) return false;
  yield* runPurgeAll(binding);
  setLostAt(null);
  yield* clearStamp(binding, LOST_AT_KEY);
  yield* clearStamp(binding, NEWEST_AT_KEY);
  return true;
});

const activateEffect = Effect.fn("CaptureSession.activate")(function* (
  binding: Option.Option<CaptureBinding>,
  input: {
    readonly userId: string;
    readonly ephemeral?: boolean;
    readonly now?: number;
  },
) {
  yield* sweepRetentionEffect(binding, input.now);
  const ephemeral = input.ephemeral === true;
  if (!ephemeral) {
    yield* clearStamp(binding, LOST_AT_KEY);
  }
  const nextLostAt = ephemeral ? MutableRef.get(sessionState).lostAt : null;
  if (Option.isSome(binding)) {
    yield* fromMobilePromise(() => binding.value.retire(input.userId, ephemeral));
  }
  MutableRef.set(sessionState, {
    _tag: "Active",
    userId: input.userId,
    mode: ephemeral ? "ephemeral" : "stored",
    lostAt: nextLostAt,
  });
  for (const hook of hooks) {
    if (hook.purgeOtherUsers !== undefined) {
      const purge = hook.purgeOtherUsers;
      yield* fromMobilePromise(() => purge(input.userId)).pipe(Effect.ignore);
    }
  }
});

const sessionLostEffect = Effect.fn("CaptureSession.sessionLost")(function* (
  binding: Option.Option<CaptureBinding>,
  now?: number,
) {
  const current = now ?? (yield* Clock.currentTimeMillis);
  const persisted = yield* readStamp(binding, LOST_AT_KEY);
  if (Option.isNone(persisted)) {
    setLostAt(current);
    yield* writeStamp(binding, LOST_AT_KEY, current);
  }
  yield* sweepRetentionEffect(binding, current);
});

const signOutEffect = Effect.fn("CaptureSession.signOut")(function* (
  binding: Option.Option<CaptureBinding>,
  now?: number,
) {
  const previous = MutableRef.get(sessionState);
  const wasEphemeral = previous._tag === "Active" && previous.mode === "ephemeral";
  MutableRef.set(sessionState, {
    _tag: "SignedOut",
    lostAt: wasEphemeral ? previous.lostAt : null,
  });
  if (wasEphemeral) {
    yield* sessionLostEffect(binding, now);
    return;
  }
  yield* clearStamp(binding, LOST_AT_KEY);
  yield* clearStamp(binding, NEWEST_AT_KEY);
  yield* runPurgeAll(binding);
});

export interface CaptureSessionCallOptions {
  readonly now?: number;
  readonly binding?: CaptureBinding | null;
}

export const recordCaptureActivity = (options?: CaptureSessionCallOptions): Promise<void> =>
  runMobileEffect(recordActivityEffect(Option.fromNullishOr(options?.binding), options?.now));

export const sweepCaptureRetention = (options?: CaptureSessionCallOptions): Promise<boolean> => {
  const active = Option.fromNullishOr(options?.binding);
  return withTransition(active, sweepRetentionEffect(active, options?.now));
};

export const onCaptureSessionActivate = (input: {
  readonly userId: string;
  readonly ephemeral?: boolean;
  readonly now?: number;
  readonly binding?: CaptureBinding | null;
}): Promise<void> => {
  const active = Option.fromNullishOr(input.binding);
  return withTransition(active, activateEffect(active, input));
};

export const onCaptureSessionSignOut = (options?: CaptureSessionCallOptions): Promise<void> => {
  const active = Option.fromNullishOr(options?.binding);
  return withTransition(active, signOutEffect(active, options?.now));
};

export const onCaptureSessionLost = (options?: CaptureSessionCallOptions): Promise<void> => {
  const active = Option.fromNullishOr(options?.binding);
  return withTransition(active, sessionLostEffect(active, options?.now));
};
