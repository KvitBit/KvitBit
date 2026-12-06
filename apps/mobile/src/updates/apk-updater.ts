import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { DeviceEventEmitter, NativeModules, Platform } from "react-native";
import { fromMobilePromise } from "../runtime/request-intent";
import type { NativeUpdateOffer } from "./native-release";

const method = Schema.instanceOf(globalThis.Function);
const decodeModule = Schema.decodeUnknownOption(
  Schema.Struct({
    isOnUnmeteredNetwork: method,
    getCachedApkPath: method,
    downloadAndVerifyApk: method,
    canRequestPackageInstalls: method,
    openInstallPermissionSettings: method,
    installApk: method,
    openInstallerApp: method,
  }),
);

const decodeProgress = Schema.decodeUnknownOption(
  Schema.Struct({ versionCode: Schema.Int, fraction: Schema.Finite }),
);

export function readApkUpdater() {
  if (Platform.OS !== "android") return;
  const raw: unknown = Reflect.get(NativeModules, "KvitbitApkUpdater");
  const decoded = decodeModule(raw);
  if (Option.isNone(decoded)) return;
  const native = decoded.value;
  const call = (name: keyof typeof native, args: readonly unknown[] = []) =>
    fromMobilePromise((): Promise<unknown> => Reflect.apply(native[name], raw, args));

  return {
    isOnUnmeteredNetwork: () =>
      call("isOnUnmeteredNetwork").pipe(Effect.flatMap(Schema.decodeUnknownEffect(Schema.Boolean))),
    cachedPath: (offer: NativeUpdateOffer) =>
      call("getCachedApkPath", apkDetails(offer)).pipe(
        Effect.flatMap(Schema.decodeUnknownEffect(Schema.NullOr(Schema.NonEmptyString))),
      ),
    download: (offer: NativeUpdateOffer, url: string, unmeteredOnly: boolean) =>
      call("downloadAndVerifyApk", [url, ...apkDetails(offer), unmeteredOnly]).pipe(
        Effect.flatMap(Schema.decodeUnknownEffect(Schema.NonEmptyString)),
      ),
    canInstall: () =>
      call("canRequestPackageInstalls").pipe(
        Effect.flatMap(Schema.decodeUnknownEffect(Schema.Boolean)),
      ),
    openPermissionSettings: () => call("openInstallPermissionSettings").pipe(Effect.asVoid),
    install: (path: string) => call("installApk", [path]).pipe(Effect.asVoid),
    openInstaller: (name: string | null, url: string | null) =>
      call("openInstallerApp", [name, url]).pipe(Effect.asVoid),
    listen: (versionCode: number, onProgress: (fraction: number) => void) =>
      DeviceEventEmitter.addListener("KvitbitApkDownloadProgress", (event) => {
        const progress = decodeProgress(event);
        if (Option.isSome(progress) && progress.value.versionCode === versionCode) {
          onProgress(Math.max(0, Math.min(1, progress.value.fraction)));
        }
      }),
  };
}

const apkDetails = (offer: NativeUpdateOffer) =>
  [offer.versionCode, offer.apkSha256, offer.sizeBytes] as const;

export type ApkUpdater = NonNullable<ReturnType<typeof readApkUpdater>>;
