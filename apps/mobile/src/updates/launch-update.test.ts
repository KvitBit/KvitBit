import { describe, expect, test } from "bun:test";
import * as Effect from "effect/Effect";
import {
  type LaunchUpdatePhase,
  type LaunchUpdateSource,
  resolveLaunchGate,
  runLaunchUpdate,
  shouldCheckLaunchUpdate,
} from "./launch-update";
import type { ReadyUpdate } from "./ota-update";

const makeSource = (overrides: Partial<LaunchUpdateSource> = {}): LaunchUpdateSource => ({
  isEmbeddedLaunch: false,
  checkForUpdateAsync: () => Promise.resolve({ isAvailable: false, isRollBackToEmbedded: false }),
  fetchUpdateAsync: () => Promise.resolve({ isNew: false, isRollBackToEmbedded: false }),
  reloadAsync: () => Promise.resolve(),
  ...overrides,
});

describe("resolveLaunchGate", () => {
  const nativeRequirement = {
    _tag: "UpgradeRequired" as const,
    reason: "native" as const,
    minSupportedVersionCode: 20,
    minSupportedJsApiVersion: 1,
  };
  const jsRequirement = { ...nativeRequirement, reason: "js" as const };

  test("routes native requirements to required screen and JS requirements to updating until error", () => {
    expect(
      resolveLaunchGate({
        requirement: nativeRequirement,
        activityKind: "idle",
        launchPhase: "checking",
        restoring: true,
      }),
    ).toBe("required");
    expect(
      resolveLaunchGate({
        requirement: jsRequirement,
        activityKind: "idle",
        launchPhase: "checking",
        restoring: false,
      }),
    ).toBe("updating");
    expect(
      resolveLaunchGate({
        requirement: jsRequirement,
        activityKind: "working",
        launchPhase: "done",
        restoring: false,
      }),
    ).toBe("updating");
    expect(
      resolveLaunchGate({
        requirement: jsRequirement,
        activityKind: "error",
        launchPhase: "done",
        restoring: false,
      }),
    ).toBe("required");
  });

  test("routes normal launch phases to updating, checking, restoring, or ready", () => {
    expect(
      resolveLaunchGate({
        requirement: undefined,
        activityKind: "idle",
        launchPhase: "updating",
        restoring: true,
      }),
    ).toBe("updating");
    expect(
      resolveLaunchGate({
        requirement: undefined,
        activityKind: "idle",
        launchPhase: "checking",
        restoring: false,
      }),
    ).toBe("checking");
    expect(
      resolveLaunchGate({
        requirement: undefined,
        activityKind: "idle",
        launchPhase: "done",
        restoring: true,
      }),
    ).toBe("restoring");
    expect(
      resolveLaunchGate({
        requirement: undefined,
        activityKind: "idle",
        launchPhase: "done",
        restoring: false,
      }),
    ).toBe("ready");
  });
});

describe("shouldCheckLaunchUpdate", () => {
  test("runs on cold native release start only", () => {
    expect(
      shouldCheckLaunchUpdate({ platform: "android", otaUpdatesEnabled: true, restartCount: 0 }),
    ).toBe(true);
    expect(
      shouldCheckLaunchUpdate({ platform: "ios", otaUpdatesEnabled: true, restartCount: 0 }),
    ).toBe(true);
    expect(
      shouldCheckLaunchUpdate({ platform: "web", otaUpdatesEnabled: true, restartCount: 0 }),
    ).toBe(false);
    expect(
      shouldCheckLaunchUpdate({ platform: "android", otaUpdatesEnabled: false, restartCount: 0 }),
    ).toBe(false);
    expect(
      shouldCheckLaunchUpdate({ platform: "android", otaUpdatesEnabled: true, restartCount: 1 }),
    ).toBe(false);
  });
});

