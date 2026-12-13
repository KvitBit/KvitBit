// Older Android runtimes require an APK update. JS updates can fall back to a newer APK.
export const MOBILE_MIN_SUPPORTED_VERSION_CODE = 1011;
export const MOBILE_MIN_SUPPORTED_JS_API_VERSION = 7;
export const APP_VERSION_HEADER = "x-kvitbit-app-version";

export const MOBILE_COMPATIBILITY_FLOOR = {
  minSupportedVersionCode: MOBILE_MIN_SUPPORTED_VERSION_CODE,
  minSupportedJsApiVersion: MOBILE_MIN_SUPPORTED_JS_API_VERSION,
} as const;

// A pre-GA breaking change requires a new reason and a committed floor bump.
export const API_COMPAT_MODE: "pre-ga" | "strict" = "pre-ga";
export const API_BREAKING_CHANGE_REASON =
  "Payment recording, cancellation, credit notes and Final Invoice issuance now return 412 when an optional If-Match revision is stale.";
