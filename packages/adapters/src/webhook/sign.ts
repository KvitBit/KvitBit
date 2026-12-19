/**
 * HMAC-SHA256 webhook signatures (ADR-0011, ADR-0016):
 * `X-Kvitbit-Signature: sha256=<current>` (or `sha256=<current>, sha256=<previous>` during a
 * secret rotation grace window) over `<timestamp>.<body>`.
 */
import {
  WEBHOOK_CONTENT_TYPE,
  WEBHOOK_HEADERS,
  WEBHOOK_SECRET_BYTES,
  WEBHOOK_SIGNATURE_MAX_CANDIDATES,
  WEBHOOK_SIGNATURE_PREFIX,
  WEBHOOK_TIMESTAMP_TOLERANCE_SECONDS,
  WEBHOOK_USER_AGENT,
  webhookSignedMessage,
} from "@kvitbit/api-contract";
import * as Arr from "effect/Array";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Base64Url from "effect/encoding/Base64Url";
import * as Str from "effect/String";
import { subtle, utf8 } from "../push/shared";

export const SIGNATURE_HEADER = WEBHOOK_HEADERS.signature;
export const TIMESTAMP_HEADER = WEBHOOK_HEADERS.timestamp;
export const EVENT_ID_HEADER = WEBHOOK_HEADERS.eventId;

const INTEGER_TIMESTAMP = /^\d+$/;

const toHex = (mac: ArrayBuffer): string =>
  Arr.join(
    Arr.map(Array.from(new Uint8Array(mac)), (b) => Str.padStart(2, "0")(b.toString(16))),
    "",
  );

export interface SignInput {
  readonly secret: string;
  readonly timestamp: string;
  readonly body: string;
}

/** Lowercase hex HMAC-SHA256 of `${timestamp}.${body}` keyed by the UTF-8 secret. */
export const signWebhook = Effect.fn("signWebhook")(function* (input: SignInput) {
  const key = yield* subtle((c) =>
    c.importKey("raw", utf8(input.secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]),
  );
  const mac = yield* subtle((c) => c.sign("HMAC", key, utf8(webhookSignedMessage(input))));
  return toHex(mac);
});

/** The headers of one signed POST; `timestamp` is Unix seconds. Emits two signatures during rotation. */
export const signedHeaders = Effect.fn("signedHeaders")(function* (input: {
  readonly message: {
    readonly secret: string;
    readonly previousSecret?: string | undefined;
    readonly body: string;
    readonly eventId: string;
  };
  readonly timestamp: string;
}) {
  const { message, timestamp } = input;
  const current = yield* signWebhook({ secret: message.secret, timestamp, body: message.body });
  const signature =
    message.previousSecret !== undefined
      ? `${WEBHOOK_SIGNATURE_PREFIX}${current}, ${WEBHOOK_SIGNATURE_PREFIX}${yield* signWebhook({
          secret: message.previousSecret,
          timestamp,
          body: message.body,
        })}`
      : `${WEBHOOK_SIGNATURE_PREFIX}${current}`;
  return {
    "content-type": WEBHOOK_CONTENT_TYPE,
    "user-agent": WEBHOOK_USER_AGENT,
    [EVENT_ID_HEADER]: message.eventId,
    [TIMESTAMP_HEADER]: timestamp,
    [SIGNATURE_HEADER]: signature,
  };
});

export interface VerifyWebhookInput {
  readonly rawBody: string;
  readonly headers: Readonly<Record<string, string | undefined>>;
  readonly secret: string;
  /** Override current Unix time in milliseconds (defaults to `Clock.currentTimeMillis`). */
  readonly nowMs?: number | undefined;
  /** Maximum clock skew / replay age in seconds (defaults to 300). */
  readonly toleranceSeconds?: number | undefined;
}

const parseSignatureCandidates = (
  header: string | undefined,
): ReadonlyArray<string> | undefined => {
  if (header === undefined || header.length === 0) return undefined;
  const candidates = Arr.filter(
    Arr.map(Str.split(header, ","), Str.trim),
    (part) => part.length > 0,
  );
  if (candidates.length === 0 || candidates.length > WEBHOOK_SIGNATURE_MAX_CANDIDATES) {
    return undefined;
  }
  return candidates;
};

const isFreshTimestamp = (
  timestamp: string | undefined,
  nowMs: number,
  toleranceSeconds: number,
): timestamp is string => {
  if (timestamp === undefined || !INTEGER_TIMESTAMP.test(timestamp)) return false;
  const age = Math.abs(nowMs / 1000 - Number(timestamp));
  return age <= toleranceSeconds;
};

const constantTimeEqualBytes = (actual: Uint8Array, expected: Uint8Array): boolean => {
  if (actual.length !== expected.length) return false;
  let diff = 0;
  for (let i = 0; i < actual.length; i++) {
    diff |= (actual[i] ?? 0) ^ (expected[i] ?? 0);
  }
  return diff === 0;
};

const matchesAnyCandidate = (candidates: ReadonlyArray<string>, expected: Uint8Array): boolean => {
  let matched = false;
  for (const candidate of candidates) {
    if (constantTimeEqualBytes(utf8(candidate), expected)) {
      matched = true;
    }
  }
  return matched;
};

/**
 * Verifies a signed Kvitbit webhook request against `secret`, supporting comma-separated
 * dual signatures during secret rotation without short-circuiting candidate comparisons.
 */
export const verifyWebhookSignature = Effect.fn("verifyWebhookSignature")(function* (
  input: VerifyWebhookInput,
) {
  const nowMs = input.nowMs ?? (yield* Clock.currentTimeMillis);
  const tolerance = input.toleranceSeconds ?? WEBHOOK_TIMESTAMP_TOLERANCE_SECONDS;
  const timestamp = input.headers[TIMESTAMP_HEADER];
  if (!isFreshTimestamp(timestamp, nowMs, tolerance)) return false;
  const candidates = parseSignatureCandidates(input.headers[SIGNATURE_HEADER]);
  if (candidates === undefined) return false;
  const digest = yield* signWebhook({
    secret: input.secret,
    timestamp,
    body: input.rawBody,
  });
  const expected = utf8(`${WEBHOOK_SIGNATURE_PREFIX}${digest}`);
  return matchesAnyCandidate(candidates, expected);
});

/** A fresh 32-byte signing secret, base64url without padding. */
export const generateWebhookSecret: Effect.Effect<string> = Effect.sync(() =>
  Base64Url.encode(globalThis.crypto.getRandomValues(new Uint8Array(WEBHOOK_SECRET_BYTES))),
);
