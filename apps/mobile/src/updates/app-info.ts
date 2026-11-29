import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { NativeModules, Platform } from "react-native";

export interface AndroidAppInfo {
  readonly versionCode: string | null;
  readonly installingPackageName: string | null;
}

export interface AndroidAppInfoInput {
  readonly platform?: string;
  readonly nativeModule?: {
    readonly versionCode?: string | null;
    readonly installingPackageName?: string | null;
  } | null;
}

const RawAppInfo = Schema.Struct({
  versionCode: Schema.NullOr(Schema.String).pipe(Schema.optional),
  installingPackageName: Schema.NullOr(Schema.String).pipe(Schema.optional),
});

const decodeAppInfo = Schema.decodeUnknownOption(RawAppInfo);

/**
 * Reads the installed Android `versionCode` and installer package name exposed
 * by `KvitbitAppInfoModule` (`plugins/with-android-platform-modules.cjs`).
 * Returns `null` fields on non-Android platforms or builds without the module.
 */
export const readAndroidAppInfo = (input: AndroidAppInfoInput = {}): AndroidAppInfo => {
  const platform = input.platform ?? Platform.OS;
  if (platform !== "android") {
    return { versionCode: null, installingPackageName: null };
  }
  const rawModule =
    input.nativeModule === undefined ? NativeModules["KvitbitAppInfo"] : input.nativeModule;
  const parsed = decodeAppInfo(rawModule);
  if (Option.isNone(parsed)) {
    return { versionCode: null, installingPackageName: null };
  }
  return {
    versionCode: parsed.value.versionCode ?? null,
    installingPackageName: parsed.value.installingPackageName ?? null,
  };
};
