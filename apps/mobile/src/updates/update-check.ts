import * as Effect from "effect/Effect";
import * as Fn from "effect/Function";
import type * as HttpClient from "effect/http/HttpClient";
import type { AppStateStatus } from "react-native";
import { checkNativeRelease, type NativeReleaseCheck } from "./native-release";
import { findReadyUpdate, type OtaUpdateSource, type ReadyUpdate } from "./ota-update";
import { installedByUpdater } from "./updater-install";

/**
 * The app checks when it returns to the foreground at most once per interval
 * since launch or its last check, so switching apps back and forth doesn't
 * poll the update server.
 */
export const updateCheckIntervalMs = 15 * 60 * 1000;

export const isUpdateCheckDue: {
  (now: number): (lastCheckStartedAt: number) => boolean;
  (lastCheckStartedAt: number, now: number): boolean;
} = Fn.dual(
  2,
  (lastCheckStartedAt: number, now: number) =>
    now < lastCheckStartedAt || now - lastCheckStartedAt >= updateCheckIntervalMs,
);

export interface UpdateCheckPlan {
  readonly otaUpdate: boolean;
  readonly nativeRelease: boolean;
}

/**
 * Which checks apply. Web is served fresh by the server. Only Android installs
 * APKs, and an Android app installed by Obtainium or an app store leaves new
 * APKs to that updater. Debug/dev builds skip OTA checks because Metro serves JS.
 */
export const planUpdateCheck = ({
  platform,
  otaUpdatesEnabled,
  dev,
  installingPackageName,
}: {
  readonly platform: string;
  readonly otaUpdatesEnabled: boolean;
  readonly dev: boolean;
  readonly installingPackageName: string | null;
}): UpdateCheckPlan => ({
  otaUpdate: platform !== "web" && otaUpdatesEnabled && !dev,
  nativeRelease: platform === "android" && !dev && !installedByUpdater(installingPackageName),
});

/**
 * Runs the planned checks side by side and reports each result as soon as it
 * arrives, so a slow OTA download does not hold back a native APK offer.
 */
export const runUpdateCheck = ({
  plan,
  updates,
  installedBuildVersion,
  latestReleaseUrl,
  onReadyUpdate,
  onNativeRelease,
}: {
  readonly plan: UpdateCheckPlan;
  readonly updates: OtaUpdateSource;
  readonly installedBuildVersion: string | null;
  readonly latestReleaseUrl: string;
  readonly onReadyUpdate: (update: ReadyUpdate | undefined) => void;
  readonly onNativeRelease: (check: NativeReleaseCheck) => void;
}): Effect.Effect<void, never, HttpClient.HttpClient> =>
  Effect.all(
    [
      findReadyUpdate(updates).pipe(
        Effect.tap((update) => Effect.sync(() => onReadyUpdate(update))),
        Effect.when(Effect.succeed(plan.otaUpdate)),
      ),
      checkNativeRelease({ installedBuildVersion, latestReleaseUrl }).pipe(
        Effect.tap((check) => Effect.sync(() => onNativeRelease(check))),
        Effect.when(Effect.succeed(plan.nativeRelease)),
      ),
    ],
    { concurrency: "unbounded", discard: true },
  );

/** The part of React Native's `AppState` the schedule listens to. */
export interface AppStateSource {
  readonly addEventListener: (
    type: "change",
    listener: (state: AppStateStatus) => void,
  ) => { readonly remove: () => void };
}

/**
 * Runs the update checks one app session needs and returns the function that
 * stops them. Before launch, `expo-updates` already checked for a JS update or
 * rollback and started on it (`checkAutomatically: "ON_LOAD"` in `app.config.ts`),
 * so launch checks only for a newer APK, which `expo-updates` can't install.
 * Each return to the foreground once the interval has passed runs every planned
 * check, offering updates published while the app ran.
 */
export const scheduleUpdateChecks = ({
  plan,
  appState,
  now,
  check,
}: {
  readonly plan: UpdateCheckPlan;
  readonly appState: AppStateSource;
  readonly now: () => number;
  readonly check: (checks: UpdateCheckPlan) => void;
}): (() => void) => {
  let lastCheckStartedAt = now();
  if (plan.nativeRelease) {
    check({ otaUpdate: false, nativeRelease: true });
  }
  const subscription = appState.addEventListener("change", (state) => {
    const startedAt = now();
    if (state !== "active" || !isUpdateCheckDue(lastCheckStartedAt, startedAt)) return;
    lastCheckStartedAt = startedAt;
    check(plan);
  });
  return () => subscription.remove();
};
