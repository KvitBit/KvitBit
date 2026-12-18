import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Updates from "expo-updates";
import { useEffect, useEffectEvent, useRef, useState, useSyncExternalStore } from "react";
import { AppState, Platform } from "react-native";
import { apiOrigin } from "../config/env";
import {
  getUpgradeRequired,
  subscribeUpgradeRequired,
  type UpgradeRequired,
} from "../runtime/app-version";
import { checkMobileConfig } from "../runtime/public-api";
import { forkMobileEffect } from "../runtime/request-intent";
import { type ApkUpdater, readApkUpdater } from "./apk-updater";
import { readAndroidAppInfo } from "./app-info";
import {
  type NativeReleaseCheck,
  type NativeUpdateOffer,
  nextNativeUpdate,
} from "./native-release";
import { prepareOptionalApk, reportReleaseRequirement } from "./native-update";
import type { ReadyUpdate } from "./ota-update";
import {
  dismissUpdatePrompt,
  nextReadyUpdate,
  noUpdatePromptDismissals,
  selectUpdatePrompt,
} from "./update-prompt";
import { installedByUpdater } from "./updater-install";
import { useInstallActions } from "./use-install-actions";
import { startUpdateChecks } from "./use-update-prompt";

const dev = Reflect.get(globalThis, "__DEV__") === true;
const origin = apiOrigin();
const latestReleaseUrl = `${origin}/api/mobile/releases/latest`;
const serverRequirement = () => undefined;

function useReleaseChecks(versionCode: string | null, initialReadyUpdate: ReadyUpdate | undefined) {
  const [release, setRelease] = useState<NativeUpdateOffer>();
  const [readyUpdate, setReadyUpdate] = useState(initialReadyUpdate);
  useEffect(() => {
    setReadyUpdate((previous) => nextReadyUpdate(previous, initialReadyUpdate));
  }, [initialReadyUpdate]);

  useEffect(() => {
    const onRelease = (check: NativeReleaseCheck) => {
      reportReleaseRequirement({ check, installedBuildVersion: versionCode });
      setRelease((previous) => nextNativeUpdate(previous, check));
    };
    return startUpdateChecks({
      platform: Platform.OS,
      updates: Updates,
      dev,
      installedBuildVersion: versionCode,
      latestReleaseUrl,
      appState: AppState,
      now: Date.now,
      onReadyUpdate: (found) => setReadyUpdate((previous) => nextReadyUpdate(previous, found)),
      onNativeRelease: onRelease,
    });
  }, [versionCode]);

  return { release, readyUpdate, setRelease };
}

function useMobileConfigCheck() {
  useEffect(() => {
    if (dev || Platform.OS !== "android") return;
    const check = () => forkMobileEffect(checkMobileConfig(origin));
    check();
    const subscription = AppState.addEventListener("change", (status) => {
      if (status === "active") check();
    });
    return () => subscription.remove();
  }, []);
}

function useOptionalApk(updater: ApkUpdater | undefined, offer: NativeUpdateOffer | undefined) {
  const [prepared, setPrepared] = useState<NativeUpdateOffer>();
  useEffect(() => {
    if (offer === undefined) return;
    const fiber = forkMobileEffect(
      prepareOptionalApk(updater, offer, origin).pipe(
        Effect.tap((result) => Effect.sync(() => setPrepared(result))),
        Effect.catchCause((cause) => Effect.logDebug("APK preparation failed", cause)),
      ),
    );
    return () => {
      fiber.pipe(Fiber.interrupt, forkMobileEffect);
    };
  }, [updater, offer]);
  return prepared === offer ? prepared : undefined;
}

function useAutoRequiredJsUpdate({
  requirement,
  launchSettled,
  apply,
}: {
  readonly requirement: UpgradeRequired | undefined;
  readonly launchSettled: boolean;
  readonly apply: () => void;
}) {
  const attempted = useRef(false);
  const runApply = useEffectEvent(apply);

  useEffect(() => {
    if (requirement?.reason !== "js") {
      attempted.current = false;
      return;
    }
    if (!launchSettled || attempted.current) return;
    attempted.current = true;
    runApply();
  }, [requirement?.reason, launchSettled]);
}

export const useRequiredUpdate = () =>
  useSyncExternalStore(subscribeUpgradeRequired, getUpgradeRequired, serverRequirement);

export function useAppUpdate({
  initialReadyUpdate,
  requirement,
  launchSettled = true,
}: {
  readonly initialReadyUpdate: ReadyUpdate | undefined;
  readonly requirement: UpgradeRequired | undefined;
  readonly launchSettled?: boolean | undefined;
}) {
  const [{ updater, versionCode, managedBy }] = useState(() => {
    const info = readAndroidAppInfo();
    return {
      versionCode: info.versionCode,
      updater: readApkUpdater(),
      managedBy: installedByUpdater(info.installingPackageName) ? info.installingPackageName : null,
    };
  });
  useMobileConfigCheck();
  const { release, readyUpdate, setRelease } = useReleaseChecks(versionCode, initialReadyUpdate);
  const currentReadyUpdate = nextReadyUpdate(initialReadyUpdate, readyUpdate);
  const optionalApk = useOptionalApk(
    updater,
    managedBy === null && requirement === undefined ? release : undefined,
  );
  const [dismissals, setDismissals] = useState(noUpdatePromptDismissals);
  const prompt = selectUpdatePrompt({
    nativeUpdate: optionalApk,
    readyUpdate: currentReadyUpdate,
    runsEmbeddedUpdate: Updates.isEmbeddedLaunch,
    dismissals,
  });

  const actions = useInstallActions({
    updater,
    versionCode,
    managedBy,
    requirement,
    release,
    setRelease,
    origin,
    latestReleaseUrl,
  });
  useAutoRequiredJsUpdate({
    requirement,
    launchSettled,
    apply: () => actions.applyRequiredJs(currentReadyUpdate),
  });
  return {
    activity: actions.activity,
    prompt,
    accept: () => actions.accept(prompt, currentReadyUpdate),
    dismiss: () => {
      if (prompt === undefined) return;
      actions.clear();
      setDismissals((current) => dismissUpdatePrompt(current, prompt));
    },
    fallback:
      requirement?.reason === "native" && managedBy === null && actions.activity.kind !== "error"
        ? undefined
        : actions.fallback(prompt),
  };
}
