import { describe, expect, test } from "bun:test";
import {
  DEV_WEBHOOK_SECRET_KEY,
  disabledWebhookSender,
  generateWebhookSecret,
  layerUnconfiguredWebhookSecretCipher,
  makeCaptureWebhookSender,
  makeConsoleWebhookSender,
  makeHttpWebhookSender,
  makeWebhookSecretCipher,
} from "@kvitbit/adapters/webhook";
import { WebhookSecretCipher } from "@kvitbit/domain/ports";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import { isPublicAddress } from "../../src/egress/address";
import { validateWebhookUrl } from "../../src/webhook/http";
import {
  SIGNATURE_HEADER,
  signedHeaders,
  signWebhook,
  verifyWebhookSignature,
} from "../../src/webhook/sign";

const run = <A, E>(effect: Effect.Effect<A, E>) => Effect.runPromiseExit(effect);
const failureTag = async <A, E>(effect: Effect.Effect<A, E>) => {
  const exit = await run(effect.pipe(Effect.flip));
  return Exit.isSuccess(exit) ? exit.value : undefined;
};

const message = (url: string) => ({ url, secret: "s3cret", body: '{"a":1}', eventId: "evt-1" });

describe("egress isPublicAddress (shared SSRF policy)", () => {
  test.each([
    "127.0.0.1",
    "10.1.2.3",
    "172.16.0.1",
    "172.31.255.255",
    "192.168.1.1",
    "169.254.169.254",
    "100.64.0.1",
    "0.0.0.0",
    "224.0.0.1",
    "255.255.255.255",
    "::1",
    "::",
    "fe80::1",
    "fd12:3456::1",
    "ff02::1",
    "::ffff:127.0.0.1",
    "::ffff:7f00:1",
    "64:ff9b::a9fe:a9fe",
    "2002:c000:0204::1",
    "2001:0:4136:e378::1",
    "not-an-ip",
  ])("refuses %s", (ip) => expect(isPublicAddress(ip)).toBe(false));

  test.each(["8.8.8.8", "1.1.1.1", "172.32.0.1", "2606:4700::1111", "::ffff:8.8.8.8"])(
    "allows %s",
    (ip) => expect(isPublicAddress(ip)).toBe(true),
  );
});

describe("signWebhook", () => {
  const sign = (secret: string, timestamp: string, body: string) =>
    Effect.runPromise(signWebhook({ secret, timestamp, body }));

  test("is HMAC-SHA256 hex over `<timestamp>.<body>`", async () => {
    const expected = new Bun.CryptoHasher("sha256", "k").update("1700000000.{}").digest("hex");
    expect(await sign("k", "1700000000", "{}")).toBe(expected);
  });

  test("signedHeaders carry event id, timestamp and sha256= signature", async () => {
    const headers = await Effect.runPromise(
      signedHeaders({ message: message("https://x.test"), timestamp: "42" }),
    );
    expect(headers[SIGNATURE_HEADER]).toBe(`sha256=${await sign("s3cret", "42", '{"a":1}')}`);
    expect(headers["x-kvitbit-event-id"]).toBe("evt-1");
    expect(headers["x-kvitbit-timestamp"]).toBe("42");
  });

  test("signedHeaders emit comma-separated dual signatures when previousSecret is present", async () => {
    const headers = await Effect.runPromise(
      signedHeaders({
        message: { ...message("https://x.test"), previousSecret: "old-s3cret" },
        timestamp: "42",
      }),
    );
    const current = await sign("s3cret", "42", '{"a":1}');
    const previous = await sign("old-s3cret", "42", '{"a":1}');
    expect(headers[SIGNATURE_HEADER]).toBe(`sha256=${current}, sha256=${previous}`);
  });

  test("verifyWebhookSignature honours custom nowMs and toleranceSeconds", async () => {
    const headers = await Effect.runPromise(
      signedHeaders({
        message: { ...message("https://x.test"), previousSecret: "old-s3cret" },
        timestamp: "1700000000",
      }),
    );
    expect(
      await Effect.runPromise(
        verifyWebhookSignature({
          rawBody: '{"a":1}',
          headers,
          secret: "old-s3cret",
          nowMs: 1_700_000_050_000,
          toleranceSeconds: 60,
        }),
      ),
    ).toBe(true);
    expect(
      await Effect.runPromise(
        verifyWebhookSignature({
          rawBody: '{"a":1}',
          headers,
          secret: "old-s3cret",
          nowMs: 1_700_000_061_000,
          toleranceSeconds: 60,
        }),
      ),
    ).toBe(false);
  });

  test("generateWebhookSecret gives 32 random bytes", async () => {
    const a = await Effect.runPromise(generateWebhookSecret);
    const b = await Effect.runPromise(generateWebhookSecret);
    expect(Buffer.from(a, "base64url").byteLength).toBe(32);
    expect(a).not.toBe(b);
  });
});

