import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import type * as HttpClient from "effect/http/HttpClient";
import * as Linking from "expo-linking";
import * as Updates from "expo-updates";
import { useEffect, useState } from "react";
import { AppState, Platform } from "react-native";
import { apiOrigin } from "../config/env";
import { forkMobileEffect, fromMobilePromise } from "../runtime/request-intent";
import { readAndroidAppInfo } from "./app-info";
import {
  type NativeReleaseCheck,
  type NativeUpdateOffer,
  nextNativeUpdate,
} from "./native-release";
import type { OtaUpdateSource, ReadyUpdate } from "./ota-update";
import {
  planUpdateCheck,
  runUpdateCheck,
  scheduleUpdateChecks,
  type UpdateCheckPlan,
} from "./update-check";
import {
  dismissUpdatePrompt,
  nextReadyUpdate,
  noUpdatePromptDismissals,
  selectUpdatePrompt,
  type UpdatePrompt,
} from "./update-prompt";

// The one runtime edge for update work: it runs in the background and never
// reports a failure to the user.
const runInBackground = <A, E>(
  effect: Effect.Effect<A, E, HttpClient.HttpClient>,
  httpClientLayer = FetchHttpClient.layer,
): void => {
  forkMobileEffect(
    effect.pipe(
      Effect.catchCause((cause) => Effect.logWarning("Update work failed", cause)),
      // @effect-diagnostics-next-line strictEffectProvide:off
      Effect.provide(httpClientLayer),
    ),
  );
};

const resolveApkUrl = (origin: string, apkUrl: string): string => new URL(apkUrl, origin).href;

/**
 * Starts the update checks this app session runs: a native APK release check
 * on launch, and both OTA and native release checks on each return to the
 * foreground once the interval has passed. Returns the function that stops
 * the checks.
 */
export const startUpdateChecks = ({
  platform,
  updates,
  dev,
  installingPackageName,
  installedBuildVersion,
  latestReleaseUrl,
  appState,
  now,
  onReadyUpdate,
  onNativeRelease,
  httpClientLayer,
}: {
  readonly platform: string;
  readonly updates: OtaUpdateSource & { readonly isEnabled: boolean };
  readonly dev: boolean;
  readonly installingPackageName: string | null;
  readonly installedBuildVersion: string | null;
  readonly latestReleaseUrl: string;
  readonly appState: Parameters<typeof scheduleUpdateChecks>[0]["appState"];
  readonly now: () => number;
  readonly onReadyUpdate: (found: ReadyUpdate | undefined) => void;
  readonly onNativeRelease: (check: NativeReleaseCheck) => void;
  readonly httpClientLayer?: typeof FetchHttpClient.layer;
}): (() => void) => {
  const plan = planUpdateCheck({
    platform,
    otaUpdatesEnabled: updates.isEnabled,
    dev,
    installingPackageName,
  });
  if (!(plan.otaUpdate || plan.nativeRelease)) {
    return () => undefined;
  }
  return scheduleUpdateChecks({
    plan,
    appState,
    now,
    check: (checks: UpdateCheckPlan) =>
      runInBackground(
        runUpdateCheck({
          plan: checks,
          updates,
          installedBuildVersion,
          latestReleaseUrl,
          onReadyUpdate,
          onNativeRelease,
        }),
        httpClientLayer,
      ),
  });
};

/**
 * The update prompt to show, if any, with accept (reload or download APK) and
 * per-session dismiss actions.
 */
export function useUpdatePrompt(): {
  readonly prompt: UpdatePrompt | undefined;
  readonly accept: () => void;
  readonly dismiss: () => void;
} {
  const [readyUpdate, setReadyUpdate] = useState<ReadyUpdate>();
  const [nativeUpdate, setNativeUpdate] = useState<NativeUpdateOffer>();
  const [dismissals, setDismissals] = useState(noUpdatePromptDismissals);

  useEffect(() => {
    const origin = apiOrigin();
    const appInfo = readAndroidAppInfo({ platform: Platform.OS });
    return startUpdateChecks({
      platform: Platform.OS,
      updates: Updates,
      dev: Reflect.get(globalThis, "__DEV__") === true,
      installingPackageName: appInfo.installingPackageName,
      installedBuildVersion: appInfo.versionCode,
      latestReleaseUrl: `${origin}/api/mobile/releases/latest`,
      appState: AppState,
      now: Date.now,
      onReadyUpdate: (found) => setReadyUpdate((previous) => nextReadyUpdate(previous, found)),
      onNativeRelease: (check) => setNativeUpdate((previous) => nextNativeUpdate(previous, check)),
    });
  }, []);

  const prompt = selectUpdatePrompt({
    nativeUpdate,
    readyUpdate,
    runsEmbeddedUpdate: Updates.isEmbeddedLaunch,
    dismissals,
  });

  return {
    prompt,
    accept: () => {
      if (prompt === undefined) return;
      if (prompt.kind === "native-release") {
        const target = resolveApkUrl(apiOrigin(), prompt.apkUrl);
        runInBackground(fromMobilePromise(() => Linking.openURL(target)));
        return;
      }
      runInBackground(fromMobilePromise(() => Updates.reloadAsync()));
    },
    dismiss: () => {
      if (prompt !== undefined) {
        setDismissals((current) => dismissUpdatePrompt(current, prompt));
      }
    },
  };
}
