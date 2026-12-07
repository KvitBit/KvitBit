import {
  LOADER_STEM_CYCLE_MS as FUSE_PERIOD_MS,
  LOADER_BEAT_MS,
  LOADER_UNIT_CYCLE_MS,
  type LoaderFrame,
  type LoaderUnitFrame,
  sampleLoaderBeat,
  sampleLoaderStem,
  sampleLoaderUnit,
} from "./loader";
import type { MarkMaster } from "./mark";

/** Fixed length of the loader's settle-to-canonical-mark finish in milliseconds. */
export const LOADER_SETTLE_MS = 450;

/** Conveyor ride end: the bit sits past the `kv-fade` gradient and is fully transparent. */
export const LOADER_RIDE_END_X = 146.88;

// Unit 0 fuses (halves at 0, ride not started) at 26.67% of its cycle; units are 2 beats apart.
const FUSE_MS = 0.2667 * LOADER_UNIT_CYCLE_MS;
const RIDE_SPEED = LOADER_RIDE_END_X / ((0.9867 - 0.2667) * LOADER_UNIT_CYCLE_MS);
// The chevron's rebound reaches 0 with zero velocity at 38% of the beat that pushes the fuse.
const CHEVRON_REST_BEFORE_FUSE_MS = (FUSE_MS % LOADER_BEAT_MS) - 0.38 * LOADER_BEAT_MS;
// One notch sits at translateY(14) (canonical y 106..150) with divots off-stem at these instants.
const STEM_CANONICAL_MS = 38;
const UNCOCK_MS = 200;

export interface LoaderSettlePlan {
  readonly master: MarkMaster;
  /** Loop time the settle starts from. */
  readonly startMs: number;
  /** Loop time until the parked unit fuses. */
  readonly fuseInMs: number;
  /** Settle time the parked unit takes to reach its fuse (warped when `fuseInMs` is long). */
  readonly fuseSettleMs: number;
  readonly parkedUnit: number;
  /** Loop time until the stem mask is canonical. */
  readonly stemInMs: number;
  readonly rideStarts: readonly [number, number, number];
}

const mod = (value: number, cycle: number): number => ((value % cycle) + cycle) % cycle;

const unitOffsetMs = (index: number): number => index * FUSE_PERIOD_MS;

/** Plans the settle from loop time `elapsedMs`: which unit parks and how long each channel takes. */
export const planLoaderSettle = ({
  master,
  elapsedMs,
}: {
  readonly master: MarkMaster;
  readonly elapsedMs: number;
}): LoaderSettlePlan => {
  const fuseInMs = mod(FUSE_MS - elapsedMs, FUSE_PERIOD_MS);
  const fuseAt = elapsedMs + fuseInMs;
  const parkedUnit = Math.round(mod(FUSE_MS - fuseAt, LOADER_UNIT_CYCLE_MS) / FUSE_PERIOD_MS) % 3;
  const ride = (index: number): number => sampleLoaderUnit(elapsedMs + unitOffsetMs(index)).rideX;
  return {
    master,
    startMs: elapsedMs,
    fuseInMs,
    fuseSettleMs: Math.min(fuseInMs, LOADER_SETTLE_MS),
    parkedUnit,
    stemInMs: mod(STEM_CANONICAL_MS - elapsedMs, LOADER_BEAT_MS),
    rideStarts: [ride(0), ride(1), ride(2)],
  };
};

const clamp01 = (x: number): number => Math.min(1, Math.max(0, x));

/** Loop clock for units and chevron: rate 1 at the start, accelerating to land on the fuse. */
const unitClockMs = (plan: LoaderSettlePlan, settleMs: number): number => {
  if (plan.fuseSettleMs <= 0) return plan.startMs;
  const x = clamp01(settleMs / plan.fuseSettleMs);
  const m = plan.fuseSettleMs / plan.fuseInMs;
  return plan.startMs + plan.fuseInMs * (m * x + (1 - m) * x * x);
};

/** Stem clock: rate 1 at the start, Hermite ease-out to zero velocity on the canonical notch. */
const stemClockMs = (plan: LoaderSettlePlan, settleMs: number): number => {
  const span = Math.min(LOADER_SETTLE_MS, 2 * plan.stemInMs);
  if (span <= 0) return plan.startMs;
  const x = clamp01(settleMs / span);
  const m0 = span / plan.stemInMs;
  const h = -2 * x ** 3 + 3 * x ** 2 + m0 * (x ** 3 - 2 * x ** 2 + x);
  return plan.startMs + plan.stemInMs * h;
};

const FUSED: LoaderUnitFrame = { rideX: 0, half1X: 0, half2X: 0 };

const parkedUnitFrame = (plan: LoaderSettlePlan, settleMs: number): LoaderUnitFrame =>
  settleMs >= plan.fuseSettleMs
    ? FUSED
    : sampleLoaderUnit(unitClockMs(plan, settleMs) + unitOffsetMs(plan.parkedUnit));

/** Older units keep riding, accelerating just enough to clear the fade by the settle's end. */
const settleRideX = (startX: number, settleMs: number): number => {
  if (settleMs >= LOADER_SETTLE_MS) return LOADER_RIDE_END_X;
  const accel = Math.max(
    0,
    (2 * (LOADER_RIDE_END_X - startX - RIDE_SPEED * LOADER_SETTLE_MS)) / LOADER_SETTLE_MS ** 2,
  );
  return Math.min(
    LOADER_RIDE_END_X,
    startX + RIDE_SPEED * settleMs + 0.5 * accel * settleMs * settleMs,
  );
};

const unitFrame = (plan: LoaderSettlePlan, settleMs: number, index: number): LoaderUnitFrame =>
  index === plan.parkedUnit
    ? parkedUnitFrame(plan, settleMs)
    : { rideX: settleRideX(plan.rideStarts[index] ?? 0, settleMs), half1X: 0, half2X: 0 };

const smoothstep = (x: number): number => {
  const c = clamp01(x);
  return c * c * (3 - 2 * c);
};

const beatFrame = (
  plan: LoaderSettlePlan,
  settleMs: number,
): Pick<LoaderFrame, "chevronX" | "stemRecoilX"> => {
  const restInMs = plan.fuseInMs - CHEVRON_REST_BEFORE_FUSE_MS;
  const clock = unitClockMs(plan, settleMs);
  if (restInMs >= 0) {
    return clock >= plan.startMs + restInMs
      ? { chevronX: 0, stemRecoilX: 0 }
      : sampleLoaderBeat({ master: plan.master, elapsedMs: clock });
  }
  // Already cocking past the rest: ease the chevron back instead of waiting a full strike.
  const beat = sampleLoaderBeat({
    master: plan.master,
    elapsedMs: Math.min(clock, plan.startMs + plan.fuseInMs),
  });
  const keep = 1 - smoothstep(settleMs / UNCOCK_MS);
  return { chevronX: beat.chevronX * keep, stemRecoilX: beat.stemRecoilX * keep };
};

/** Loader transforms `settleMs` into a settle; at `LOADER_SETTLE_MS` the frame is the canonical mark. */
export const sampleLoaderSettleFrame = ({
  plan,
  settleMs,
}: {
  readonly plan: LoaderSettlePlan;
  readonly settleMs: number;
}): LoaderFrame => ({
  ...beatFrame(plan, settleMs),
  ...sampleLoaderStem(stemClockMs(plan, settleMs)),
  units: [unitFrame(plan, settleMs, 0), unitFrame(plan, settleMs, 1), unitFrame(plan, settleMs, 2)],
});
