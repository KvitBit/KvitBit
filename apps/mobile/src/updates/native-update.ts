import * as Effect from "effect/Effect";
import type { ApkUpdater } from "./apk-updater";
import { JS_API_VERSION, type UpgradeRequired } from "./app-version";
import { type NativeUpdateOffer, readVersionCode } from "./native-release";
import type { UpdateActivity } from "./update-activity";

export const apkUrl = ({
  offer,
  origin,
}: {
  readonly offer: NativeUpdateOffer;
  readonly origin: string;
}) => new URL(offer.apkUrl, origin).href;

export const prepareOptionalApk = Effect.fn("prepareOptionalApk")(function* (
  updater: Pick<ApkUpdater, "cachedPath" | "isOnUnmeteredNetwork" | "download"> | undefined,
  offer: NativeUpdateOffer,
  origin: string,
) {
  if (updater === undefined) return offer;
  const cached = yield* updater.cachedPath(offer);
  if (cached === null && (yield* updater.isOnUnmeteredNetwork())) {
    yield* updater.download(offer, apkUrl({ offer, origin }), true);
  }
  return offer;
});

export type NativeUpdateAction =
  | { readonly kind: "install"; readonly offer: NativeUpdateOffer }
  | {
      readonly kind: "installer";
      readonly offer: NativeUpdateOffer;
      readonly packageName: string | null;
    };

export const requiredNativeAction = ({
  requirement,
  offer,
  managingInstaller,
}: {
  readonly requirement: UpgradeRequired;
  readonly offer: NativeUpdateOffer | undefined;
  readonly managingInstaller: string | null;
}): NativeUpdateAction | undefined => {
  if (offer === undefined || offer.versionCode < requirement.minSupportedVersionCode) return;
  return managingInstaller === null
    ? { kind: "install", offer }
    : { kind: "installer", offer, packageName: managingInstaller };
};

export const installVerifiedApk = Effect.fn("installVerifiedApk")(function* ({
  updater,
  offer,
  origin,
  reportActivity,
  resume,
}: {
  readonly updater: ApkUpdater;
  readonly offer: NativeUpdateOffer;
  readonly origin: string;
  readonly reportActivity: (activity: UpdateActivity) => void;
  readonly resume: boolean;
}) {
  if (resume && !(yield* updater.canInstall())) return "denied";
  const cached = yield* updater.cachedPath(offer);
  const path = cached ?? (yield* downloadWithProgress(updater, offer, origin, reportActivity));
  if (!(yield* updater.canInstall())) {
    yield* updater.openPermissionSettings();
    return "permission";
  }
  reportActivity({ kind: "working" });
  yield* updater.install(path);
  return "installed";
});

const downloadWithProgress = (
  updater: ApkUpdater,
  offer: NativeUpdateOffer,
  origin: string,
  reportActivity: (activity: UpdateActivity) => void,
) =>
  Effect.acquireUseRelease(
    Effect.sync(() => {
      reportActivity({ kind: "downloading", fraction: 0 });
      return updater.listen(offer.versionCode, (fraction) =>
        reportActivity({ kind: "downloading", fraction }),
      );
    }),
    () => updater.download(offer, apkUrl({ offer, origin }), false),
    (subscription) => Effect.sync(() => subscription.remove()),
  );

export const releaseRequirement = ({
  release,
  installedBuildVersion,
}: {
  readonly release: NativeUpdateOffer;
  readonly installedBuildVersion: string | null;
}): UpgradeRequired | undefined => {
  const installed = readVersionCode(installedBuildVersion);
  const minSupportedVersionCode = release.minSupportedVersionCode ?? 0;
  const minSupportedJsApiVersion = release.minSupportedJsApiVersion ?? 0;
  const reason = installed !== undefined && installed < minSupportedVersionCode ? "native" : "js";
  if (reason === "js" && JS_API_VERSION >= minSupportedJsApiVersion) return;
  return { _tag: "UpgradeRequired", minSupportedVersionCode, minSupportedJsApiVersion, reason };
};
