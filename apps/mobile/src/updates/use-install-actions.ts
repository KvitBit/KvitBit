import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import * as Linking from "expo-linking";
import * as Updates from "expo-updates";
import { useEffect, useEffectEvent, useRef } from "react";
import { AppState } from "react-native";
import { fromMobilePromise } from "../runtime/request-intent";
import type { ApkUpdater } from "./apk-updater";
import type { UpgradeRequired } from "./app-version";
import { checkNativeRelease, type NativeUpdateOffer, nextNativeUpdate } from "./native-release";
import { apkUrl, installVerifiedApk, requiredNativeAction } from "./native-update";
import { type ReadyUpdate, reloadIntoUpdate, reloadRequiredUpdate } from "./ota-update";
import type { UpdatePrompt } from "./update-prompt";
import { useUpdateAction } from "./use-update-action";

class NativeUpdateError extends Schema.TaggedError<
  NativeUpdateError,
  { readonly brand: unique symbol }
>()("NativeUpdateError", {
  reason: Schema.Literals(["release-unavailable", "permission-declined"]),
}) {}

interface InstallContext {
  readonly updater: ApkUpdater | undefined;
  readonly versionCode: string | null;
  readonly managedBy: string | null;
  readonly requirement: UpgradeRequired | undefined;
  readonly release: NativeUpdateOffer | undefined;
  readonly setRelease: (offer: NativeUpdateOffer) => void;
  readonly origin: string;
  readonly latestReleaseUrl: string;
}

export function useInstallActions(context: InstallContext) {
  const operation = useUpdateAction();
  const { activity, setActivity, run } = operation;
  const nativeInstall = useNativeInstall(context, operation);
  const { requirement } = context;
  return {
    activity,
    clear: () => setActivity({ kind: "idle" }),
    accept: (prompt: UpdatePrompt | undefined, ready: ReadyUpdate | undefined) => {
      if (requirement?.reason === "native")
        return run(installRequiredNative(context, requirement, nativeInstall));
      if (requirement?.reason === "js") return run(reloadRequiredUpdate(Updates, ready));
      if (prompt?.kind === "native-release") return run(nativeInstall(prompt));
      if (prompt !== undefined) run(reloadIntoUpdate(Updates));
    },
    fallback: (prompt: UpdatePrompt | undefined) => {
      const offer = fallbackOffer(context, prompt);
      return offer === undefined
        ? undefined
        : () => run(openBrowser(apkUrl({ offer, origin: context.origin })));
    },
  };
}

function useNativeInstall(
  { updater, origin, requirement }: InstallContext,
  { setActivity, run }: ReturnType<typeof useUpdateAction>,
) {
  const pending = useRef<NativeUpdateOffer | undefined>(undefined);
  const install = Effect.fnUntraced(function* (offer: NativeUpdateOffer, resume = false) {
    if (updater === undefined) {
      yield* openBrowser(apkUrl({ offer, origin }));
      return;
    }
    const result = yield* installVerifiedApk({
      updater,
      offer,
      origin,
      reportActivity: setActivity,
      resume,
    });
    if (result === "denied")
      return yield* NativeUpdateError.make({ reason: "permission-declined" });
    if (result === "permission") {
      pending.current = offer;
      setActivity({ kind: "permission" });
    }
  });

  const resumeOnForeground = useEffectEvent(() => {
    const offer = pending.current;
    pending.current = undefined;
    if (offer !== undefined && canResume(offer, requirement)) run(install(offer, true));
    else setActivity({ kind: "idle" });
  });

  useEffect(() => {
    const subscription = AppState.addEventListener("change", (status) => {
      if (status === "active" && pending.current !== undefined) resumeOnForeground();
    });
    return () => subscription.remove();
  }, []);
  return install;
}

const canResume = (offer: NativeUpdateOffer, requirement: UpgradeRequired | undefined) =>
  requirement?.reason !== "js" && offer.versionCode >= (requirement?.minSupportedVersionCode ?? 0);

const installRequiredNative = Effect.fn("installRequiredNative")(function* (
  context: InstallContext,
  required: UpgradeRequired,
  install: ReturnType<typeof useNativeInstall>,
) {
  const { updater, managedBy, origin } = context;
  const offer = yield* findRequiredRelease(context, required);
  const action = requiredNativeAction({
    requirement: required,
    offer,
    managingInstaller: managedBy,
  });
  if (action === undefined) return yield* NativeUpdateError.make({ reason: "release-unavailable" });
  if (action.kind === "install") return yield* install(action.offer);

  const directUrl = apkUrl({ offer: action.offer, origin });
  const url = Str.startsWith("dev.imranr.obtainium")(action.packageName ?? "")
    ? (action.offer.obtainiumUrl ?? directUrl)
    : directUrl;
  yield* updater === undefined ? openBrowser(url) : updater.openInstaller(action.packageName, url);
});

const findRequiredRelease = Effect.fnUntraced(function* (
  { release, versionCode, latestReleaseUrl, setRelease }: InstallContext,
  required: UpgradeRequired,
) {
  if (release !== undefined && release.versionCode >= required.minSupportedVersionCode)
    return release;
  const check = yield* checkNativeRelease({
    installedBuildVersion: versionCode,
    latestReleaseUrl,
  }).pipe(
    // @effect-diagnostics-next-line strictEffectProvide:off
    Effect.provide(FetchHttpClient.layer),
  );
  if (check.kind === "newer") setRelease(check.offer);
  return nextNativeUpdate(undefined, check);
});

function fallbackOffer({ requirement, release }: InstallContext, prompt: UpdatePrompt | undefined) {
  if (requirement?.reason === "native") {
    return release !== undefined && release.versionCode >= requirement.minSupportedVersionCode
      ? release
      : undefined;
  }
  return prompt?.kind === "native-release" ? prompt : undefined;
}

const openBrowser = (url: string) => fromMobilePromise(() => Linking.openURL(url));
