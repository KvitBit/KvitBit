import { expect, test } from "bun:test";
import * as Effect from "effect/Effect";
import {
  installExpoBackgroundTaskStandIn,
  installExpoTaskManagerStandIn,
} from "../../testing/expo-modules-stand-in";
import { BACKGROUND_CAPTURE_DRAIN_TASK } from "./background-drain";
import type { CaptureBinding } from "./capture-binding";
import { captureStorage } from "./capture-storage";

const tasks = new Map<string, () => Promise<number>>();
const events: string[] = [];
installExpoTaskManagerStandIn({
  isTaskDefined: (name: string) => tasks.has(name),
  defineTask: (name: string, work: () => Promise<number>) => {
    tasks.set(name, work);
  },
});
installExpoBackgroundTaskStandIn({
  BackgroundTaskResult: { Success: 1, Failed: 2 },
});

const stubBinding: CaptureBinding = {
  storage: captureStorage,
  stamps: {
    getItem: () => Promise.resolve(null),
    setItem: () => Promise.resolve(),
    removeItem: () => Promise.resolve(),
  },
  transition: (work) => work(),
  retire: () => Promise.resolve(),
};

test("the cold Expo task opens SQLite storage and releases it even when signed out", async () => {
  const { registerCaptureTask } = await import("./register-capture-task");
  registerCaptureTask(
    Effect.acquireRelease(
      Effect.sync(() => {
        events.push("open");
        return { capture: stubBinding };
      }),
      () =>
        Effect.sync(() => {
          events.push("close");
        }),
    ),
  );
  const task = tasks.get(BACKGROUND_CAPTURE_DRAIN_TASK);
  if (task === undefined) throw new Error("Missing capture task");
  await task();
  expect(events).toEqual(["open", "close"]);
});
