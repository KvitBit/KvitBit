// 1011 is 0.1.11, the oldest runtime with a JS API 7 OTA; older installs must install an APK.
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
  "ADR-0016 widens Scope (notifications/webhooks), AlertTopic (9 business topics), and WebhookView (previousSecretExpiresAt); ADR-0015 widens EntityKind/IssueCode, NotificationTopic, SyncCollection, Expense, and Payment schemas.";
