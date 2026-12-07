import { describe, expect, test } from "bun:test";
import * as Arr from "effect/Array";
import * as Option from "effect/Option";
import {
  LOADER_RIDE_END_X,
  LOADER_SETTLE_MS,
  LOADER_UNIT_CYCLE_MS,
  type LoaderFrame,
  type MarkMaster,
  planLoaderSettle,
  sampleLoaderFrame,
  sampleLoaderSettleFrame,
} from "../src/index";

const masters: readonly MarkMaster[] = ["light", "dark"];
const starts = Arr.makeBy(LOADER_UNIT_CYCLE_MS / 10, (i) => i * 10 + 3);

const channels = (frame: LoaderFrame): readonly number[] => [
  frame.chevronX,
  frame.stemRecoilX,
  ...Arr.flatMap(frame.divots, (p) => [p.x, p.y]),
  ...Arr.flatMap(frame.notches, (p) => [p.x, p.y]),
  ...Arr.flatMap(frame.units, (u) => [u.rideX, u.half1X, u.half2X]),
];

const isFused = (unit: LoaderFrame["units"][number]): boolean =>
  unit.rideX === 0 && unit.half1X === 0 && unit.half2X === 0;

type Frame = LoaderFrame;
type Plan = ReturnType<typeof planLoaderSettle>;

const settleTrace = (plan: Plan): readonly Frame[] =>
  Arr.makeBy(LOADER_SETTLE_MS + 1, (settleMs) => sampleLoaderSettleFrame({ plan, settleMs }));

const steps = (trace: readonly Frame[]): readonly (readonly [Frame, Frame])[] =>
  Arr.zip(trace, trace.slice(1));

const olderUnitRegressions = (plan: Plan, trace: readonly Frame[]): number =>
  Arr.reduce(steps(trace), 0, (count, [before, after]) =>
    Arr.reduce([0, 1, 2], count, (n, index) => {
      if (index === plan.parkedUnit) return n;
      const was = before.units[index];
      const now = after.units[index];
      const regressed = now === undefined || was === undefined || now.rideX < was.rideX;
      return n + (regressed || now.half1X !== 0 || now.half2X !== 0 ? 1 : 0);
    }),
  );

const unparkedAfterFuse = (plan: Plan, trace: readonly Frame[]): number =>
  Arr.filter(trace, (frame, settleMs) => {
    const parked = frame.units[plan.parkedUnit];
    return settleMs >= plan.fuseSettleMs && (parked === undefined || !isFused(parked));
  }).length;

const visibleNotchY = (frame: Frame): number | undefined =>
  Arr.findFirst(frame.notches, (n) => n.x === 0).pipe(
    Option.map((n) => n.y),
    Option.getOrUndefined,
  );

// Hidden resets (a unit past the fade, a notch leaving the stem's bottom) are the loop's own jumps.
const rideStep = (before: Frame, after: Frame): number =>
  Arr.reduce([0, 1, 2], 0, (max, index) => {
    const was = before.units[index];
    const now = after.units[index];
    if (was === undefined || now === undefined || was.rideX > 141 || was.half1X < -21) return max;
    return Math.max(max, Math.abs(now.rideX - was.rideX));
  });

const notchStep = (before: Frame, after: Frame): number => {
  const was = visibleNotchY(before);
  const now = visibleNotchY(after);
  return was === undefined || now === undefined || was >= 130 ? 0 : Math.abs(now - was);
};

const maxSteps = (trace: readonly Frame[]) =>
  Arr.reduce(steps(trace), { chevron: 0, ride: 0, notch: 0 }, (acc, [before, after]) => ({
    chevron: Math.max(acc.chevron, Math.abs(after.chevronX - before.chevronX)),
    ride: Math.max(acc.ride, rideStep(before, after)),
    notch: Math.max(acc.notch, notchStep(before, after)),
  }));

describe("loader settle", () => {
  test("starts exactly on the running loop frame", () => {
    for (const master of masters) {
      for (const elapsedMs of starts) {
        const plan = planLoaderSettle({ master, elapsedMs });
        expect(channels(sampleLoaderSettleFrame({ plan, settleMs: 0 }))).toEqual(
          channels(sampleLoaderFrame({ master, elapsedMs })),
        );
      }
    }
  });

  test("ends on the canonical mark from any point of the 2280ms cycle", () => {
    for (const master of masters) {
      for (const elapsedMs of starts) {
        const plan = planLoaderSettle({ master, elapsedMs });
        const end = sampleLoaderSettleFrame({ plan, settleMs: LOADER_SETTLE_MS });
        expect(end.chevronX).toBe(0);
        expect(end.stemRecoilX).toBe(0);
        const onStem = Arr.filter(end.notches, (n) => n.x === 0);
        expect(onStem).toHaveLength(1);
        expect(onStem[0]?.y ?? 0).toBeCloseTo(14, 6);
        // Off-stem divots sit right of x=84 or above y=32 (rect y = 92 + translateY, height 44).
        for (const divot of end.divots) expect(divot.x > 0 || divot.y + 92 + 44 <= 32).toBe(true);
        expect(Arr.filter(end.units, isFused)).toHaveLength(1);
        expect(end.units[plan.parkedUnit]).toEqual({ rideX: 0, half1X: 0, half2X: 0 });
        expect(Arr.filter(end.units, (u) => u.rideX >= LOADER_RIDE_END_X)).toHaveLength(2);
      }
    }
  });

  test("parks the unit that fuses next and never wraps older units back", () => {
    for (const elapsedMs of starts) {
      const plan = planLoaderSettle({ master: "light", elapsedMs });
      const trace = settleTrace(plan);
      expect(plan.fuseSettleMs).toBeLessThanOrEqual(LOADER_SETTLE_MS);
      expect(olderUnitRegressions(plan, trace)).toBe(0);
      expect(unparkedAfterFuse(plan, trace)).toBe(0);
    }
  });

  test("moves visible parts without snaps", () => {
    for (const elapsedMs of starts) {
      const largest = maxSteps(settleTrace(planLoaderSettle({ master: "dark", elapsedMs })));
      // Chevron steps stay within the loop's own strike, sped up by the fuse warp.
      expect(largest.chevron).toBeLessThan(6);
      expect(largest.ride).toBeLessThan(1.5);
      expect(largest.notch).toBeLessThan(0.5);
    }
  });
});
