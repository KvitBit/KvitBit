import {
  LOADER_STEM_CYCLE_MS as FUSE_PERIOD_MS,
  LOADER_BEAT_MS,
  LOADER_UNIT_CYCLE_MS,
  type LoaderFrame,
  type LoaderUnitFrame,
  sampleLoaderBeat,
  sampleLoaderStem,
} from "./loader";
import {
  LOADER_FUSE_MS as FUSE_MS,
  LOADER_BEAT_REST_MS,
  LOADER_RIDE_END_X,
  LOADER_STEM_REST_MS,
  type LoaderClock,
  loaderLoopClock,
  sampleLoaderClockUnit,
} from "./loader-intro";
import type { MarkMaster } from "./mark";

/** Fixed length of the loader's settle-to-canonical-mark finish in milliseconds. */
export const LOADER_SETTLE_MS = 450;

const RIDE_SPEED = LOADER_RIDE_END_X / ((0.9867 - 0.2667) * LOADER_UNIT_CYCLE_MS);
// The chevron's rebound reaches 0 with zero velocity at 38% of the beat that pushes the fuse.
const CHEVRON_REST_BEFORE_FUSE_MS = (FUSE_MS % LOADER_BEAT_MS) - LOADER_BEAT_REST_MS;
const UNCOCK_MS = 200;
// A divot reaches the stem's top 59.7ms after a stem rest (its bottom moves y 10 -> 32).
const DIVOT_REACHES_STEM_MS = 22 / (142.8 / (0.51 * FUSE_PERIOD_MS));

export interface LoaderSettlePlan {
  readonly master: MarkMaster;
  /** Clock the settle starts from; its fused and hidden holds still apply. */
  readonly clock: LoaderClock;
  /** Loop time the settle starts from (chevron beat and units). */
  readonly startMs: number;
  /** Stem loop time the settle starts from. */
  readonly stemStartMs: number;
  /** Loop time until the parked unit fuses. */
  readonly fuseInMs: number;
  /** Settle time the parked unit takes to reach its fuse (warped when `fuseInMs` is long). */
  readonly fuseSettleMs: number;
  readonly parkedUnit: 0 | 1 | 2;
  /** Stem loop time to the canonical stem mask; negative when the stem returns to the rest it left. */
  readonly stemInMs: number;
  /** Settle time the stem takes to come to rest. */
  readonly stemSpanMs: number;
  /** Stem rate the settle starts with. */
  readonly stemRate: number;
  readonly rideStarts: readonly [number, number, number];
}

const mod = (value: number, cycle: number): number => ((value % cycle) + cycle) % cycle;

const toUnitIndex = (n: number): 0 | 1 | 2 => {
  if (n === 1) return 1;
  if (n === 2) return 2;
  return 0;
};

/**
 * While the intro still holds the fused bit, the stem eases back to the rest it just left instead
 * of punching a whole notch through with no strike, provided its overshoot (the Hermite carry term
 * peaks at 4/27 of span × rate) stays clear of the divot reaching the stem.
 */
const stemPlan = (
  clock: LoaderClock,
  held: boolean,
): Pick<LoaderSettlePlan, "stemInMs" | "stemSpanMs"> => {
  const sinceRest = mod(clock.stemMs - LOADER_STEM_REST_MS, LOADER_BEAT_MS);
  const overshoot = (4 / 27) * UNCOCK_MS * clock.stemRate;
  if (held && sinceRest + overshoot < DIVOT_REACHES_STEM_MS) {
    return { stemInMs: -sinceRest, stemSpanMs: UNCOCK_MS };
  }
  const stemInMs = mod(LOADER_STEM_REST_MS - clock.stemMs, LOADER_BEAT_MS);
  return { stemInMs, stemSpanMs: Math.min(LOADER_SETTLE_MS, 2 * stemInMs) };
};

/** Plans the settle from any loader clock: which unit parks and how long each channel takes. */
export const planLoaderSettleFrom = ({
  master,
  clock,
}: {
  readonly master: MarkMaster;
  readonly clock: LoaderClock;
}): LoaderSettlePlan => {
  const { loopMs } = clock;
  // A unit held fused by the intro has nothing left to fuse; the chevron only uncocks.
  const held = loopMs < clock.fusedUntilMs;
  const fuseInMs = held ? 0 : mod(FUSE_MS - loopMs, FUSE_PERIOD_MS);
  const fuseAt = loopMs + fuseInMs;
  const parkedUnit = held
    ? 0
    : toUnitIndex(Math.round(mod(FUSE_MS - fuseAt, LOADER_UNIT_CYCLE_MS) / FUSE_PERIOD_MS) % 3);
  const ride = (index: 0 | 1 | 2): number => sampleLoaderClockUnit({ clock, index, loopMs }).rideX;
  const stem = stemPlan(clock, held);
  return {
    master,
    clock,
    startMs: loopMs,
    stemStartMs: clock.stemMs,
    fuseInMs,
    fuseSettleMs: Math.min(fuseInMs, LOADER_SETTLE_MS),
    parkedUnit,
    ...stem,
    stemRate: clock.stemRate,
    rideStarts: [ride(0), ride(1), ride(2)],
  };
};

/** Plans the settle from loop time `elapsedMs`: which unit parks and how long each channel takes. */
export const planLoaderSettle = ({
  master,
  elapsedMs,
}: {
  readonly master: MarkMaster;
  readonly elapsedMs: number;
}): LoaderSettlePlan => planLoaderSettleFrom({ master, clock: loaderLoopClock(elapsedMs) });

const clamp01 = (x: number): number => Math.min(1, Math.max(0, x));

/** Loop clock for units and chevron: rate 1 at the start, accelerating to land on the fuse. */
const unitClockMs = (plan: LoaderSettlePlan, settleMs: number): number => {
  if (plan.fuseSettleMs <= 0) return plan.startMs;
  const x = clamp01(settleMs / plan.fuseSettleMs);
  const m = plan.fuseSettleMs / plan.fuseInMs;
  return plan.startMs + plan.fuseInMs * (m * x + (1 - m) * x * x);
};

/** Stem clock: Hermite from the running stem rate to zero velocity on the canonical notch. */
const stemClockMs = (plan: LoaderSettlePlan, settleMs: number): number => {
  if (plan.stemSpanMs <= 0) return plan.stemStartMs;
  const x = clamp01(settleMs / plan.stemSpanMs);
  const arrive = 3 * x ** 2 - 2 * x ** 3;
  const carry = x ** 3 - 2 * x ** 2 + x;
  return plan.stemStartMs + plan.stemInMs * arrive + plan.stemSpanMs * plan.stemRate * carry;
};

const FUSED: LoaderUnitFrame = { rideX: 0, half1X: 0, half2X: 0 };

const parkedUnitFrame = (plan: LoaderSettlePlan, settleMs: number): LoaderUnitFrame =>
  settleMs >= plan.fuseSettleMs
    ? FUSED
    : sampleLoaderClockUnit({
        clock: plan.clock,
        index: plan.parkedUnit,
        loopMs: unitClockMs(plan, settleMs),
      });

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
