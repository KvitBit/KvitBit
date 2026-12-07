import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Updates from "expo-updates";
import { useEffect, useState } from "react";
import { Platform } from "react-native";
import { forkMobileEffect } from "../runtime/request-intent";
import { type LaunchUpdatePhase, runLaunchUpdate, shouldCheckLaunchUpdate } from "./launch-update";
import type { ReadyUpdate } from "./ota-update";

export interface LaunchUpdateState {
  readonly phase: LaunchUpdatePhase;
  readonly settled: boolean;
  readonly lateReadyUpdate: ReadyUpdate | undefined;
}

/**
 * Runs the cold-start OTA update flow once per cold launch (`restartCount === 0`)
 * in native release builds. Keeps `phase` at `"checking"` while the manifest
 * request is in flight, switches to `"updating"` while downloading and reloading
 * into a new update, and settles on `"done"` otherwise. `settled` stays `false`
 * until the entire launch effect, including any background download, finishes.
 */
export function useLaunchUpdate({
  blocked = false,
  downloadTimeoutMs,
  enabled = Updates.isEnabled && Reflect.get(globalThis, "__DEV__") !== true,
}: {
  readonly blocked?: boolean;
  readonly downloadTimeoutMs?: number | undefined;
  readonly enabled?: boolean;
} = {}): LaunchUpdateState {
  const { restartCount } = Updates.useUpdates();
  const [checks] = useState<boolean>(() =>
    shouldCheckLaunchUpdate({
      platform: Platform.OS,
      otaUpdatesEnabled: enabled,
      restartCount,
    }),
  );
  const [phase, setPhase] = useState<LaunchUpdatePhase>(() => (checks ? "checking" : "done"));
  const [settled, setSettled] = useState<boolean>(() => !checks);
  const [lateReadyUpdate, setLateReadyUpdate] = useState<ReadyUpdate>();

  useEffect(() => {
    if (!checks || blocked === true) {
      setSettled(true);
      return;
    }
    setSettled(false);
    const fiber = forkMobileEffect(
      runLaunchUpdate({
        updates: Updates,
        onPhase: setPhase,
        onLateReadyUpdate: setLateReadyUpdate,
        downloadTimeoutMs,
      }).pipe(Effect.ensuring(Effect.sync(() => setSettled(true)))),
    );
    return () => {
      fiber.pipe(Fiber.interrupt, forkMobileEffect);
    };
  }, [checks, blocked, downloadTimeoutMs]);

  return { phase, settled, lateReadyUpdate };
}
