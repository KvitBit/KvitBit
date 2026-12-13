/**
 * The verification sample the webhooks guide publishes accepts what the real signer sends and
 * rejects tampered, re-keyed and stale requests; the signature is the documented HMAC formula.
 */
import { describe, expect, test } from "bun:test";
import {
  DOC_PAGES,
  type DocBlock,
  WEBHOOK_HEADERS,
  WEBHOOK_SIGNATURE_PREFIX,
  WEBHOOK_USER_AGENT,
  webhookSignedMessage,
} from "@kvitbit/api-contract";
import * as Arr from "effect/Array";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Base64 from "effect/encoding/Base64";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import { generateWebhookSecret, signedHeaders } from "../../src/webhook/sign";

const codeBlocks = (blocks: ReadonlyArray<DocBlock>): ReadonlyArray<string> =>
  Arr.flatMap(blocks, (block) => {
    if (block._tag === "Code") return [block.code];
    return block._tag === "Section" ? codeBlocks(block.blocks) : [];
  });

type Verify = (body: string, headers: Record<string, string>, secret: string) => boolean;

const VerifyModule = Schema.Struct({
  verifyKvitbitWebhook: Schema.declare((u): u is Verify => Predicate.isFunction(u)),
});

/** The guide's sample, if it has one. */
const sample = Arr.findFirst(codeBlocks(DOC_PAGES.webhooks.blocks), (code) =>
  Str.includes("export function verifyKvitbitWebhook")(code),
);

/** Imports the sample as an ES module and decodes its export. */
const loadSample = async (code: string) => {
  // Bun resolves base64 data URLs as modules; percent-encoded ones load as plain text.
  const exports: object = await import(`data:text/javascript;base64,${Base64.encode(code)}`);
  // A module namespace is not a plain record; decode a copy of its exports.
  return Effect.runPromise(Schema.decodeUnknownEffect(VerifyModule)({ ...exports }));
};

const nowSeconds = Clock.currentTimeMillis.pipe(
  Effect.map((ms) => String(Math.floor(ms / 1000))),
  Effect.runSync,
);
const body = '{"eventId":"e1","topic":"webhook.test","name":"Šárka €"}';

const sign = (secret: string, timestamp: string) =>
  Effect.runPromise(signedHeaders({ message: { secret, body, eventId: "e1" }, timestamp }));

describe("webhook signing parity", () => {
  test("the signature is the documented HMAC-SHA256 over `<timestamp>.<body>`", async () => {
    const headers = await sign("s3cret", "42");
    const expected = new Bun.CryptoHasher("sha256", "s3cret")
      .update(webhookSignedMessage({ timestamp: "42", body }))
      .digest("hex");
    expect(headers[WEBHOOK_HEADERS.signature]).toBe(`${WEBHOOK_SIGNATURE_PREFIX}${expected}`);
    expect(headers[WEBHOOK_HEADERS.timestamp]).toBe("42");
    expect(headers[WEBHOOK_HEADERS.eventId]).toBe("e1");
    expect(headers["user-agent"]).toBe(WEBHOOK_USER_AGENT);
  });

  test("the guide's sample verifies a real signature and rejects tampering", async () => {
    expect(Option.isSome(sample)).toBe(true);
    const { verifyKvitbitWebhook: verify } = await sample.pipe(
      Option.getOrElse(() => ""),
      loadSample,
    );
    const secret = await Effect.runPromise(generateWebhookSecret);
    const headers = await sign(secret, nowSeconds);
    expect(verify(body, headers, secret)).toBe(true);
    expect(verify(`${body} `, headers, secret)).toBe(false);
    expect(verify(body, headers, `${secret}x`)).toBe(false);
    const stale = await sign(secret, String(Number(nowSeconds) - 600));
    expect(verify(body, stale, secret)).toBe(false);
  });
});
