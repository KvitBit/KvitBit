import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import * as Linking from "expo-linking";
import * as Updates from "expo-updates";
import { useEffect, useEffectEvent, useRef } from "react";
import { AppState } from "react-native";
import {
  getUpgradeRequired,
  reportUpgradeRequired,
  type UpgradeRequired,
} from "../runtime/app-version";
import { fromMobilePromise } from "../runtime/request-intent";
import type { ApkUpdater } from "./apk-updater";
import {
  checkNativeRelease,
  type NativeReleaseCheck,
  type NativeUpdateOffer,
  nextNativeUpdate,
} from "./native-release";
import { apkUrl, compatibleApk, installVerifiedApk } from "./native-update";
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
  readonly latestApkCurrent: boolean;
  readonly onNativeRelease: (check: NativeReleaseCheck) => void;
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
    applyRequiredJs: (ready: ReadyUpdate | undefined) => {
      const current = getUpgradeRequired() ?? requirement;
      if (current?.reason === "js") return run(applyRequiredJs(context, current, ready));
    },
    accept: (prompt: UpdatePrompt | undefined, ready: ReadyUpdate | undefined) => {
      const current = getUpgradeRequired() ?? requirement;
      if (current?.reason === "native")
        return run(installRequiredNative(context, current, nativeInstall));
      if (current?.reason === "js") return run(applyRequiredJs(context, current, ready));
      if (prompt?.kind === "native-release") return run(nativeInstall(prompt));
      if (prompt !== undefined) run(reloadIntoUpdate(Updates));
    },
    fallback: (prompt: UpdatePrompt | undefined) => {
      const offer = fallbackOffer(context, prompt);
      if (offer !== undefined)
        return () =>
          run(openBrowser(eligibleBrowserUrl({ offer, origin: context.origin, requirement })));
      if (requirement === undefined || activity.kind !== "error") return;
      if (requirement.reason === "js" && context.latestApkCurrent) return;
      return () => run(openBrowser(new URL("/android", context.origin).href));
    },
  };
}

function useNativeInstall(
  { updater, origin, requirement }: InstallContext,
  { setActivity, run }: ReturnType<typeof useUpdateAction>,
) {
  const pending = useRef<NativeUpdateOffer | undefined>(undefined);

  const install = Effect.fnUntraced(function* (offer: NativeUpdateOffer, resume = false) {
    const offerStillEligible = () => canResume(offer, getUpgradeRequired() ?? requirement);
    if (!offerStillEligible())
      return yield* NativeUpdateError.make({ reason: "release-unavailable" });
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
      offerStillEligible,
    });
    if (result === "denied")
      return yield* NativeUpdateError.make({ reason: "permission-declined" });
    if (result === "outdated") {
      return yield* NativeUpdateError.make({ reason: "release-unavailable" });
    }
    if (result === "permission") {
      pending.current = offer;
      setActivity({ kind: "permission" });
    }
  });

  const resumeOnForeground = useEffectEvent(() => {
    const offer = pending.current;
    pending.current = undefined;
    if (offer !== undefined && canResume(offer, getUpgradeRequired() ?? requirement))
      run(install(offer, true));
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

/**
 * A JS requirement normally reloads into an OTA update. A native runtime change
 * publishes later updates only for the new runtime, so when no update reaches
 * this one, a newer APK raises the requirement to native and the screen offers
 * that install instead of a retry that cannot succeed.
 */
const applyRequiredJs = (
  context: InstallContext,
  required: UpgradeRequired,
  ready: ReadyUpdate | undefined,
) =>
  reloadRequiredUpdate(Updates, ready).pipe(
    Effect.catchTag("RequiredOtaUnavailable", (unavailable) =>
      findRequiredRelease(context, required).pipe(
        Effect.flatMap((offer) =>
          offer === undefined
            ? Effect.fail(unavailable)
            : Effect.sync(() =>
                reportUpgradeRequired({
                  ...(getUpgradeRequired() ?? required),
                  minSupportedVersionCode: offer.versionCode,
                  reason: "native",
                }),
              ),
        ),
      ),
    ),
  );

const installRequiredNative = Effect.fn("installRequiredNative")(function* (
  context: InstallContext,
  required: UpgradeRequired,
  install: ReturnType<typeof useNativeInstall>,
) {
  const { managedBy, release } = context;
  if (managedBy !== null) {
    const cached = compatibleApk({ requirement: required, offer: release });
    const compatible =
      cached ??
      compatibleApk({
        requirement: getUpgradeRequired() ?? required,
        offer: yield* findRequiredRelease(context, required),
      });
    return yield* openManagingInstaller(context, managedBy, compatible);
  }
  const offer = yield* findRequiredRelease(context, required);
  const compatible = compatibleApk({ requirement: getUpgradeRequired() ?? required, offer });
  if (compatible === undefined) {
    return yield* NativeUpdateError.make({ reason: "release-unavailable" });
  }
  yield* install(compatible);
});

const openManagingInstaller = Effect.fnUntraced(function* (
  { updater, origin }: InstallContext,
  packageName: string,
  offer: NativeUpdateOffer | undefined,
) {
  const url =
    offer === undefined
      ? new URL("/android", origin).href
      : installerFallbackUrl({ offer, origin, packageName });
  if (updater !== undefined) return yield* updater.openInstaller(packageName, url);
  return yield* openBrowser(url);
});

function installerFallbackUrl({
  offer,
  origin,
  packageName,
}: {
  readonly offer: NativeUpdateOffer;
  readonly origin: string;
  readonly packageName: string;
}) {
  if (Str.startsWith("dev.imranr.obtainium")(packageName) && offer.obtainiumUrl !== undefined) {
    return offer.obtainiumUrl;
  }
  return apkUrl({ offer, origin });
}

const findRequiredRelease = Effect.fnUntraced(function* (
  { release, versionCode, latestReleaseUrl, onNativeRelease }: InstallContext,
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
  onNativeRelease(check);
  return nextNativeUpdate(undefined, check);
});

function fallbackOffer({ requirement, release }: InstallContext, prompt: UpdatePrompt | undefined) {
  if (requirement?.reason === "native") {
    return compatibleApk({ requirement, offer: release });
  }
  return prompt?.kind === "native-release" ? prompt : undefined;
}

const openBrowser = (url: string) => fromMobilePromise(() => Linking.openURL(url));

function eligibleBrowserUrl({
  offer,
  origin,
  requirement,
}: {
  readonly offer: NativeUpdateOffer;
  readonly origin: string;
  readonly requirement: UpgradeRequired | undefined;
}) {
  return canResume(offer, getUpgradeRequired() ?? requirement)
    ? apkUrl({ offer, origin })
    : new URL("/android", origin).href;
}
