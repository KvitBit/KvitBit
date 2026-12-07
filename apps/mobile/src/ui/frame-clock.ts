/** Longest step one frame may advance a brand animation (about two 60Hz frames). */
export const FRAME_CLOCK_MAX_STEP_MS = 34;
/**
 * A frame this short means the JS thread is free enough to start a beat-accurate animation.
 * It admits 30Hz displays (33ms frames) and rejects dropped-frame gaps.
 */
const STEADY_FRAME_MS = 40;

export interface FrameClockOptions {
  readonly durationMs: number;
  /** Called with progress 0..1 on every frame, ending with exactly 1. */
  readonly onFrame: (progress: number) => void;
  readonly onDone: () => void;
  /** Wait for this many consecutive steady frames (or `maxWaitMs`) before progress starts. */
  readonly steadyFrames?: number | undefined;
  readonly maxWaitMs?: number | undefined;
}

interface ClockState {
  elapsed: number;
  waited: number;
  steady: number;
  last: number | undefined;
  handle: number;
  stopped: boolean;
}

const frameStep = (state: ClockState, now: number): number => {
  const step = state.last === undefined ? 0 : Math.max(0, now - state.last);
  state.last = now;
  return step;
};

/** Counts steady frames until the start condition holds; returns whether progress may advance. */
const ready = (state: ClockState, options: FrameClockOptions, step: number): boolean => {
  const needed = options.steadyFrames ?? 0;
  if (state.steady >= needed) return true;
  state.waited += step;
  state.steady = step > 0 && step < STEADY_FRAME_MS ? state.steady + 1 : 0;
  return state.steady >= needed || state.waited >= (options.maxWaitMs ?? 0);
};

/**
 * Frame-paced progress clock on `requestAnimationFrame`. Each frame advances at most
 * `FRAME_CLOCK_MAX_STEP_MS`, so a busy JS thread (the app mounting underneath) slows the
 * animation down instead of skipping its beats. Returns a stop function.
 */
export const startFrameClock = (options: FrameClockOptions): (() => void) => {
  const state: ClockState = {
    elapsed: 0,
    waited: 0,
    steady: 0,
    last: undefined,
    handle: 0,
    stopped: false,
  };
  const tick = (now: number) => {
    if (state.stopped) return;
    const step = frameStep(state, now);
    if (ready(state, options, step)) {
      state.steady = Number.POSITIVE_INFINITY;
      state.elapsed = Math.min(
        options.durationMs,
        state.elapsed + Math.min(step, FRAME_CLOCK_MAX_STEP_MS),
      );
      options.onFrame(state.elapsed / options.durationMs);
      if (state.elapsed >= options.durationMs) {
        options.onDone();
        return;
      }
    }
    state.handle = requestAnimationFrame(tick);
  };
  state.handle = requestAnimationFrame(tick);
  return () => {
    state.stopped = true;
    cancelAnimationFrame(state.handle);
  };
};
