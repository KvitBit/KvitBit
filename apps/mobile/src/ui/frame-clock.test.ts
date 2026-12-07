import { describe, expect, test } from "bun:test";
import { ensureDom } from "../testing/client-root";
import { manualFrames } from "../testing/frame-driver";
import { FRAME_CLOCK_MAX_STEP_MS, startFrameClock } from "./frame-clock";

ensureDom();

const run = (options: { readonly steadyFrames?: number; readonly maxWaitMs?: number }) => {
  const frames = manualFrames();
  const progress: number[] = [];
  const done: string[] = [];
  const stop = startFrameClock({
    durationMs: 100,
    onFrame: (p) => progress.push(p),
    onDone: () => done.push("done"),
    ...options,
  });
  return { frames, progress, done, stop };
};

describe("startFrameClock", () => {
  test("never advances more than one capped step per frame, and ends on exactly 1", () => {
    const clock = run({});
    try {
      clock.frames.step(1, 16);
      clock.frames.step(1, 500);
      expect(clock.progress).toEqual([0, FRAME_CLOCK_MAX_STEP_MS / 100]);
      clock.frames.step(10, 16);
      expect(clock.progress.at(-1)).toBe(1);
      expect(clock.done).toEqual(["done"]);
      expect(clock.frames.pending()).toBe(0);
    } finally {
      clock.frames.restore();
    }
  });

  test("waits for steady frames before progress starts", () => {
    const clock = run({ steadyFrames: 2, maxWaitMs: 10_000 });
    try {
      clock.frames.step(1, 16);
      clock.frames.step(3, 80);
      expect(clock.progress).toEqual([]);
      clock.frames.step(2, 16);
      expect(clock.progress).toEqual([0.16]);
    } finally {
      clock.frames.restore();
    }
  });

  test("counts 30Hz frames as steady", () => {
    const clock = run({ steadyFrames: 3, maxWaitMs: 10_000 });
    try {
      clock.frames.step(4, 33);
      expect(clock.progress).toEqual([0.33]);
    } finally {
      clock.frames.restore();
    }
  });

  test("starts anyway once the wait budget runs out", () => {
    const clock = run({ steadyFrames: 3, maxWaitMs: 100 });
    try {
      clock.frames.step(4, 60);
      expect(clock.progress.length).toBeGreaterThan(0);
    } finally {
      clock.frames.restore();
    }
  });

  test("stop cancels the pending frame", () => {
    const clock = run({});
    clock.frames.step(1, 16);
    clock.stop();
    clock.frames.step(5, 16);
    try {
      expect(clock.progress).toEqual([0]);
      expect(clock.done).toEqual([]);
    } finally {
      clock.frames.restore();
    }
  });
});
