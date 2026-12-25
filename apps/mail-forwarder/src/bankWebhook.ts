/**
 * Signed internal webhook delivery for `bank.<token>@<domain>` inbound emails.
 *
 * Consumes the canonical `BankMailWebhookEnvelope`, UTF-8 body bounds, and HMAC-SHA256 `v1=`
 * signing helper from `@kvitbit/config-contract`, and maps transient failures (5xx, 408, 429,
 * network/timeout) to retryable errors while treating 2xx and permanent 4xx as terminal so SMTP
 * returns `250 OK` (anti-enumeration).
 */

import {
  BANK_MAIL_SIGNATURE_HEADER,
  BANK_MAIL_TIMESTAMP_HEADER,
  BankMailWebhookEnvelope,
  boundUtf8Body,
  MAX_BANK_BODY_BYTES,
  signBankWebhookBody,
} from "@kvitbit/config-contract";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as HttpBody from "effect/http/HttpBody";
import type * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Schema from "effect/Schema";
import type { DkimSignatureResult, SpfResult } from "./auth";
import { extractHeaderFromDomain } from "./auth";
import type { BankMailConfig } from "./config";
import type { ParsedEmail } from "./mime";

export { boundUtf8Body, MAX_BANK_BODY_BYTES, signBankWebhookBody };

export type BankMailWebhookPayload = BankMailWebhookEnvelope;

const DEFAULT_WEBHOOK_TIMEOUT = Duration.seconds(15);

const encodeWebhookJson = Schema.encodeEffect(Schema.fromJsonString(BankMailWebhookEnvelope));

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
      Effect.catch((error) =>
        Effect.logError("bank_mail_webhook_payload_encoding_failed", error).pipe(
          Effect.andThen(
            Effect.fail(
              BankWebhookTransientError.make({ status: 0, reason: "payload encoding failed" }),
            ),
          ),
        ),
      ),
    );
    const signature = yield* signBankWebhookBody({
      webhookSecret: bankMail.webhookSecret,
      timestampSec,
      rawBody,
    });

    const req = HttpClientRequest.post(bankMail.webhookUrl).pipe(
      HttpClientRequest.setHeader(BANK_MAIL_TIMESTAMP_HEADER, timestampSec),
      HttpClientRequest.setHeader(BANK_MAIL_SIGNATURE_HEADER, signature),
      HttpClientRequest.setBody(HttpBody.text(rawBody, "application/json")),
    );

    const responseOpt = yield* client.execute(req).pipe(
      Effect.mapError((error) =>
        BankWebhookTransientError.make({ status: 0, reason: error.reason._tag }),
      ),
      Effect.timeoutOption(timeout),
    );
    const response = yield* Effect.fromOption(responseOpt, () =>
      BankWebhookTransientError.make({ status: 408, reason: "timeout" }),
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
