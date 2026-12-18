/**
 * Signed internal webhook delivery for `bank.<token>@<domain>` inbound emails.
 *
 * Builds the deterministic v1 JSON payload matching `apps/server`'s `/api/internal/bank-mail/ingest`
 * wire contract, signs it with `HMAC-SHA256(secret, "${timestamp}.${rawBody}")`, and maps transient
 * failures (5xx, 408, 429, network/timeout) to retryable errors while treating 2xx and permanent
 * 4xx as terminal so SMTP returns `250 OK` (anti-enumeration).
 */

import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fn from "effect/Function";
import * as HttpBody from "effect/http/HttpBody";
import type * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import type { DkimSignatureResult, SpfResult } from "./auth";
import { extractHeaderFromDomain } from "./auth";
import type { BankMailConfig } from "./config";
import type { ParsedEmail } from "./mime";

export const MAX_BANK_BODY_BYTES = 512 * 1024;
const DEFAULT_WEBHOOK_TIMEOUT = Duration.seconds(15);

const SpfStatusSchema = Schema.Literals([
  "pass",
  "fail",
  "softfail",
  "neutral",
  "none",
  "temperror",
  "permerror",
] as const);

const DkimStatusSchema = Schema.Literals(["pass", "fail", "temperror", "permerror"] as const);

const DkimSignatureResultSchema = Schema.Struct({
  domain: Schema.String,
  selector: Schema.String,
  status: DkimStatusSchema,
  reason: Schema.optionalKey(Schema.String),
});

const BankMailWebhookPayloadSchema = Schema.Struct({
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
      status: SpfStatusSchema,
      domain: Schema.String,
    }),
    dkim: Schema.Array(DkimSignatureResultSchema),
    headerFromDomain: Schema.NullOr(Schema.String),
  }),
});

export type BankMailWebhookPayload = typeof BankMailWebhookPayloadSchema.Type;

const encodeWebhookJson = Schema.encodeEffect(Schema.fromJsonString(BankMailWebhookPayloadSchema));

export class BankWebhookTransientError extends Schema.TaggedError<
  BankWebhookTransientError,
  { readonly brand: unique symbol }
>()("BankWebhookTransientError", {
  status: Schema.Finite,
  reason: Schema.String,
}) {}

export interface BankWebhookOutcome {
  readonly status: number;
  readonly permanentClientError: boolean;
}

const boundUtf8BodyImpl = (
  value: string | undefined,
  maxBytes = MAX_BANK_BODY_BYTES,
): string | null => {
  if (value === undefined) return null;
  const buf = Buffer.from(value, "utf8");
  if (buf.byteLength <= maxBytes) return value;
  // Walk back past UTF-8 continuation bytes (10xxxxxx) to land on a valid code point boundary.
  let end = maxBytes;
  while (end > 0 && ((buf[end] ?? 0) & 0xc0) === 0x80) {
    end -= 1;
  }
  return buf.subarray(0, end).toString("utf8");
};

/** Bounds a string to at most `maxBytes` UTF-8 bytes without splitting code points. */
export const boundUtf8Body: {
  (maxBytes?: number): (value: string | undefined) => string | null;
  (value: string | undefined, maxBytes?: number): string | null;
} = Fn.dual((args) => args[0] === undefined || Predicate.isString(args[0]), boundUtf8BodyImpl);

const signBankWebhookBodyImpl = (
  rawBody: string,
  webhookSecret: string,
  timestampSec: string,
): Effect.Effect<string> =>
  Effect.gen(function* () {
    const encoder = new TextEncoder();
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
    return `v1=${Buffer.from(mac).toString("hex")}`;
  });

export const signBankWebhookBody = (params: {
  readonly webhookSecret: string;
  readonly timestampSec: string;
  readonly rawBody: string;
}): Effect.Effect<string> =>
  signBankWebhookBodyImpl(params.rawBody, params.webhookSecret, params.timestampSec);

export const buildBankMailWebhookPayload = (params: {
  readonly token: string;
  readonly receivedAtMs: number;
  readonly remoteIp: string;
  readonly helo: string;
  readonly mailFrom: string;
  readonly parsed: ParsedEmail;
  readonly spf: SpfResult;
  readonly dkim: ReadonlyArray<DkimSignatureResult>;
  readonly maxBodyBytes?: number;
}): BankMailWebhookPayload => {
  const limit = params.maxBodyBytes ?? MAX_BANK_BODY_BYTES;
  return {
    version: 1,
    token: params.token,
    receivedAt: DateTime.formatIso(DateTime.makeUnsafe(params.receivedAtMs)),
    remoteIp: params.remoteIp,
    heloDomain: params.helo.length > 0 ? params.helo : null,
    mailFrom: params.mailFrom,
    messageId: params.parsed.messageId ?? null,
    fromAddress: params.parsed.fromAddress ?? "",
    subject: params.parsed.subject,
    date: params.parsed.date ?? null,
    textBody: boundUtf8Body(params.parsed.text, limit),
    htmlBody: boundUtf8Body(params.parsed.html, limit),
    auth: {
      spf: { status: params.spf.status, domain: params.spf.domain },
      dkim: [...params.dkim],
      headerFromDomain: extractHeaderFromDomain(params.parsed.fromAddress),
    },
  };
};

const isTransientWebhookStatus = (status: number): boolean =>
  status >= 500 || status === 408 || status === 429;

export const postBankMailWebhook = (params: {
  readonly client: HttpClient.HttpClient;
  readonly bankMail: BankMailConfig;
  readonly payload: BankMailWebhookPayload;
  readonly timeout?: Duration.Input;
}): Effect.Effect<BankWebhookOutcome, BankWebhookTransientError> =>
  Effect.gen(function* () {
    const { client, bankMail, payload } = params;
    const timeout = params.timeout ?? DEFAULT_WEBHOOK_TIMEOUT;
    const nowMs = yield* Clock.currentTimeMillis;
    const timestampSec = String(Math.floor(nowMs / 1000));
    const rawBody = yield* encodeWebhookJson(payload).pipe(
      Effect.mapError(() =>
        BankWebhookTransientError.make({ status: 0, reason: "payload encoding failed" }),
      ),
    );
    const signature = yield* signBankWebhookBody({
      webhookSecret: bankMail.webhookSecret,
      timestampSec,
      rawBody,
    });

    const req = HttpClientRequest.post(bankMail.webhookUrl).pipe(
      HttpClientRequest.setHeader("X-Kvitbit-Timestamp", timestampSec),
      HttpClientRequest.setHeader("X-Kvitbit-Signature", signature),
      HttpClientRequest.setBody(HttpBody.text(rawBody, "application/json")),
    );

    const responseOpt = yield* client.execute(req).pipe(
      Effect.mapError((error) =>
        BankWebhookTransientError.make({ status: 0, reason: error.reason._tag }),
      ),
      Effect.timeoutOption(timeout),
    );
    const response = yield* Effect.fromOption(responseOpt).pipe(
      Effect.mapError(() => BankWebhookTransientError.make({ status: 408, reason: "timeout" })),
    );
    if (isTransientWebhookStatus(response.status)) {
      return yield* BankWebhookTransientError.make({
        status: response.status,
        reason: `Bank webhook HTTP ${response.status}`,
      });
    }
    return {
      status: response.status,
      permanentClientError: response.status >= 400 && response.status < 500,
    };
  }).pipe(Effect.withSpan("MailRelay.postBankMailWebhook"));
