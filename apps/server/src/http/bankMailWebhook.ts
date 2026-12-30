/**
 * Internal HMAC-SHA256-signed Bank Mail ingestion webhook (`/api/internal/bank-mail/ingest`,
 * ADR-0015). Mounted directly on `HttpRouter` outside the public `Api` so it never appears in
 * OpenAPI or auto-generated MCP tools.
 */

import { BankMailWebhookEnvelope, BankMovements } from "@kvitbit/domain/contract";
import { CryptoHasher } from "bun";
import * as ByteSize from "effect/ByteSize";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as HttpIncomingMessage from "effect/http/HttpIncomingMessage";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import { failureChain } from "../logging/failure";
import { HttpConfig } from "./config";

export const BANK_MAIL_INGEST_PATH = "/api/internal/bank-mail/ingest";
const MAX_BODY_BYTES = 2 * 1024 * 1024;
const MAX_SKEW_SECONDS = 300;
const SIG_PREFIX = "v1=";

const decodeEnvelope = Schema.decodeUnknownEffect(Schema.fromJsonString(BankMailWebhookEnvelope));

const unauthorized = HttpServerResponse.empty({
  status: 401,
  headers: { "cache-control": "no-store" },
});
const notConfigured = HttpServerResponse.empty({
  status: 503,
  headers: { "cache-control": "no-store" },
});
const badRequest = HttpServerResponse.empty({
  status: 400,
  headers: { "cache-control": "no-store" },
});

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

const verifyHmacSignature = (
  secret: string,
  timestampRaw: string | undefined,
  signatureRaw: string | undefined,
  rawBody: string,
  nowSec: number,
): boolean => {
  if (timestampRaw === undefined || signatureRaw === undefined) return false;
  if (!DIGITS_RE.test(timestampRaw)) return false;
  const ts = Number(timestampRaw);
  if (!Number.isSafeInteger(ts) || Math.abs(nowSec - ts) > MAX_SKEW_SECONDS) return false;
  if (!Str.startsWith(SIG_PREFIX)(signatureRaw)) return false;
  const providedHex = Str.toLowerCase(Str.slice(SIG_PREFIX.length)(signatureRaw));
  if (!HEX_64_RE.test(providedHex)) return false;
  const expectedHex = new CryptoHasher("sha256", secret)
    .update(`${timestampRaw}.${rawBody}`)
    .digest("hex");
  return constantTimeEqualHex(providedHex, expectedHex);
};

const handleIngest = Effect.fn("BankMailWebhook.ingest")(function* (
  bankMailWebhookSecret: Redacted.Redacted<string> | undefined,
  bankMovements: BankMovements["Service"],
  clock: Clock.Clock,
) {
  if (bankMailWebhookSecret === undefined) return notConfigured;
  const request = yield* HttpServerRequest.HttpServerRequest;
  const rawBodyResult = yield* request.text.pipe(
    Effect.provideService(HttpIncomingMessage.MaxBodySize, ByteSize.bytes(MAX_BODY_BYTES)),
    Effect.result,
  );
  if (rawBodyResult._tag === "Failure") return badRequest;
  const rawBody = rawBodyResult.success;
  const nowSec = Math.floor((yield* clock.currentTimeMillis) / 1000);
  const valid = verifyHmacSignature(
    Redacted.value(bankMailWebhookSecret),
    request.headers["x-kvitbit-timestamp"],
    request.headers["x-kvitbit-signature"],
    rawBody,
    nowSec,
  );
  if (!valid) return unauthorized;
  const decoded = yield* decodeEnvelope(rawBody).pipe(Effect.result);
  if (decoded._tag === "Failure") return badRequest;
  const result = yield* bankMovements.ingestEmail(decoded.success).pipe(Effect.result);
  if (result._tag === "Failure") {
    yield* Effect.logError("Bank mail ingest failed").pipe(
      Effect.annotateLogs({
        event: "bank_mail_ingest_failed",
        failure: failureChain(result.failure),
      }),
    );
    return HttpServerResponse.empty({
      status: 503,
      headers: { "cache-control": "no-store" },
    });
  }
  return HttpServerResponse.jsonUnsafe(result.success, {
    status: 200,
    headers: { "cache-control": "no-store" },
  });
});

export const BankMailWebhookRoutesLive = HttpRouter.use(
  Effect.fnUntraced(function* (router) {
    const { bankMailWebhookSecret } = yield* HttpConfig;
    const bankMovements = yield* BankMovements;
    const clock = yield* Clock.Clock;
    yield* router.add(
      "POST",
      BANK_MAIL_INGEST_PATH,
      handleIngest(bankMailWebhookSecret, bankMovements, clock),
    );
  }),
);
