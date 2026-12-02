import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import type * as HttpClient from "effect/http/HttpClient";
import * as Linking from "expo-linking";
import * as Updates from "expo-updates";
import { type Dispatch, type SetStateAction, useEffect, useState } from "react";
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
  type UpdatePromptDismissals,
} from "./update-prompt";

/**
 * The update prompt to show, if any, with accept (reload or download APK) and
 * per-session dismiss actions.
 */
export function useUpdatePrompt(initialReadyUpdate?: ReadyUpdate | undefined): {
  readonly prompt: UpdatePrompt | undefined;
  readonly accept: () => void;
  readonly dismiss: () => void;
} {
  const [readyUpdate, setReadyUpdate] = useState<ReadyUpdate | undefined>(initialReadyUpdate);
  const [nativeUpdate, setNativeUpdate] = useState<NativeUpdateOffer>();
  const [dismissals, setDismissals] = useState(noUpdatePromptDismissals);

  useEffect(() => {
    if (initialReadyUpdate !== undefined) {
      setReadyUpdate((previous) => nextReadyUpdate(previous, initialReadyUpdate));
    }
  }, [initialReadyUpdate]);

  useEffect(() => startSessionUpdateChecks(setReadyUpdate, setNativeUpdate), []);

  const prompt = selectUpdatePrompt({
    nativeUpdate,
    readyUpdate,
    runsEmbeddedUpdate: Updates.isEmbeddedLaunch,
    dismissals,
  });

  return {
    prompt,
    accept: () => acceptUpdatePrompt(prompt),
    dismiss: () => dismissVisiblePrompt(prompt, setDismissals),
  };
}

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
  if (!plan.otaUpdate && !plan.nativeRelease) {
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

function startSessionUpdateChecks(
  setReadyUpdate: Dispatch<SetStateAction<ReadyUpdate | undefined>>,
  setNativeUpdate: Dispatch<SetStateAction<NativeUpdateOffer | undefined>>,
): () => void {
  const appInfo = readAndroidAppInfo({ platform: Platform.OS });
  return startUpdateChecks({
    platform: Platform.OS,
    updates: Updates,
    dev: Reflect.get(globalThis, "__DEV__") === true,
    installingPackageName: appInfo.installingPackageName,
    installedBuildVersion: appInfo.versionCode,
    latestReleaseUrl: `${apiOrigin()}/api/mobile/releases/latest`,
    appState: AppState,
    now: Date.now,
    onReadyUpdate: (found) => setReadyUpdate((previous) => nextReadyUpdate(previous, found)),
    onNativeRelease: (check) => setNativeUpdate((previous) => nextNativeUpdate(previous, check)),
  });
}

function acceptUpdatePrompt(prompt: UpdatePrompt | undefined): void {
  if (prompt === undefined) return;
  if (prompt.kind === "native-release") {
    const target = resolveApkUrl(apiOrigin(), prompt.apkUrl);
    runInBackground(fromMobilePromise(() => Linking.openURL(target)));
    return;
  }
  runInBackground(fromMobilePromise(() => Updates.reloadAsync()));
}

function dismissVisiblePrompt(
  prompt: UpdatePrompt | undefined,
  setDismissals: Dispatch<SetStateAction<UpdatePromptDismissals>>,
): void {
  if (prompt === undefined) return;
  setDismissals((current) => dismissUpdatePrompt(current, prompt));
}

// The one runtime edge for update work: it runs in the background and never
// reports a failure to the user.
function runInBackground<A, E>(
  effect: Effect.Effect<A, E, HttpClient.HttpClient>,
  httpClientLayer = FetchHttpClient.layer,
): void {
  forkMobileEffect(
    effect.pipe(
      Effect.catchCause((cause) => Effect.logWarning("Update work failed", cause)),
      // @effect-diagnostics-next-line strictEffectProvide:off
      Effect.provide(httpClientLayer),
    ),
  );
}

function resolveApkUrl(origin: string, apkUrl: string): string {
  return new URL(apkUrl, origin).href;
}
