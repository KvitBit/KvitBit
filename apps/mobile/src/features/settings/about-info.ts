import * as Effect from "effect/Effect";
import Constants from "expo-constants";
import * as Updates from "expo-updates";
import { Platform } from "react-native";
import { apiOrigin } from "../../config/env";
import { runMobileSync } from "../../runtime/request-intent";
import { type AndroidAppInfo, readAndroidAppInfo } from "../../updates/app-info";

export type UpdateLaunchKind = "embedded" | "ota";
export type BuildEnvironment = "development" | "production";

export interface AppAboutInfo {
  readonly appName: string;
  readonly version: string | null;
  readonly buildNumber: string | null;
  readonly platform: string;
  readonly packageId: string | null;
  readonly runtimeVersion: string | null;
  readonly updateKind: UpdateLaunchKind | null;
  readonly updateId: string | null;
  readonly updateCreatedAt: string | null;
  readonly installer: string | null;
  readonly apiOrigin: string;
  readonly environment: BuildEnvironment;
}

export interface CollectAboutDeps {
  readonly platformOs?: string;
  readonly platformVersion?: string | number | undefined;
  readonly isStandaloneWeb?: () => boolean;
  readonly expoConfig?: {
    readonly name?: string | undefined;
    readonly version?: string | undefined;
    readonly android?: {
      readonly package?: string | undefined;
      readonly versionCode?: number | undefined;
    };
    readonly ios?: {
      readonly bundleIdentifier?: string | undefined;
      readonly buildNumber?: string | undefined;
    };
  } | null;
  readonly androidAppInfo?: AndroidAppInfo;
  readonly updates?: {
    readonly isEnabled?: boolean | undefined;
    readonly isEmbeddedLaunch?: boolean | undefined;
    readonly runtimeVersion?: string | null | undefined;
    readonly updateId?: string | null | undefined;
    readonly createdAt?: Date | null | undefined;
  };
  readonly origin?: string;
  readonly isDev?: boolean;
}

const detectStandaloneWeb = (): boolean =>
  Effect.try({
    try: () => globalThis.matchMedia?.("(display-mode: standalone)").matches === true,
    catch: () => false,
  }).pipe(
    Effect.orElseSucceed(() => false),
    runMobileSync,
  );

const formatPlatform = (
  os: string,
  version: string | number | undefined,
  isStandaloneWeb: () => boolean,
): string => {
  if (os === "web") return isStandaloneWeb() ? "Web (PWA)" : "Web";
  const label = os === "android" ? "Android" : os === "ios" ? "iOS" : os;
  if (version === undefined || version === "") return label;
  return os === "android" ? `${label} (API ${version})` : `${label} ${version}`;
};

const resolveBuildNumber = (
  os: string,
  androidInfo: AndroidAppInfo,
  expoConfig: CollectAboutDeps["expoConfig"],
): string | null => {
  if (os === "android") {
    if (androidInfo.versionCode !== null) return androidInfo.versionCode;
    const code = expoConfig?.android?.versionCode;
    return code === undefined ? null : String(code);
  }
  if (os === "ios") return expoConfig?.ios?.buildNumber ?? null;
  return null;
};

const resolvePackageId = (
  os: string,
  expoConfig: CollectAboutDeps["expoConfig"],
): string | null => {
  if (os === "android") return expoConfig?.android?.package ?? null;
  if (os === "ios") return expoConfig?.ios?.bundleIdentifier ?? null;
  return null;
};

const resolveUpdateDate = (createdAt: Date | null | undefined): string | null => {
  if (!(createdAt instanceof Date) || Number.isNaN(createdAt.getTime())) return null;
  return createdAt.toISOString();
};

/** Collects app, build, platform, and OTA update diagnostics for Settings -> About. */
export const collectAppAboutInfo = (deps: CollectAboutDeps = {}): AppAboutInfo => {
  const os = deps.platformOs ?? Platform.OS;
  const version = deps.platformVersion ?? Platform.Version;
  const expoConfig = deps.expoConfig === undefined ? Constants.expoConfig : deps.expoConfig;
  const androidInfo = deps.androidAppInfo ?? readAndroidAppInfo({ platform: os });
  const updates = deps.updates ?? Updates;
  const isDev = deps.isDev ?? Reflect.get(globalThis, "__DEV__") === true;
  const updatesActive = updates.isEnabled === true;

  return {
    appName: expoConfig?.name ?? "Kvitbit",
    version: expoConfig?.version ?? null,
    buildNumber: resolveBuildNumber(os, androidInfo, expoConfig),
    platform: formatPlatform(os, version, deps.isStandaloneWeb ?? detectStandaloneWeb),
    packageId: resolvePackageId(os, expoConfig),
    runtimeVersion: updates.runtimeVersion ?? null,
    updateKind: updatesActive ? (updates.isEmbeddedLaunch === false ? "ota" : "embedded") : null,
    updateId: updates.updateId ?? null,
    updateCreatedAt: resolveUpdateDate(updates.createdAt),
    installer: androidInfo.installingPackageName,
    apiOrigin: deps.origin ?? apiOrigin(),
    environment: isDev ? "development" : "production",
  };
};
