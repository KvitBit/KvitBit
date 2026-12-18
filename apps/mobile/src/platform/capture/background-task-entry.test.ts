import { expect, test } from "bun:test";
import AsyncStorage from "@react-native-async-storage/async-storage";
import * as Effect from "effect/Effect";
import {
  installExpoBackgroundTaskStandIn,
  installExpoTaskManagerStandIn,
} from "../../testing/expo-modules-stand-in";
import { BACKGROUND_CAPTURE_DRAIN_TASK } from "./background-drain";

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
test("the cold Expo task reopens sealed storage and releases it even when signed out", async () => {
  const { registerCaptureTask } = await import("./register-capture-task");
  registerCaptureTask(
    Effect.acquireRelease(
      Effect.sync(() => events.push("open")),
      () => Effect.sync(() => events.push("close")),
    ),
  );
  const task = tasks.get(BACKGROUND_CAPTURE_DRAIN_TASK);
  if (task === undefined) throw new Error("Missing capture task");
  const marker = "kvitbit-native:sqlite-import";
  const before = await AsyncStorage.getItem(marker);
  try {
    await AsyncStorage.removeItem(marker);
    await task();
    expect(events).toEqual([]);
    await AsyncStorage.setItem(marker, "sealed");
    await task();
    expect(events).toEqual(["open", "close"]);
  } finally {
    if (before === null) await AsyncStorage.removeItem(marker);
    else await AsyncStorage.setItem(marker, before);
  }
});
