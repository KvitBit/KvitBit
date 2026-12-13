import { expect, mock, test } from "bun:test";
import AsyncStorage from "@react-native-async-storage/async-storage";
import * as Effect from "effect/Effect";
import { BACKGROUND_CAPTURE_DRAIN_TASK } from "./background-drain";

const tasks = new Map<string, () => Promise<number>>();
const events: string[] = [];
mock.module("expo-task-manager", () => ({
  isTaskDefined: (name: string) => tasks.has(name),
  defineTask: (name: string, work: () => Promise<number>) => tasks.set(name, work),
}));
mock.module("expo-background-task", () => ({
  BackgroundTaskResult: { Success: 1, Failed: 2 },
}));
mock.module("../../local/sqlite.native", () => ({
  openNativeDatabase: () =>
    Effect.acquireRelease(
      Effect.sync(() => events.push("open")),
      () => Effect.sync(() => events.push("close")),
    ),
}));

test("the cold Expo task reopens sealed storage and releases it even when signed out", async () => {
  await import("./background-task-entry");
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
