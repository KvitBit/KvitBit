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

/** Conveyor ride end: the bit sits past the `kv-fade` gradient and is fully transparent. */
export const LOADER_RIDE_END_X = 146.88;

/** Loop time at which unit 0 fuses (halves at 0, ride not started); units fuse 2 beats apart. */
export const LOADER_FUSE_MS = 0.2667 * LOADER_UNIT_CYCLE_MS;
/** Stem loop time with one notch at translateY(14) (canonical y 106..150) and divots off-stem. */
export const LOADER_STEM_REST_MS = 38;
/** Beat loop time with the chevron and stem recoil both at 0. */
export const LOADER_BEAT_REST_MS = 0.38 * LOADER_BEAT_MS;

/**
 * Where each loader channel stands. Outside the intro every field follows one loop time; the
 * intro and the settle move the stem separately and hold units still.
 */
export interface LoaderClock {
  /** Loop time of the chevron beat and the conveyor units. */
  readonly loopMs: number;
  /** Loop time of the stem mask. */
  readonly stemMs: number;
  /** Stem loop milliseconds per real millisecond: 1 on the loop, less while the intro eases in. */
  readonly stemRate: number;
  /** Unit 0 stays fused until `loopMs` reaches this: the intro starts on the fused bit. */
  readonly fusedUntilMs: number;
  /**
   * Each unit stays at ride end (invisible) until `loopMs` reaches its entry: the intro hides
   * units that would be mid-ride from before the loader started.
   */
  readonly hiddenUntilMs: readonly [number, number, number];
}

/** The plain loop at loop time `loopMs`. */
export const loaderLoopClock = (loopMs: number): LoaderClock => ({
  loopMs,
  stemMs: loopMs,
  stemRate: 1,
  fusedUntilMs: Number.NEGATIVE_INFINITY,
  hiddenUntilMs: [Number.NEGATIVE_INFINITY, Number.NEGATIVE_INFINITY, Number.NEGATIVE_INFINITY],
});

const FUSED: LoaderUnitFrame = { rideX: 0, half1X: 0, half2X: 0 };
const HIDDEN: LoaderUnitFrame = { rideX: LOADER_RIDE_END_X, half1X: 0, half2X: 0 };

/** Unit `index` at loop time `loopMs`, honouring the clock's fused and hidden holds. */
export const sampleLoaderClockUnit = ({
  clock,
  index,
  loopMs,
}: {
  readonly clock: LoaderClock;
  readonly index: 0 | 1 | 2;
  readonly loopMs: number;
}): LoaderUnitFrame => {
  if (index === 0 && loopMs < clock.fusedUntilMs) return FUSED;
  if (loopMs < clock.hiddenUntilMs[index]) return HIDDEN;
  return sampleLoaderUnit(loopMs + index * FUSE_PERIOD_MS);
};

const unitAt = (clock: LoaderClock, index: 0 | 1 | 2): LoaderUnitFrame =>
  sampleLoaderClockUnit({ clock, index, loopMs: clock.loopMs });

/** Loader transforms for a clock; for `loaderLoopClock(t)` this is `sampleLoaderFrame` at `t`. */
export const sampleLoaderClockFrame = ({
  master,
  clock,
}: {
  readonly master: MarkMaster;
  readonly clock: LoaderClock;
}): LoaderFrame => ({
  ...sampleLoaderBeat({ master, elapsedMs: clock.loopMs }),
  ...sampleLoaderStem(clock.stemMs),
  units: [unitAt(clock, 0), unitAt(clock, 1), unitAt(clock, 2)],
});

// The intro starts each channel one beat in, on its rest instant, and eases it in to the loop,
// which it joins at loop time `runMs + LOADER_BEAT_MS`. Each ramp lasts twice its rest instant
// (stem 76ms, beat 288.8ms), so every strike runs at rate 1 with beat and stem locked. Beat and
// units share a clock so the chevron still punches the halves; it starts on the chevron's rest,
// 83.676ms before unit 0 fuses.
const INTRO_LOOP_START_MS = LOADER_BEAT_MS + LOADER_BEAT_REST_MS;

/** Starts on `restMs` one beat in at rate 0, eases in quadratically to rate 1, then loops. */
const easeInClock = (restMs: number, runMs: number): number =>
  runMs >= 2 * restMs
    ? runMs + LOADER_BEAT_MS
    : LOADER_BEAT_MS + restMs + (runMs * runMs) / (4 * restMs);

const easeInRate = (restMs: number, runMs: number): number => Math.min(1, runMs / (2 * restMs));

const unitPhaseMs = (loopMs: number, index: number): number =>
  (loopMs + index * FUSE_PERIOD_MS) % LOADER_UNIT_CYCLE_MS;

/** Loop time at which unit `index`'s cycle in progress at the intro start wraps behind the chevron. */
const reentryMs = (index: number): number =>
  INTRO_LOOP_START_MS - unitPhaseMs(INTRO_LOOP_START_MS, index) + LOADER_UNIT_CYCLE_MS;

const INTRO_HIDDEN_UNTIL_MS: readonly [number, number, number] = [
  Number.NEGATIVE_INFINITY,
  reentryMs(1),
  reentryMs(2),
];

/** Intro length: from here on the loader is the plain loop at `runMs + LOADER_BEAT_MS`. */
export const LOADER_INTRO_MS = Math.max(...INTRO_HIDDEN_UNTIL_MS) - LOADER_BEAT_MS;

/** Loader clock `runMs` after it starts; at 0 every channel shows the canonical mark. */
export const loaderRunClock = (runMs: number): LoaderClock => ({
  loopMs: easeInClock(LOADER_BEAT_REST_MS, runMs),
  stemMs: easeInClock(LOADER_STEM_REST_MS, runMs),
  stemRate: easeInRate(LOADER_STEM_REST_MS, runMs),
  fusedUntilMs: LOADER_FUSE_MS,
  hiddenUntilMs: INTRO_HIDDEN_UNTIL_MS,
});

/** The canonical N2 mark in loader transforms: the intro's first frame, exactly. */
export const LOADER_REST_FRAME: LoaderFrame = {
  chevronX: 0,
  stemRecoilX: 0,
  divots: [
    { x: 40, y: -140 },
    { x: 0, y: -126 },
  ],
  notches: [
    { x: 0, y: 14 },
    { x: 34, y: -11.2 },
  ],
  units: [FUSED, HIDDEN, HIDDEN],
};

/**
 * Loader transforms `runMs` after the loader starts. Frame 0 is the canonical mark the native
 * splash shows; the loader then eases into the loop it joins at `LOADER_INTRO_MS`.
 */
export const sampleLoaderRunFrame = ({
  master,
  runMs,
}: {
  readonly master: MarkMaster;
  readonly runMs: number;
}): LoaderFrame =>
  runMs <= 0 ? LOADER_REST_FRAME : sampleLoaderClockFrame({ master, clock: loaderRunClock(runMs) });
