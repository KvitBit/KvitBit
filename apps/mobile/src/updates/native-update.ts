import * as Effect from "effect/Effect";
import {
  JS_API_VERSION,
  reportUpgradeRequired,
  type UpgradeRequired,
} from "../runtime/app-version";
import type { ApkUpdater } from "./apk-updater";
import { type NativeReleaseCheck, type NativeUpdateOffer, readVersionCode } from "./native-release";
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
    yield* updater
      .download(offer, apkUrl({ offer, origin }), true)
      .pipe(
        Effect.catch((error) =>
          Effect.fail(error).pipe(Effect.when(updater.isOnUnmeteredNetwork())),
        ),
      );
  }
  return offer;
});

export const compatibleApk = ({
  requirement,
  offer,
}: {
  readonly requirement: UpgradeRequired;
  readonly offer: NativeUpdateOffer | undefined;
}) =>
  offer !== undefined && offer.versionCode >= requirement.minSupportedVersionCode
    ? offer
    : undefined;

export const installVerifiedApk = Effect.fn("installVerifiedApk")(function* ({
  updater,
  offer,
  origin,
  reportActivity,
  resume,
  offerStillEligible,
}: {
  readonly updater: ApkUpdater;
  readonly offer: NativeUpdateOffer;
  readonly origin: string;
  readonly reportActivity: (activity: UpdateActivity) => void;
  readonly resume: boolean;
  readonly offerStillEligible?: () => boolean;
}) {
  if (resume && !(yield* updater.canInstall())) return "denied";
  const cached = yield* updater.cachedPath(offer);
  const path = cached ?? (yield* downloadWithProgress(updater, offer, origin, reportActivity));
  const allowed = yield* updater.canInstall();
  if (offerStillEligible?.() === false) return "outdated";
  if (!allowed) {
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

export function reportReleaseRequirement({
  check,
  installedBuildVersion,
}: {
  readonly check: NativeReleaseCheck;
  readonly installedBuildVersion: string | null;
}) {
  if (check.kind === "unknown") return;
  const release = check.kind === "newer" ? check.offer : check.release;
  if (release === undefined) return;
  const requirement = releaseRequirement({ release, installedBuildVersion });
  if (requirement !== undefined) reportUpgradeRequired(requirement);
}
