import { spyOn } from "bun:test";

/**
 * Replaces `requestAnimationFrame` with a manual queue, so a test steps frame-paced
 * animations at chosen timestamps. Call `restore` when done.
 */
export const manualFrames = () => {
  let queue: FrameRequestCallback[] = [];
  let now = 0;
  const request = spyOn(globalThis, "requestAnimationFrame").mockImplementation((callback) => {
    queue = [...queue, callback];
    return queue.length;
  });
  const cancel = spyOn(globalThis, "cancelAnimationFrame").mockImplementation(() => {
    queue = [];
  });
  return {
    /** Runs the pending frame callbacks `count` times, `stepMs` apart. */
    step: (count: number, stepMs = 16) => {
      for (let i = 0; i < count; i++) {
        const due = queue;
        queue = [];
        now += stepMs;
        for (const callback of due) callback(now);
      }
    },
    pending: () => queue.length,
    restore: () => {
      request.mockRestore();
      cancel.mockRestore();
    },
  };
};
