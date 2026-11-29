import * as Arr from "effect/Array";
import * as Fn from "effect/Function";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";

export const FEEDBACK_LIMITS = {
  comment: 2_000,
  pins: 8,
  diagnostics: 20,
  selector: 1_000,
  domPath: 1_000,
  tag: 64,
  accessibleName: 300,
  role: 80,
  text: 500,
  style: 100,
  url: 2_048,
  locale: 64,
  theme: 64,
  screenshotMaxBytes: 2 * 1024 * 1024,
  screenshotMaxBase64: Math.ceil((2 * 1024 * 1024) / 3) * 4,
  screenshotMaxDimension: 4_096,
} as const;

const boundedString = (maxLength: number) => Schema.String.check(Schema.isMaxLength(maxLength));
const boundedNumber = (minimum: number, maximum: number) =>
  Schema.Number.check(Schema.isFinite(), Schema.isBetween({ minimum, maximum }));
const extent = boundedNumber(0, 10_000_000);
const coordinate = boundedNumber(-10_000_000, 10_000_000);
const style = boundedString(FEEDBACK_LIMITS.style);
const screenshotDimension = Schema.Int.check(
  Schema.isBetween({ minimum: 1, maximum: FEEDBACK_LIMITS.screenshotMaxDimension }),
);
const BASE64_PATTERN = /^[A-Za-z0-9+/]+={0,2}$/;

export const FeedbackScreenshotMimeType = Schema.Literals(["image/png", "image/webp"]);
export type FeedbackScreenshotMimeType = typeof FeedbackScreenshotMimeType.Type;

export const FeedbackScreenshot = Schema.Struct({
  mimeType: FeedbackScreenshotMimeType,
  dataBase64: Schema.String.check(
    Schema.isMinLength(1),
    Schema.isMaxLength(FEEDBACK_LIMITS.screenshotMaxBase64),
    Schema.isPattern(BASE64_PATTERN),
  ),
  width: screenshotDimension,
  height: screenshotDimension,
  rect: Schema.Struct({ x: coordinate, y: coordinate, width: extent, height: extent }),
});
export type FeedbackScreenshot = typeof FeedbackScreenshot.Type;

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] as const;
const RIFF_SIGNATURE = [0x52, 0x49, 0x46, 0x46] as const;
const WEBP_SIGNATURE = [0x57, 0x45, 0x42, 0x50] as const;

const matchesSignature = (bytes: Uint8Array, offset: number, expected: ReadonlyArray<number>) =>
  bytes.byteLength >= offset + expected.length &&
  Arr.every(expected, (byte, index) => bytes[offset + index] === byte);

/** Decodes a feedback screenshot's base64 payload and verifies its byte limit and image magic bytes. */
export const decodeFeedbackScreenshotBytes = (
  screenshot: Pick<FeedbackScreenshot, "mimeType" | "dataBase64">,
): Uint8Array | undefined => {
  if (
    screenshot.dataBase64.length === 0 ||
    screenshot.dataBase64.length > FEEDBACK_LIMITS.screenshotMaxBase64 ||
    screenshot.dataBase64.length % 4 !== 0 ||
    !BASE64_PATTERN.test(screenshot.dataBase64)
  ) {
    return undefined;
  }
  const binary = Result.try(() => globalThis.atob(screenshot.dataBase64));
  if (Result.isFailure(binary)) return undefined;
  const decoded = binary.success;
  if (decoded.length === 0 || decoded.length > FEEDBACK_LIMITS.screenshotMaxBytes) {
    return undefined;
  }
  const bytes = new Uint8Array(decoded.length);
  for (let index = 0; index < decoded.length; index++) {
    bytes[index] = Str.charCodeAt(index)(decoded).pipe(Option.getOrElse(() => 0));
  }
  const validHeader =
    screenshot.mimeType === "image/png"
      ? matchesSignature(bytes, 0, PNG_SIGNATURE)
      : matchesSignature(bytes, 0, RIFF_SIGNATURE) && matchesSignature(bytes, 8, WEBP_SIGNATURE);
  return validHeader ? bytes : undefined;
};