describe("validateWebhookUrl", () => {
  test("accepts a public https URL", async () => {
    const exit = await run(validateWebhookUrl("https://hooks.example.com/x"));
    expect(Exit.isSuccess(exit)).toBe(true);
  });

  test.each([
    "http://hooks.example.com/x",
    "not a url",
    "https://user:pw@hooks.example.com/",
    "https://localhost/x",
    "https://foo.localhost/x",
    "https://metadata.google.internal/",
    "https://127.0.0.1/x",
    "https://169.254.169.254/latest",
    "https://[::1]/x",
    "https://[::ffff:10.0.0.1]/x",
  ])("rejects %s", async (url) => {
    const error = await failureTag(validateWebhookUrl(url));
    expect(error?._tag).toBe("WebhookRejected");
  });
});

describe("HTTP sender", () => {
  test("refuses a private target before connecting", async () => {
    const error = await failureTag(makeHttpWebhookSender().send(message("https://10.0.0.5/hook")));
    expect(error?._tag).toBe("WebhookRejected");
  });

  test("refuses at connect time a name that passes validation but resolves to loopback", async () => {
    // `localhost.` slips past the name check; the socket lookup hook still sees 127.0.0.1.
    const error = await failureTag(
      makeHttpWebhookSender({ timeoutMs: 2000 }).send(message("https://localhost./hook")),
    );
    expect(error).toEqual(
      expect.objectContaining({ _tag: "WebhookRejected", reason: "forbidden address" }),
    );
    expect(
      error !== undefined && error._tag === "WebhookRejected" ? error.durationMs : -1,
    ).toBeGreaterThanOrEqual(0);
  });
});

describe("local senders", () => {
  test("disabled is off and refuses", async () => {
    expect(disabledWebhookSender.enabled).toBe(false);
    const error = await failureTag(disabledWebhookSender.send(message("https://x.test")));
    expect(error?._tag).toBe("WebhookNotAccepted");
  });

  test("console answers 200 with durationMs", async () => {
    const result = await Effect.runPromise(
      makeConsoleWebhookSender().send(message("https://x.test")),
    );
    expect(result).toEqual({ status: 200, durationMs: 0 });
  });

  test("capture records each POST including previousSecret and returns durationMs", async () => {
    const capture = makeCaptureWebhookSender();
    const payload = { ...message("https://x.test"), previousSecret: "old-s3cret" };
    const result = await Effect.runPromise(capture.sender.send(payload));
    expect(result).toEqual({ status: 200, durationMs: 0 });
    expect(capture.captured()).toEqual([payload]);
  });
});

describe("WebhookSecretCipher", () => {
  test("round-trips with a fresh IV", async () => {
    const cipher = await Effect.runPromise(makeWebhookSecretCipher(DEV_WEBHOOK_SECRET_KEY));
    const a = await Effect.runPromise(cipher.encrypt("top"));
    const b = await Effect.runPromise(cipher.encrypt("top"));
    expect(a).not.toBe(b);
    expect(await Effect.runPromise(cipher.decrypt(a))).toBe("top");
  });

  test("a bad key is a defect", async () => {
    const exit = await run(makeWebhookSecretCipher("short"));
    expect(Exit.isFailure(exit)).toBe(true);
  });

  test("unconfigured cipher dies on use", async () => {
    const exit = await WebhookSecretCipher.pipe(
      Effect.flatMap((c) => c.encrypt("x")),
      Effect.provide(layerUnconfiguredWebhookSecretCipher),
      run,
    );
    expect(Exit.isFailure(exit)).toBe(true);
  });
});
