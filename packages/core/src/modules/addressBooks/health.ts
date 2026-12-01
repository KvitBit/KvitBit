/**
 * BYO address book health state machine (carddav-design §5, §5.1). Pure: the caller
 * supplies `now` and a fresh `outageId`, runs the probe outside any transaction, and
 * applies the returned state, alerts and schedule intent in one `CoreStore.transaction`.
 */

import * as DateTime from "effect/DateTime";
import { pragueDate } from "../../engines/calendar";
import type { AddressBookHealth, RemoteUnavailable } from "./ports.ts";

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
/** Probe offsets after `unstableSince` for attempts 1..3; later attempts are daily. */
const BACKOFF_HOURS = [1, 4, 16] as const;
const SIXTEEN_HOUR_ATTEMPT = 3;
const DAMAGED_AFTER_MS = 7 * DAY_MS;

export interface HealthState {
  readonly health: AddressBookHealth;
  readonly outageId: string | null;
  readonly unstableSince: string | null;
  readonly consecutiveFailures: number;
  /** Probes processed in the current outage; the probe workflow is idempotent on it. */
  readonly probeAttempt: number;
  readonly lastProbeAt: string | null;
  readonly nextProbeAt: string | null;
}

/** 401/403 arrive as `credentials` and stay transient (design §5); egress refusals as `refused`. */
export type FailureReason = RemoteUnavailable["reason"] | "refused";

export type HealthEvent =
  | { readonly _tag: "Success" }
  | {
      readonly _tag: "Failure";
      /** A refresh failure only opens an outage; probes drive the schedule. */
      readonly source: "probe" | "refresh";
      readonly reason: FailureReason;
    };

export type HealthAlert =
  | { readonly topic: "carddav.server_unstable"; readonly dedupeKey: string }
  | { readonly topic: "carddav.server_damaged"; readonly dedupeKey: string };

/** `pause`: pause every schedule anchored on the book (reason `address_book_damaged`); `resume`: undo only those. */
export type ScheduleIntent = "pause" | "resume" | null;

export interface Transition {
  readonly next: HealthState;
  readonly alerts: readonly HealthAlert[];
  readonly schedules: ScheduleIntent;
}

export interface TransitionInput {
  readonly bookId: string;
  readonly state: HealthState;
  readonly event: HealthEvent;
  readonly now: string;
  /** Used only when this transition opens an outage (uuid7 from the caller). */
  readonly freshOutageId: string;
}

export const HEALTHY: HealthState = {
  health: "healthy",
  outageId: null,
  unstableSince: null,
  consecutiveFailures: 0,
  probeAttempt: 0,
  lastProbeAt: null,
  nextProbeAt: null,
};

const at = (ms: number): string => DateTime.formatIso(DateTime.makeUnsafe(ms));

const offsetMs = (attempt: number): number => {
  const backoff = BACKOFF_HOURS[attempt - 1];
  return backoff === undefined
    ? BACKOFF_HOURS[2] * HOUR_MS + (attempt - SIXTEEN_HOUR_ATTEMPT) * DAY_MS
    : backoff * HOUR_MS;
};

/** When probe `attempt` is due while unstable; never later than the 7-day damaged deadline. */
const unstableProbeAt = (unstableSince: string, attempt: number): string => {
  const since = Date.parse(unstableSince);
  return at(Math.min(since + offsetMs(attempt), since + DAMAGED_AFTER_MS));
};

/** Calendar date of `iso` in Europe/Prague, `YYYY-MM-DD`. */
export const pragueDay = (iso: string): string => pragueDate(Date.parse(iso));

const unstableDedupeKey = (
  bookId: string,
  outageId: string,
  attempt: number,
  now: string,
): string =>
  attempt === SIXTEEN_HOUR_ATTEMPT
    ? `carddav:unstable:${bookId}:${outageId}:16h`
    : `carddav:unstable:${bookId}:${outageId}:day-${pragueDay(now)}`;

const damagedDedupeKey = (bookId: string, outageId: string): string =>
  `carddav:damaged:${bookId}:${outageId}`;

const succeed = (state: HealthState, now: string): Transition => ({
  next: { ...HEALTHY, lastProbeAt: now },
  alerts: [],
  schedules: state.health === "damaged" ? "resume" : null,
});

const openOutage = (input: TransitionInput): Transition => {
  const { now, freshOutageId } = input;
  return {
    next: {
      health: "unstable",
      outageId: freshOutageId,
      unstableSince: now,
      consecutiveFailures: 1,
      probeAttempt: 0,
      lastProbeAt:
        input.event._tag === "Failure" && input.event.source === "probe"
          ? now
          : input.state.lastProbeAt,
      nextProbeAt: unstableProbeAt(now, 1),
    },
    alerts: [],
    schedules: null,
  };
};

const failUnstable = (input: TransitionInput, outageId: string, since: string): Transition => {
  const { state, now, bookId } = input;
  const attempt = state.probeAttempt + 1;
  const base = {
    ...state,
    consecutiveFailures: state.consecutiveFailures + 1,
    probeAttempt: attempt,
    lastProbeAt: now,
  };
  if (Date.parse(now) - Date.parse(since) >= DAMAGED_AFTER_MS) {
    return {
      next: { ...base, health: "damaged", nextProbeAt: at(Date.parse(now) + DAY_MS) },
      alerts: [{ topic: "carddav.server_damaged", dedupeKey: damagedDedupeKey(bookId, outageId) }],
      schedules: "pause",
    };
  }
  const alerts: readonly HealthAlert[] =
    attempt >= SIXTEEN_HOUR_ATTEMPT
      ? [
          {
            topic: "carddav.server_unstable",
            dedupeKey: unstableDedupeKey(bookId, outageId, attempt, now),
          },
        ]
      : [];
  return {
    next: { ...base, nextProbeAt: unstableProbeAt(since, attempt + 1) },
    alerts,
    schedules: null,
  };
};

const failDamaged = (state: HealthState, now: string): Transition => ({
  next: {
    ...state,
    consecutiveFailures: state.consecutiveFailures + 1,
    probeAttempt: state.probeAttempt + 1,
    lastProbeAt: now,
    nextProbeAt: at(Date.parse(now) + DAY_MS),
  },
  alerts: [],
  schedules: null,
});

const fail = (input: TransitionInput, source: "probe" | "refresh"): Transition => {
  const { state } = input;
  if (state.health === "healthy" || state.outageId === null || state.unstableSince === null) {
    return openOutage(input);
  }
  // A refresh failure during an outage only counts; the probe schedule stays put.
  if (source === "refresh") {
    return {
      next: { ...state, consecutiveFailures: state.consecutiveFailures + 1 },
      alerts: [],
      schedules: null,
    };
  }
  return state.health === "damaged"
    ? failDamaged(state, input.now)
    : failUnstable(input, state.outageId, state.unstableSince);
};

/** One health transition (design §5 table). */
export const transition = (input: TransitionInput): Transition =>
  input.event._tag === "Success"
    ? succeed(input.state, input.now)
    : fail(input, input.event.source);