const hasFeedbackTarget = Schema.makeFilter<{
  readonly pins: ReadonlyArray<unknown>;
  readonly screenshot?: FeedbackScreenshot | undefined;
}>((submission) => submission.pins.length > 0 || submission.screenshot !== undefined, {
  expected: "at least one pin or a screenshot",
});

export const FeedbackSubmission = Schema.Struct({
  comment: boundedString(FEEDBACK_LIMITS.comment).check(Schema.isPattern(/[^\s\p{C}]/u)),
  pins: Schema.Array(
    Schema.Struct({
      selector: boundedString(FEEDBACK_LIMITS.selector),
      domPath: boundedString(FEEDBACK_LIMITS.domPath),
      tag: boundedString(FEEDBACK_LIMITS.tag),
      accessibleName: boundedString(FEEDBACK_LIMITS.accessibleName),
      role: boundedString(FEEDBACK_LIMITS.role),
      rect: Schema.Struct({ x: coordinate, y: coordinate, width: extent, height: extent }),
      text: boundedString(FEEDBACK_LIMITS.text),
      styles: Schema.Struct({
        display: style,
        position: style,
        color: style,
        backgroundColor: style,
        fontSize: style,
        fontWeight: style,
      }),
    }),
  ).check(Schema.isMaxLength(FEEDBACK_LIMITS.pins)),
  screenshot: Schema.optionalKey(FeedbackScreenshot),
  page: Schema.Struct({
    url: boundedString(FEEDBACK_LIMITS.url),
    locale: boundedString(FEEDBACK_LIMITS.locale),
    theme: boundedString(FEEDBACK_LIMITS.theme),
    viewport: Schema.Struct({ width: extent, height: extent }),
    dpr: boundedNumber(0, 64).check(Schema.isGreaterThan(0)),
  }),
  diagnostics: Schema.Array(
    Schema.Struct({
      kind: Schema.Literals(["warn", "error", "onerror", "unhandledrejection"]),
      timestamp: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 8_640_000_000_000_000 })),
    }),
  ).check(Schema.isMaxLength(FEEDBACK_LIMITS.diagnostics)),
}).pipe(Schema.check(hasFeedbackTarget));
export type FeedbackSubmission = typeof FeedbackSubmission.Type;

export const FeedbackIssue = Schema.Struct({
  issueNumber: Schema.Int.check(Schema.isGreaterThan(0)),
  issueUrl: Schema.String,
  title: Schema.String,
});
export type FeedbackIssue = typeof FeedbackIssue.Type;

const REDACTED_VALUE = "[redacted]";
const REDACTED_PATH = `/${REDACTED_VALUE}`;
const WORKSPACE_API_KEYS_PATH = /^\/w\/[^/]+\/settings\/(?:apikeys|api-keys)(?:\/|$)/;
const WORKSPACE_API_KEY = /kvb_[a-zA-Z\d-]{8,64}_[a-zA-Z\d_-]*/g;

/** Removes complete or truncated keys while retaining the public prefix shown in lists. */
export const redactFeedbackApiKeys = Str.replaceAll(WORKSPACE_API_KEY, REDACTED_VALUE);

const SENSITIVE_PATHS = [
  "/i",
  "/s",
  "/invite",
  "/auth",
  "/consent",
  "/oauth/consent",
  "/reset-password",
  "/check-email",
  "/api/v1/share",
  "/api/v1/invitations",
  "/api/auth/callback",
  "/api/auth/magic-link",
  "/api/auth/reset-password",
  "/api/auth/verify-email",
  "/api/auth/oauth2",
];

const REPEATED_SLASHES = /\/{2,}/g;
const APP_PREFIX = /^\/app(?=\/)/;

const feedbackRoutes = (path: string) => {
  const normalized = Fn.pipe(
    path,
    Str.replaceAll("\\", "/"),
    Str.replaceAll(REPEATED_SLASHES, "/"),
    Str.toLowerCase,
  );
  // The decode loop below can reveal dot segments that the first URL parse did not resolve.
  const canonical = new URL(`https://feedback.invalid${normalized}`).pathname;
  return Arr.map([normalized, canonical], Str.replace(APP_PREFIX, ""));
};

const sensitiveRoute = (route: string) =>
  WORKSPACE_API_KEYS_PATH.test(route) ||
  Arr.some(SENSITIVE_PATHS, (prefix) => route === prefix || Str.startsWith(`${prefix}/`)(route));

