/** HMAC-SHA256 webhook signatures (ADR-0011): `X-Kvitbit-Signature: sha256=<hex>` over `<timestamp>.<body>`. */
import {
  WEBHOOK_CONTENT_TYPE,
  WEBHOOK_HEADERS,
  WEBHOOK_SECRET_BYTES,
  WEBHOOK_SIGNATURE_PREFIX,
  WEBHOOK_USER_AGENT,
  webhookSignedMessage,
} from "@kvitbit/api-contract";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Base64Url from "effect/encoding/Base64Url";
import * as Str from "effect/String";
import { subtle, utf8 } from "../push/shared";

export const SIGNATURE_HEADER = WEBHOOK_HEADERS.signature;
export const TIMESTAMP_HEADER = WEBHOOK_HEADERS.timestamp;
export const EVENT_ID_HEADER = WEBHOOK_HEADERS.eventId;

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

/** The headers of one signed POST; `timestamp` is Unix seconds. */
export const signedHeaders = Effect.fn("signedHeaders")(function* (input: {
  readonly message: { readonly secret: string; readonly body: string; readonly eventId: string };
  readonly timestamp: string;
}) {
  const { message, timestamp } = input;
  const signature = yield* signWebhook({ secret: message.secret, timestamp, body: message.body });
  return {
    "content-type": WEBHOOK_CONTENT_TYPE,
    "user-agent": WEBHOOK_USER_AGENT,
    [EVENT_ID_HEADER]: message.eventId,
    [TIMESTAMP_HEADER]: timestamp,
    [SIGNATURE_HEADER]: `${WEBHOOK_SIGNATURE_PREFIX}${signature}`,
  };
});

/** A fresh 32-byte signing secret, base64url without padding. */
export const generateWebhookSecret: Effect.Effect<string> = Effect.sync(() =>
  Base64Url.encode(globalThis.crypto.getRandomValues(new Uint8Array(WEBHOOK_SECRET_BYTES))),
);
