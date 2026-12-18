import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Fn from "effect/Function";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";

/** Internal signed webhook route between `apps/mail-forwarder` and `apps/server` (ADR-0015). */
export const BANK_MAIL_INGEST_PATH = "/api/internal/bank-mail/ingest";
export const MAX_BANK_BODY_BYTES = 512 * 1024;
export const BANK_MAIL_SIGNATURE_PREFIX = "v1=";
export const BANK_MAIL_MAX_SKEW_SECONDS = 300;
export const BANK_MAIL_TIMESTAMP_HEADER = "X-Kvitbit-Timestamp";
export const BANK_MAIL_SIGNATURE_HEADER = "X-Kvitbit-Signature";

export const BankMailSpfStatusSchema = Schema.Literals([
  "pass",
  "fail",
  "softfail",
  "neutral",
  "none",
  "temperror",
  "permerror",
] as const);
export type BankMailSpfStatus = typeof BankMailSpfStatusSchema.Type;

export const BankMailDkimStatusSchema = Schema.Literals([
  "pass",
  "fail",
  "temperror",
  "permerror",
] as const);
export type BankMailDkimStatus = typeof BankMailDkimStatusSchema.Type;

export const BankMailDkimSignatureSchema = Schema.Struct({
  domain: Schema.String,
  selector: Schema.String,
  status: BankMailDkimStatusSchema,
  reason: Schema.optionalKey(Schema.String),
});
export type BankMailDkimSignature = typeof BankMailDkimSignatureSchema.Type;

/** Canonical v1 wire envelope for signed `bank.<token>@<domain>` webhook ingestion (ADR-0015). */
export const BankMailWebhookEnvelope = Schema.Struct({
  version: Schema.Literal(1),
  token: Schema.String,
  receivedAt: Schema.String,
  remoteIp: Schema.String,
  heloDomain: Schema.NullOr(Schema.String),
  mailFrom: Schema.String,
  messageId: Schema.NullOr(Schema.String),
  fromAddress: Schema.String,
  subject: Schema.String,
  date: Schema.NullOr(Schema.String),
  textBody: Schema.NullOr(Schema.String),
  htmlBody: Schema.NullOr(Schema.String),
  auth: Schema.Struct({
    spf: Schema.Struct({
      status: BankMailSpfStatusSchema,
      domain: Schema.String,
    }),
    dkim: Schema.Array(BankMailDkimSignatureSchema),
    headerFromDomain: Schema.NullOr(Schema.String),
  }),
});
export type BankMailWebhookEnvelope = typeof BankMailWebhookEnvelope.Type;

const encoder = new TextEncoder();
const decoder = new TextDecoder();

const toHex = (bytes: Uint8Array): string =>
  Arr.join(
    Arr.map(Array.from(bytes), (byte) => Str.padStart(2, "0")(byte.toString(16))),
    "",
  );

const boundUtf8BodyImpl = (
  value: string | undefined,
  maxBytes = MAX_BANK_BODY_BYTES,
): string | null => {
  if (value === undefined) return null;
  const bytes = encoder.encode(value);
  if (bytes.byteLength <= maxBytes) return value;
  // Walk back past UTF-8 continuation bytes (10xxxxxx) to land on a valid code point boundary.
  let end = maxBytes;
  while (end > 0 && ((bytes[end] ?? 0) & 0xc0) === 0x80) {
    end -= 1;
  }
  return decoder.decode(bytes.subarray(0, end));
};

/** Bounds a string to at most `maxBytes` UTF-8 bytes without splitting code points. */
export const boundUtf8Body: {
  (maxBytes?: number): (value: string | undefined) => string | null;
  (value: string | undefined, maxBytes?: number): string | null;
} = Fn.dual((args) => args[0] === undefined || Predicate.isString(args[0]), boundUtf8BodyImpl);

const computeBankWebhookHex = (
  webhookSecret: string,
  timestampSec: string,
  rawBody: string,
): Effect.Effect<string> =>
  Effect.gen(function* () {
    const key = yield* Effect.promise(() =>
      globalThis.crypto.subtle.importKey(
        "raw",
        encoder.encode(webhookSecret),
        { name: "HMAC", hash: "SHA-256" },
        false,
        ["sign"],
      ),
    );
    const mac = yield* Effect.promise(() =>
      globalThis.crypto.subtle.sign("HMAC", key, encoder.encode(`${timestampSec}.${rawBody}`)),
    );
    return toHex(new Uint8Array(mac));
  });

/** Signs a bank-mail webhook body as `v1=<hex(HMAC-SHA256(secret, "${timestampSec}.${rawBody}"))>`. */
export const signBankWebhookBody = (params: {
  readonly webhookSecret: string;
  readonly timestampSec: string;
  readonly rawBody: string;
}): Effect.Effect<string> =>
  Effect.map(
    computeBankWebhookHex(params.webhookSecret, params.timestampSec, params.rawBody),
    (hex) => `${BANK_MAIL_SIGNATURE_PREFIX}${hex}`,
  );

const DIGITS_RE = /^\d+$/;
const HEX_64_RE = /^[0-9a-f]{64}$/;

const constantTimeEqualHex = (a: string, b: string): boolean => {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    const ca = Option.getOrElse(Str.charCodeAt(i)(a), () => 0);
    const cb = Option.getOrElse(Str.charCodeAt(i)(b), () => 0);
    diff |= ca ^ cb;
  }
  return diff === 0;
};

/** Verifies a `v1=` bank-mail webhook HMAC signature and replay skew window in constant time. */
export const verifyBankWebhookSignature = (params: {
  readonly webhookSecret: string;
  readonly timestampSec: string | undefined;
  readonly signature: string | undefined;
  readonly rawBody: string;
  readonly nowSec: number;
  readonly maxSkewSeconds?: number;
}): Effect.Effect<boolean> => {
  const { webhookSecret, timestampSec, signature, rawBody, nowSec } = params;
  const maxSkew = params.maxSkewSeconds ?? BANK_MAIL_MAX_SKEW_SECONDS;
  if (timestampSec === undefined || signature === undefined || !DIGITS_RE.test(timestampSec)) {
    return Effect.succeed(false);
  }
  const ts = Number(timestampSec);
  if (!Number.isSafeInteger(ts) || Math.abs(nowSec - ts) > maxSkew) {
    return Effect.succeed(false);
  }
  if (!Str.startsWith(BANK_MAIL_SIGNATURE_PREFIX)(signature)) return Effect.succeed(false);
  const providedHex = Str.toLowerCase(Str.slice(BANK_MAIL_SIGNATURE_PREFIX.length)(signature));
  if (!HEX_64_RE.test(providedHex)) return Effect.succeed(false);
  return Effect.map(computeBankWebhookHex(webhookSecret, timestampSec, rawBody), (expectedHex) =>
    constantTimeEqualHex(providedHex, expectedHex),
  );
};
