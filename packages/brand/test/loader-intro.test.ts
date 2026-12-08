import { describe, expect, test } from "bun:test";
import * as Arr from "effect/Array";
import {
  LOADER_INTRO_MS,
  LOADER_REST_FRAME,
  LOADER_SETTLE_MS,
  type LoaderFrame,
  loaderLoopClock,
  loaderMasters,
  loaderRunClock,
  type MarkMaster,
  planLoaderSettleFrom,
  sampleLoaderClockFrame,
  sampleLoaderFrame,
  sampleLoaderRunFrame,
  sampleLoaderSettleFrame,
} from "../src/index";
import { differingPixels, pixelCentres, unitsCoverage } from "./loader-raster";

const masters: readonly MarkMaster[] = ["light", "dark"];

const channels = (frame: LoaderFrame): readonly number[] => [
  frame.chevronX,
  frame.stemRecoilX,
  ...Arr.flatMap(frame.divots, (p) => [p.x, p.y]),
  ...Arr.flatMap(frame.notches, (p) => [p.x, p.y]),
  ...Arr.flatMap(frame.units, (u) => [u.rideX, u.half1X, u.half2X]),
];

/** Whether a divot (mask rect) overlaps the stem rect, i.e. bites the stem's silhouette. */
const divotOnStem = (master: MarkMaster, frame: LoaderFrame): boolean => {
  const m = loaderMasters[master];
  return Arr.some(frame.divots, (d) => {
    const x = m.stemRight - 7 + d.x;
    const y = 92 + d.y;
    return x < m.stemRight && x + 28 > m.stemX && y < 224 && y + 44 > 32;
  });
};

const runTrace = (master: MarkMaster, untilMs: number): readonly LoaderFrame[] =>
  Arr.makeBy(untilMs + 1, (runMs) => sampleLoaderRunFrame({ master, runMs }));

// Largest visible move between 1ms frames. Units count only while they are visible, so the loop's
// own hidden resets (behind the chevron, past the fade) don't register.
const unitVisible = (master: MarkMaster, frame: LoaderFrame, index: number): boolean =>
  Arr.some(
    Arr.filter(pixelCentres, ([, y]) => y > 106 && y < 150),
    (point) => unitsCoverage({ master, frame, point, only: index }) > 0,
  );

const unitStep = (before: LoaderFrame, after: LoaderFrame, index: number): number => {
  const was = before.units[index];
  const now = after.units[index];
  if (was === undefined || now === undefined) return 0;
  return Math.max(
    Math.abs(now.rideX + now.half1X - (was.rideX + was.half1X)),
    Math.abs(now.rideX + now.half2X - (was.rideX + was.half2X)),
  );
};

/** Visible snaps between consecutive 1ms frames of `trace`, described for the failure message. */
const snaps = (
  master: MarkMaster,
  trace: readonly LoaderFrame[],
  limits: { readonly step: number; readonly unitStep: number },
): readonly string[] =>
  Arr.flatMap(Arr.zip(trace, trace.slice(1)), ([before, after], ms) => {
    const step = largestStep(before, after);
    // A unit may only jump (fused/hidden hold release, loop reset) while nobody sees it.
    const units = Arr.filter(
      [0, 1, 2],
      (index) =>
        unitStep(before, after, index) > limits.unitStep &&
        (unitVisible(master, before, index) || unitVisible(master, after, index)),
    );
    return [
      ...(step < limits.step ? [] : [`${master} ${ms}ms: step ${step}`]),
      ...Arr.map(units, (index) => `${master} ${ms}ms: unit ${index} jumps visibly`),
    ];
  });

const largestStep = (before: LoaderFrame, after: LoaderFrame): number =>
  Math.max(
    Math.abs(after.chevronX - before.chevronX),
    Math.abs(after.stemRecoilX - before.stemRecoilX),
    ...Arr.map(Arr.zip(before.notches, after.notches), ([a, b]) =>
      a.x === 0 && b.x === 0 && a.y < 130 ? Math.abs(b.y - a.y) : 0,
    ),
  );

