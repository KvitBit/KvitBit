// 1012 is 0.1.12, the oldest runtime with a JS API 9 OTA; older installs must install an APK.
export const MOBILE_MIN_SUPPORTED_VERSION_CODE = 1012;
export const MOBILE_MIN_SUPPORTED_JS_API_VERSION = 9;
export const APP_VERSION_HEADER = "x-kvitbit-app-version";

export const MOBILE_COMPATIBILITY_FLOOR = {
  minSupportedVersionCode: MOBILE_MIN_SUPPORTED_VERSION_CODE,
  minSupportedJsApiVersion: MOBILE_MIN_SUPPORTED_JS_API_VERSION,
} as const;

// A pre-GA breaking change requires a new reason and a committed floor bump.
export const API_COMPAT_MODE: "pre-ga" | "strict" = "pre-ga";
export const API_BREAKING_CHANGE_REASON =
  "Ontological remediation: native API error envelopes, widened Action/EntityKind/IssueCode/NotificationTopic/Document schemas, normalized local-first sync contracts, and closed domain DTO schemas.";
