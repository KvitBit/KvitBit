/**
 * BYO address book health state machine (carddav-design §5, §5.1). Pure: the caller
 * supplies `now` and a fresh `outageId`, runs the probe outside any transaction, and
 * applies the returned state, alerts and schedule intent in one `CoreStore.transaction`.
 */

import * as EffectArray from "effect/Array";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import { pragueDate } from "../../engines/calendar";
import type { AddressBookHealth, RemoteUnavailable } from "./ports.ts";

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
/** Probe points after `unstableSince`: +1h, +4h, +16h, then every 24h (design §5). */
const BACKOFF_MS = [HOUR_MS, 4 * HOUR_MS, 16 * HOUR_MS] as const;
const SIXTEEN_HOURS_MS = BACKOFF_MS[2];
const DAMAGED_AFTER_MS = 7 * DAY_MS;

export interface HealthState {
  readonly health: AddressBookHealth;
  readonly outageId: string | null;
  readonly unstableSince: string | null;
  readonly consecutiveFailures: number;
  /** Probes processed for the book, never reset; the probe workflow is idempotent on it. */
  readonly probeAttempt: number;
  readonly lastProbeAt: string | null;
  readonly nextProbeAt: string | null;
}

/**
 * 401/403 arrive as `credentials` and stay transient (design §5); egress refusals as
 * `refused`; a sealed secret that fails to open (key rotation, corruption) as `sealed_credentials`.
 */
export type FailureReason = RemoteUnavailable["reason"] | "refused" | "sealed_credentials";

/** A refresh failure only opens an outage; probes drive the schedule and the attempt counter. */
export type EventSource = "probe" | "refresh";

export type HealthEvent =
  | { readonly _tag: "Success"; readonly source: EventSource }
  | { readonly _tag: "Failure"; readonly source: EventSource; readonly reason: FailureReason };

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

/** Next probe point strictly after `now`, never later than the 7-day damaged deadline. */
const unstableProbeAt = (unstableSince: string, now: string): string => {
  const since = Date.parse(unstableSince);
  const elapsed = Date.parse(now) - since;
  const backoff = Option.getOrUndefined(
    EffectArray.findFirst(BACKOFF_MS, (offset) => offset > elapsed),
  );
  const daily = SIXTEEN_HOURS_MS + (Math.floor((elapsed - SIXTEEN_HOURS_MS) / DAY_MS) + 1) * DAY_MS;
  return at(since + Math.min(backoff ?? daily, DAMAGED_AFTER_MS));
};

/** Calendar date of `iso` in Europe/Prague, `YYYY-MM-DD`. */
export const pragueDay = (iso: string): string => pragueDate(Date.parse(iso));

/** The 16h probe (until the first daily one is due), then one key per Prague day. */
const unstableDedupeKey = (
  bookId: string,
  outageId: string,
  elapsed: number,
  now: string,
): string =>
  elapsed < SIXTEEN_HOURS_MS + DAY_MS
    ? `carddav:unstable:${bookId}:${outageId}:16h`
    : `carddav:unstable:${bookId}:${outageId}:day-${pragueDay(now)}`;

const damagedDedupeKey = (bookId: string, outageId: string): string =>
  `carddav:damaged:${bookId}:${outageId}`;

const counted = (state: HealthState, source: EventSource): number =>
  source === "probe" ? state.probeAttempt + 1 : state.probeAttempt;

const succeed = (state: HealthState, source: EventSource, now: string): Transition => ({
  next: {
    ...HEALTHY,
    probeAttempt: counted(state, source),
    lastProbeAt: source === "probe" ? now : state.lastProbeAt,
  },
  alerts: [],
  schedules: state.health === "damaged" ? "resume" : null,
});

const openOutage = (input: TransitionInput, source: EventSource): Transition => {
  const { state, now, freshOutageId } = input;
  return {
    next: {
      health: "unstable",
      outageId: freshOutageId,
      unstableSince: now,
      consecutiveFailures: 1,
      probeAttempt: counted(state, source),
      lastProbeAt: source === "probe" ? now : state.lastProbeAt,
      nextProbeAt: unstableProbeAt(now, now),
    },
    alerts: [],
    schedules: null,
  };
};

const failed = (state: HealthState, now: string): HealthState => ({
  ...state,
  consecutiveFailures: state.consecutiveFailures + 1,
  probeAttempt: state.probeAttempt + 1,
  lastProbeAt: now,
});

const unstableAlerts = (bookId: string, outageId: string, elapsed: number, now: string) =>
  elapsed >= SIXTEEN_HOURS_MS
    ? [
        {
          topic: "carddav.server_unstable" as const,
          dedupeKey: unstableDedupeKey(bookId, outageId, elapsed, now),
        },
      ]
    : [];

const failUnstable = (input: TransitionInput, outageId: string, since: string): Transition => {
  const { state, now, bookId } = input;
  const elapsed = Date.parse(now) - Date.parse(since);
  if (elapsed >= DAMAGED_AFTER_MS) {
    return {
      next: { ...failed(state, now), health: "damaged", nextProbeAt: at(Date.parse(now) + DAY_MS) },
      alerts: [{ topic: "carddav.server_damaged", dedupeKey: damagedDedupeKey(bookId, outageId) }],
      schedules: "pause",
    };
  }
  return {
    next: { ...failed(state, now), nextProbeAt: unstableProbeAt(since, now) },
    alerts: unstableAlerts(bookId, outageId, elapsed, now),
    schedules: null,
  };
};

const failDamaged = (state: HealthState, now: string): Transition => ({
  next: { ...failed(state, now), nextProbeAt: at(Date.parse(now) + DAY_MS) },
  alerts: [],
  schedules: null,
});

const fail = (input: TransitionInput, source: EventSource): Transition => {
  const { state } = input;
  if (state.health === "healthy" || state.outageId === null || state.unstableSince === null) {
    return openOutage(input, source);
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
    ? succeed(input.state, input.event.source, input.now)
    : fail(input, input.event.source);