describe("loader intro", () => {
  test("frame 0 is the static mark the native splash shows (sampled at every pixel centre)", () => {
    for (const master of masters) {
      const first = sampleLoaderRunFrame({ master, runMs: 0 });
      expect(first).toEqual(LOADER_REST_FRAME);
      expect(differingPixels({ master, frame: first })).toEqual([]);
    }
  });

  test("the plain loop's frame 0 is not the static mark (the jump this fixes)", () => {
    for (const master of masters) {
      expect(
        differingPixels({ master, frame: sampleLoaderFrame({ master, elapsedMs: 0 }) }).length,
      ).toBeGreaterThan(100);
    }
  });

  test("starts from rest: the first frames match the canonical transforms", () => {
    for (const master of masters) {
      const rest = channels(LOADER_REST_FRAME);
      const atClock = channels(sampleLoaderClockFrame({ master, clock: loaderRunClock(0) }));
      for (const [a, b] of Arr.zip(atClock, rest)) expect(a).toBeCloseTo(b, 9);
      const early = channels(sampleLoaderRunFrame({ master, runMs: 16 }));
      for (const [a, b] of Arr.zip(early, rest)) expect(Math.abs(a - b)).toBeLessThan(1);
    }
  });

  test("joins the plain loop at LOADER_INTRO_MS and stays on it", () => {
    expect(LOADER_INTRO_MS).toBeGreaterThan(0);
    expect(LOADER_INTRO_MS).toBeLessThan(1500);
    for (const master of masters) {
      for (const runMs of Arr.makeBy(300, (i) => LOADER_INTRO_MS + i * 17)) {
        const clock = loaderRunClock(runMs);
        expect(clock.stemMs).toBe(clock.loopMs);
        expect(clock.loopMs - runMs).toBeCloseTo(
          loaderRunClock(LOADER_INTRO_MS).loopMs - LOADER_INTRO_MS,
          9,
        );
        expect(sampleLoaderRunFrame({ master, runMs })).toEqual(
          sampleLoaderFrame({ master, elapsedMs: clock.loopMs }),
        );
      }
    }
  });

  test("the clock frame of a plain loop clock is the loop frame", () => {
    for (const elapsedMs of Arr.makeBy(228, (i) => i * 10 + 3)) {
      expect(sampleLoaderClockFrame({ master: "dark", clock: loaderLoopClock(elapsedMs) })).toEqual(
        sampleLoaderFrame({ master: "dark", elapsedMs }),
      );
    }
  });

  test("eases into the loop without snaps, and held units appear only while invisible", () => {
    for (const master of masters)
      expect(
        snaps(master, runTrace(master, LOADER_INTRO_MS + 50), { step: 2.5, unitStep: 1.5 }),
      ).toEqual([]);
  });

  test("beat and stem run locked once the beat ramp ends", () => {
    // The beat/unit clock ramps for 288.8ms; the stem's shorter ramp has ended by then.
    for (const runMs of Arr.makeBy(LOADER_INTRO_MS, (i) => 288.8 + i)) {
      const clock = loaderRunClock(runMs);
      expect(clock.stemMs).toBe(clock.loopMs);
      expect(clock.stemRate).toBe(1);
    }
    expect(loaderRunClock(200).stemMs).not.toBe(loaderRunClock(200).loopMs);
  });

  test("held units re-enter where they are invisible", () => {
    const { hiddenUntilMs, loopMs } = loaderRunClock(LOADER_INTRO_MS);
    for (const master of masters) {
      for (const index of [1, 2] as const) {
        // After the ramps the loop clock is runMs + (loopMs - LOADER_INTRO_MS).
        const reentryRunMs = hiddenUntilMs[index] - (loopMs - LOADER_INTRO_MS);
        for (const runMs of [reentryRunMs - 0.5, reentryRunMs + 0.5]) {
          const frame = sampleLoaderRunFrame({ master, runMs });
          const visible = Arr.some(
            pixelCentres,
            (point) => unitsCoverage({ master, frame, point, only: index }) > 0,
          );
          expect({ index, runMs, visible }).toEqual({ index, runMs, visible: false });
        }
      }
    }
  });

  test("an early settle eases the stem back to the rest it just left, clear of the divots", () => {
    // Returns while sinceRest + overshoot stays below the divot reaching the stem: runMs <= 70.
    for (const runMs of Arr.makeBy(70, (i) => i + 1)) {
      const plan = planLoaderSettleFrom({ master: "light", clock: loaderRunClock(runMs) });
      expect(plan.stemInMs).toBeLessThanOrEqual(0);
      expect(plan.stemStartMs + plan.stemInMs).toBeCloseTo(loaderRunClock(0).stemMs, 9);
      const bites = Arr.filter(
        Arr.makeBy(LOADER_SETTLE_MS + 1, (settleMs) => settleMs),
        (settleMs) => divotOnStem("light", sampleLoaderSettleFrame({ plan, settleMs })),
      );
      expect({ runMs, bites }).toEqual({ runMs, bites: [] });
    }
    // Past that, the settle carries on forward to the next rest.
    for (const runMs of [72, 98, 120]) {
      expect(
        planLoaderSettleFrom({ master: "light", clock: loaderRunClock(runMs) }).stemInMs,
      ).toBeGreaterThan(0);
    }
  });

  test("settling from any intro instant starts on the running frame and ends on the mark", () => {
    const ends: [MarkMaster, LoaderFrame][] = [];
    for (const master of masters) {
      for (const runMs of Arr.makeBy(Math.ceil(LOADER_INTRO_MS / 23) + 1, (i) => i * 23)) {
        const plan = planLoaderSettleFrom({ master, clock: loaderRunClock(runMs) });
        const start = sampleLoaderSettleFrame({ plan, settleMs: 0 });
        const running = channels(sampleLoaderClockFrame({ master, clock: loaderRunClock(runMs) }));
        for (const [a, b] of Arr.zip(channels(start), running)) expect(a).toBeCloseTo(b, 6);
        const trace = Arr.makeBy(LOADER_SETTLE_MS + 1, (settleMs) =>
          sampleLoaderSettleFrame({ plan, settleMs }),
        );
        // The settle's warp speeds the strike and the fuse push up (loader-settle.test bounds).
        expect(snaps(master, trace, { step: 6, unitStep: 4 })).toEqual([]);
        ends.push([master, sampleLoaderSettleFrame({ plan, settleMs: LOADER_SETTLE_MS })]);
      }
    }
    // Settle ends share a handful of distinct poses; rasterize each distinct one.
    const poseKey = ([master, frame]: readonly [MarkMaster, LoaderFrame]): string =>
      `${master}:${Arr.join(
        Arr.map(channels(frame), (v) => v.toFixed(6)),
        ",",
      )}`;
    const distinct = Arr.dedupeWith(ends, (a, b) => poseKey(a) === poseKey(b));
    expect(distinct.length).toBeLessThan(12);
    for (const [master, end] of distinct)
      expect(differingPixels({ master, frame: end })).toEqual([]);
  });
});