const EMBEDDED_URL =
  /(?:https?(?::|%(?:25)*3a)(?:\/|%(?:25)*2f){2}(?:\[[\da-f:.]+\])?|(?<![\w./%\\-])(?:\/|%(?:25)*2f))[^\s<>"'`()[\]{}]+/gi;
const PERCENT_BYTE = /%([\da-f]{2})/gi;
const HTTP_PREFIX = /^https?/i;
const HTTP_URL_PREFIX = /^https?:\/\//i;
const QUERY_OR_FRAGMENT = /[?#]/;
const PERCENT_ESCAPE = /%[\da-f]{2}/i;
const decodePath = (path: string) => Result.try(() => decodeURIComponent(path));

const replaceMatches = (
  value: string,
  pattern: RegExp,
  replacement: (match: RegExpMatchArray) => string,
): string => {
  let previousEnd = 0;
  let output = "";
  for (const match of Str.matchAll(pattern)(value)) {
    const [matched] = match;
    if (matched === undefined || match.index === undefined) continue;
    output += Str.slice(previousEnd, match.index)(value) + replacement(match);
    previousEnd = match.index + matched.length;
  }
  return output + Str.slice(previousEnd)(value);
};

// Decode bytes individually so a malformed escape cannot hide an encoded route.
const decodePercentBytes = (value: string) =>
  replaceMatches(value, PERCENT_BYTE, ([matched, byte]) =>
    byte === undefined ? (matched ?? "") : String.fromCharCode(Number.parseInt(byte, 16)),
  );

const hasSensitivePath = (value: string) => {
  let candidate = value;
  if (HTTP_PREFIX.test(candidate)) {
    // Decode the absolute URL's separators before URL parsing, which otherwise treats it as a path.
    for (let depth = 0; depth < 8 && !HTTP_URL_PREFIX.test(candidate); depth++) {
      candidate = decodePercentBytes(candidate);
    }
    if (!HTTP_URL_PREFIX.test(candidate)) return true;
  }

  const parsed = Result.try(() => new URL(candidate, "https://feedback.invalid"));
  if (Result.isFailure(parsed)) return false;

  let path = parsed.success.pathname;
  for (let depth = 0; depth < 8; depth++) {
    if (Arr.some(feedbackRoutes(path), sensitiveRoute)) return true;
    const decoded = decodePercentBytes(path);
    if (decoded === path) return false;
    path = decoded;
  }
  return true;
};

/** Removes embedded URLs on sensitive routes, including root-relative links. */
export const redactFeedbackUrls = (value: string) =>
  replaceMatches(value, EMBEDDED_URL, ([url = ""]) =>
    hasSensitivePath(url) ? REDACTED_VALUE : url,
  );

/** Removes URL credentials, query, fragment and paths that may contain access tokens. */
export const sanitizeFeedbackPageUrl = (value: string) => {
  const parsed = Result.try(() => new URL(value));
  if (Result.isFailure(parsed)) return;
  const url = parsed.success;
  if (url.protocol !== "https:" && url.protocol !== "http:") return;

  const redacted = { url: `${url.origin}${REDACTED_PATH}`, sensitive: true };
  if (redacted.url.length > FEEDBACK_LIMITS.url) return;
  const sanitized = `${url.origin}${url.pathname}`;
  if (sanitized.length > FEEDBACK_LIMITS.url) return redacted;
  let path = url.pathname;
  // Repeated encoding or ambiguous path delimiters must not disguise a sensitive route.
  for (let depth = 0; depth < 8; depth++) {
    if (
      QUERY_OR_FRAGMENT.test(path) ||
      Arr.some(
        feedbackRoutes(path),
        (route) =>
          route === REDACTED_PATH ||
          Str.startsWith(`${REDACTED_PATH}/`)(route) ||
          sensitiveRoute(route),
      ) ||
      redactFeedbackApiKeys(path) !== path
    )
      return redacted;
    if (!PERCENT_ESCAPE.test(path)) {
      return { url: sanitized, sensitive: false };
    }
    const decoded = decodePath(path);
    if (Result.isFailure(decoded)) return redacted;
    path = decoded.success;
  }
  return redacted;
};
