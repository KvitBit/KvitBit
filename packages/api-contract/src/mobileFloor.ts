export const MOBILE_MIN_SUPPORTED_VERSION_CODE = 1;
export const MOBILE_MIN_SUPPORTED_JS_API_VERSION = 3;
export const APP_VERSION_HEADER = "x-kvitbit-app-version";

export const MOBILE_COMPATIBILITY_FLOOR = {
  minSupportedVersionCode: MOBILE_MIN_SUPPORTED_VERSION_CODE,
  minSupportedJsApiVersion: MOBILE_MIN_SUPPORTED_JS_API_VERSION,
} as const;

// A pre-GA breaking change requires a new reason and a committed floor bump.
export const API_COMPAT_MODE: "pre-ga" | "strict" = "pre-ga";
export const API_BREAKING_CHANGE_REASON =
  "HTTP API errors and recurring schedules can now report the schedule.contact_email_required issue code.";
