import { describe, expect, test } from "bun:test";
import type { AppStateStatus } from "react-native";
import {
  type AppStateSource,
  isUpdateCheckDue,
  planUpdateCheck,
  scheduleUpdateChecks,
  type UpdateCheckPlan,
  updateCheckIntervalMs,
} from "./update-check";

const minutes = (count: number) => count * 60 * 1000;

describe("update timing", () => {
  test("waits fifteen minutes between checks", () => {
    expect(updateCheckIntervalMs).toBe(minutes(15));
    expect(isUpdateCheckDue(0, minutes(15) - 1)).toBe(false);
    expect(isUpdateCheckDue(0, minutes(15))).toBe(true);
  });

  test("checks again when the clock moved back behind the last check", () => {
    expect(isUpdateCheckDue(minutes(30), minutes(10))).toBe(true);
  });
});

describe("planUpdateCheck", () => {
  test("enables OTA and native APK checks on direct Android release builds", () => {
    expect(
      planUpdateCheck({
        platform: "android",
        otaUpdatesEnabled: true,
        dev: false,
        installingPackageName: null,
      }),
    ).toEqual({ otaUpdate: true, nativeRelease: true });
  });

  test("skips native APK prompt when Obtainium or a store installed the app", () => {
    expect(
      planUpdateCheck({
        platform: "android",
        otaUpdatesEnabled: true,
        dev: false,
        installingPackageName: "dev.imranr.obtainium",
      }),
    ).toEqual({ otaUpdate: true, nativeRelease: false });
  });

  test("disables native APK checks on iOS and disables all checks on web or dev", () => {
    expect(
      planUpdateCheck({
        platform: "ios",
        otaUpdatesEnabled: true,
        dev: false,
        installingPackageName: null,
      }),
    ).toEqual({ otaUpdate: true, nativeRelease: false });
    expect(
      planUpdateCheck({
        platform: "web",
        otaUpdatesEnabled: true,
        dev: false,
        installingPackageName: null,
      }),
    ).toEqual({ otaUpdate: false, nativeRelease: false });
    expect(
      planUpdateCheck({
        platform: "android",
        otaUpdatesEnabled: true,
        dev: true,
        installingPackageName: null,
      }),
    ).toEqual({ otaUpdate: false, nativeRelease: false });
  });
});

const fakeAppState = () => {
  const listeners = new Set<(state: AppStateStatus) => void>();
  const appState: AppStateSource = {
    addEventListener: (_type, listener) => {
      listeners.add(listener);
      return { remove: () => listeners.delete(listener) };
    },
  };
  return {
    appState,
    emit: (state: AppStateStatus) => {
      for (const listener of listeners) listener(state);
    },
    listening: () => listeners.size,
  };
};

const schedule = (plan: UpdateCheckPlan = { otaUpdate: true, nativeRelease: true }) => {
  const source = fakeAppState();
  const clock = { now: 0 };
  const calls: UpdateCheckPlan[] = [];
  const stop = scheduleUpdateChecks({
    plan,
    appState: source.appState,
    now: () => clock.now,
    check: (checks) => {
      calls.push(checks);
    },
  });
  return { ...source, clock, calls, stop };
};

describe("scheduleUpdateChecks", () => {
  test("checks only for a newer native APK on boot (expo-updates already checked OTA ON_LOAD)", () => {
    expect(schedule({ otaUpdate: true, nativeRelease: true }).calls).toEqual([
      { otaUpdate: false, nativeRelease: true },
    ]);
    expect(schedule({ otaUpdate: true, nativeRelease: false }).calls).toEqual([]);
  });

  test("waits fifteen minutes after launch before running full checks on foreground return", () => {
    const s = schedule();
    s.clock.now = minutes(14);
    s.emit("active");
    expect(s.calls).toHaveLength(1);
    s.clock.now = minutes(15);
    s.emit("active");
    expect(s.calls).toEqual([
      { otaUpdate: false, nativeRelease: true },
      { otaUpdate: true, nativeRelease: true },
    ]);
    s.clock.now = minutes(20);
    s.emit("active");
    expect(s.calls).toHaveLength(2);
  });

  test("checks only when the app becomes active and stops cleanly", () => {
    const s = schedule();
    s.clock.now = minutes(60);
    s.emit("background");
    s.emit("inactive");
    expect(s.calls).toHaveLength(1);
    s.emit("active");
    expect(s.calls).toHaveLength(2);
    s.stop();
    expect(s.listening()).toBe(0);
    s.clock.now = minutes(120);
    s.emit("active");
    expect(s.calls).toHaveLength(2);
  });
});
