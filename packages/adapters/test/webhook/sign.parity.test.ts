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
import {
  generateWebhookSecret,
  signedHeaders,
  verifyWebhookSignature,
} from "../../src/webhook/sign";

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

const sign = (secret: string, timestamp: string, previousSecret?: string) =>
  Effect.runPromise(
    signedHeaders({ message: { secret, previousSecret, body, eventId: "e1" }, timestamp }),
  );

describe("webhook signing parity", () => {
  test("single-signature header is byte-identical HMAC-SHA256 over `<timestamp>.<body>`", async () => {
    const headers = await sign("s3cret", "42");
    const expected = new Bun.CryptoHasher("sha256", "s3cret")
      .update(webhookSignedMessage({ timestamp: "42", body }))
      .digest("hex");
    expect(headers[WEBHOOK_HEADERS.signature]).toBe(`${WEBHOOK_SIGNATURE_PREFIX}${expected}`);
    expect(headers[WEBHOOK_HEADERS.signature]).not.toContain(",");
    expect(headers[WEBHOOK_HEADERS.timestamp]).toBe("42");
    expect(headers[WEBHOOK_HEADERS.eventId]).toBe("e1");
    expect(headers["user-agent"]).toBe(WEBHOOK_USER_AGENT);
  });

  test("dual-signature header emits comma-separated `sha256=<current>, sha256=<previous>`", async () => {
    const headers = await sign("new-secret", "42", "old-secret");
    const current = new Bun.CryptoHasher("sha256", "new-secret")
      .update(webhookSignedMessage({ timestamp: "42", body }))
      .digest("hex");
    const previous = new Bun.CryptoHasher("sha256", "old-secret")
      .update(webhookSignedMessage({ timestamp: "42", body }))
      .digest("hex");
    expect(headers[WEBHOOK_HEADERS.signature]).toBe(
      `${WEBHOOK_SIGNATURE_PREFIX}${current}, ${WEBHOOK_SIGNATURE_PREFIX}${previous}`,
    );
  });

  test("guide sample and adapter verifier match on single, dual, replay, and malformed cases", async () => {
    expect(Option.isSome(sample)).toBe(true);
    const { verifyKvitbitWebhook: verifySample } = await sample.pipe(
      Option.getOrElse(() => ""),
      loadSample,
    );
    const verifyBoth = async (
      rawBody: string,
      headers: Record<string, string>,
      secret: string,
    ): Promise<boolean> => {
      const fromSample = verifySample(rawBody, headers, secret);
      const fromAdapter = await Effect.runPromise(
        verifyWebhookSignature({ rawBody, headers, secret }),
      );
      expect(fromSample).toBe(fromAdapter);
      return fromSample;
    };

    const currentSecret = await Effect.runPromise(generateWebhookSecret);
    const previousSecret = await Effect.runPromise(generateWebhookSecret);
    const otherSecret = await Effect.runPromise(generateWebhookSecret);

    // Single signature
    const single = await sign(currentSecret, nowSeconds);
    expect(await verifyBoth(body, single, currentSecret)).toBe(true);
    expect(await verifyBoth(`${body} `, single, currentSecret)).toBe(false);
    expect(await verifyBoth(body, single, `${currentSecret}x`)).toBe(false);

    // Dual signature (matches either current or previous, rejects unrelated)
    const dual = await sign(currentSecret, nowSeconds, previousSecret);
    expect(await verifyBoth(body, dual, currentSecret)).toBe(true);
    expect(await verifyBoth(body, dual, previousSecret)).toBe(true);
    expect(await verifyBoth(body, dual, otherSecret)).toBe(false);
    expect(await verifyBoth(`${body} `, dual, currentSecret)).toBe(false);
    expect(await verifyBoth(`${body} `, dual, previousSecret)).toBe(false);

    // Replay tolerance (±300 s)
    const pastStale = await sign(currentSecret, String(Number(nowSeconds) - 301));
    expect(await verifyBoth(body, pastStale, currentSecret)).toBe(false);
    const futureStale = await sign(currentSecret, String(Number(nowSeconds) + 305));
    expect(await verifyBoth(body, futureStale, currentSecret)).toBe(false);
    const withinWindow = await sign(currentSecret, String(Number(nowSeconds) - 295));
    expect(await verifyBoth(body, withinWindow, currentSecret)).toBe(true);

    // Strict integer timestamp validation
    for (const badTs of [`${nowSeconds}.5`, ` ${nowSeconds} `, "", "abc", "-1"]) {
      const forged = await sign(currentSecret, badTs);
      expect(await verifyBoth(body, forged, currentSecret)).toBe(false);
    }

    // Candidate cap (max 8 signatures)
    const validSig = single[WEBHOOK_HEADERS.signature];
    const zeroDigest = `${WEBHOOK_SIGNATURE_PREFIX}${Str.repeat(64)("0")}`;
    const eightSigs = {
      ...single,
      [WEBHOOK_HEADERS.signature]: Arr.join([...Arr.makeBy(7, () => zeroDigest), validSig], ", "),
    };
    expect(await verifyBoth(body, eightSigs, currentSecret)).toBe(true);
    const nineSigs = {
      ...single,
      [WEBHOOK_HEADERS.signature]: Arr.join([...Arr.makeBy(8, () => zeroDigest), validSig], ", "),
    };
    expect(await verifyBoth(body, nineSigs, currentSecret)).toBe(false);
  });
});
