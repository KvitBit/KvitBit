import { describe, expect, test } from "bun:test";
import { BankMailWebhookEnvelope, verifyBankWebhookSignature } from "@kvitbit/config-contract";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import { buildBankMailWebhookPayload, signBankWebhookBody } from "../src/bankWebhook";

describe("@kvitbit/mail-forwarder bank webhook contract", () => {
  test("payload matches shared BankMailWebhookEnvelope and verifies under shared HMAC helper", async () => {
    const payload = buildBankMailWebhookPayload({
      token: "0123456789abcdefghijklmnopqrstuv",
      receivedAtMs: Date.parse("2026-04-01T10:00:00.000Z"),
      remoteIp: "198.51.100.5",
      helo: "mail.bank.cz",
      mailFrom: "avizo@bank.cz",
      parsed: {
        fromHeader: "Banka <avizo@bank.cz>",
        fromAddress: "avizo@bank.cz",
        fromDisplayName: "Banka",
        replyToAddress: undefined,
        subject: "Příchozí platba",
        messageId: "<msg-1@bank.cz>",
        date: "Wed, 1 Apr 2026 10:00:00 +0000",
        text: "Připsáno 1000 CZK",
        html: undefined,
        attachments: [],
      },
      spf: { status: "pass", domain: "bank.cz" },
      dkim: [{ domain: "bank.cz", selector: "s1", status: "pass" }],
    });

    const rawBody = await Effect.runPromise(
      Schema.encodeEffect(Schema.fromJsonString(BankMailWebhookEnvelope))(payload),
    );
    const decoded = await Effect.runPromise(
      Schema.decodeEffect(Schema.fromJsonString(BankMailWebhookEnvelope))(rawBody),
    );
    expect(decoded.version).toBe(1);
    expect(decoded.token).toBe("0123456789abcdefghijklmnopqrstuv");

    const sig = await Effect.runPromise(
      signBankWebhookBody({
        webhookSecret: "shared-secret",
        timestampSec: "1775037600",
        rawBody,
      }),
    );
    expect(Str.startsWith("v1=")(sig)).toBe(true);
    const ok = await Effect.runPromise(
      verifyBankWebhookSignature({
        webhookSecret: "shared-secret",
        timestampSec: "1775037600",
        signature: sig,
        rawBody,
        nowSec: 1775037610,
      }),
    );
    expect(ok).toBe(true);
  });
});