describe("runLaunchUpdate", () => {
  test("settles to done immediately when no update is available", async () => {
    const phases: LaunchUpdatePhase[] = [];
    const late: ReadyUpdate[] = [];
    await Effect.runPromise(
      runLaunchUpdate({
        updates: makeSource(),
        onPhase: (phase) => phases.push(phase),
        onLateReadyUpdate: (update) => late.push(update),
      }),
    );
    expect(phases).toEqual(["done"]);
    expect(late).toEqual([]);
  });

  test("switches to updating and reloads when a new update is fetched", async () => {
    const phases: LaunchUpdatePhase[] = [];
    const late: ReadyUpdate[] = [];
    let reloaded = false;
    await Effect.runPromise(
      runLaunchUpdate({
        updates: makeSource({
          checkForUpdateAsync: () =>
            Promise.resolve({ isAvailable: true, isRollBackToEmbedded: false }),
          fetchUpdateAsync: () =>
            Promise.resolve({
              isNew: true,
              isRollBackToEmbedded: false,
              manifest: { id: "upd-1" },
            }),
          reloadAsync: () => {
            reloaded = true;
            return Promise.resolve();
          },
        }),
        onPhase: (phase) => phases.push(phase),
        onLateReadyUpdate: (update) => late.push(update),
      }),
    );
    expect(phases).toEqual(["updating"]);
    expect(reloaded).toBe(true);
    expect(late).toEqual([]);
  });

  test("reports lateReadyUpdate and settles to done when reload fails", async () => {
    const phases: LaunchUpdatePhase[] = [];
    const late: ReadyUpdate[] = [];
    await Effect.runPromise(
      runLaunchUpdate({
        updates: makeSource({
          checkForUpdateAsync: () =>
            Promise.resolve({ isAvailable: true, isRollBackToEmbedded: false }),
          fetchUpdateAsync: () =>
            Promise.resolve({
              isNew: true,
              isRollBackToEmbedded: false,
              manifest: { id: "upd-2" },
            }),
          reloadAsync: () => Promise.reject(new Error("reload failed")),
        }),
        onPhase: (phase) => phases.push(phase),
        onLateReadyUpdate: (update) => late.push(update),
      }),
    );
    expect(phases).toEqual(["updating", "done"]);
    expect(late).toEqual([{ kind: "update", updateId: "upd-2" }]);
  });

  test("falls back to done on manifest check failure", async () => {
    const phases: LaunchUpdatePhase[] = [];
    await Effect.runPromise(
      runLaunchUpdate({
        updates: makeSource({
          checkForUpdateAsync: () => Promise.reject(new Error("offline")),
        }),
        onPhase: (phase) => phases.push(phase),
        onLateReadyUpdate: () => undefined,
      }),
    );
    expect(phases).toEqual(["done"]);
  });

  test("opens immediately on rollback when already running embedded bundle", async () => {
    const phases: LaunchUpdatePhase[] = [];
    let fetched = false;
    await Effect.runPromise(
      runLaunchUpdate({
        updates: makeSource({
          isEmbeddedLaunch: true,
          checkForUpdateAsync: () =>
            Promise.resolve({ isAvailable: false, isRollBackToEmbedded: true }),
          fetchUpdateAsync: () => {
            fetched = true;
            return Promise.resolve({ isNew: false, isRollBackToEmbedded: true });
          },
        }),
        onPhase: (phase) => phases.push(phase),
        onLateReadyUpdate: () => undefined,
      }),
    );
    expect(phases).toEqual(["done"]);
    expect(fetched).toBe(true);
  });

  test("finishes slow download in background and reports lateReadyUpdate", async () => {
    const phases: LaunchUpdatePhase[] = [];
    const late: ReadyUpdate[] = [];
    await Effect.runPromise(
      runLaunchUpdate({
        updates: makeSource({
          checkForUpdateAsync: () =>
            Promise.resolve({ isAvailable: true, isRollBackToEmbedded: false }),
          fetchUpdateAsync: () =>
            Effect.runPromise(
              Effect.sleep("25 millis").pipe(
                Effect.as({
                  isNew: true as const,
                  isRollBackToEmbedded: false as const,
                  manifest: { id: "upd-slow" },
                }),
              ),
            ),
        }),
        onPhase: (phase) => phases.push(phase),
        onLateReadyUpdate: (update) => late.push(update),
        downloadTimeoutMs: 5,
      }),
    );
    expect(phases).toEqual(["updating", "done"]);
    expect(late).toEqual([{ kind: "update", updateId: "upd-slow" }]);
  });
});
