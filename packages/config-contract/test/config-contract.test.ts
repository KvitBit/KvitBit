import { describe, expect, test } from "bun:test";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import {
  BankMailWebhookEnvelope,
  boundUtf8Body,
  composeRawEnvLayers,
  DATABASE_ROLE_ENV_VARS,
  DATABASE_ROLES,
  loadBootRuntimeConfig,
  makeRawEnvLayer,
  readDatabaseRoleEnv,
  resolveBankMailDomain,
  resolveBlobConfig,
  resolveBotProtectionConfig,
  resolveEmailConfig,
  resolvePushConfig,
  resolveWebhookConfig,
  signBankWebhookBody,
  validateServerRuntimeEnv,
  verifyBankWebhookSignature,
} from "../src";

const validKey32 = Buffer.alloc(32, 7).toString("base64");
const validVapidPub = Buffer.alloc(65, 2).toString("base64url");
const validVapidPriv = Buffer.alloc(32, 3).toString("base64url");
const bankWebhookSigPattern = /^v1=[0-9a-f]{64}$/;

describe("@kvitbit/config-contract", () => {
  test("discriminates email, blob, bot protection, push, webhook, and bank-mail driver configs", () => {
    const email = resolveEmailConfig("production", {
      emailMode: "resend+smtp",
      emailFrom: "Kvitbit <noreply@kvitbit.com>",
      resendApiKey: "re_test_key",
      smtpUrl: "smtps://user:pass@smtp.example.com:465",
    });
    expect(email.ok).toBe(true);
    if (!email.ok || email.value.mode !== "resend+smtp") {
      throw new Error("Expected resend+smtp email config");
    }
    expect(Redacted.value(email.value.resendApiKey)).toBe("re_test_key");
    expect(Redacted.value(email.value.smtpUrl)).toBe("smtps://user:pass@smtp.example.com:465");

    const blob = resolveBlobConfig("production", { driver: "gcs", bucket: "kvitbit-blobs" });
    expect(blob.ok).toBe(true);
    if (!blob.ok || blob.value.driver !== "gcs") {
      throw new Error("Expected gcs blob config");
    }
    expect(blob.value.bucket).toBe("kvitbit-blobs");

    const bot = resolveBotProtectionConfig("production", { hmacKey: "altcha-secret" });
    expect(bot.ok).toBe(true);
    if (!bot.ok || bot.value.mode !== "altcha") {
      throw new Error("Expected altcha bot config");
    }
    expect(Redacted.value(bot.value.hmacKey)).toBe("altcha-secret");

    const push = resolvePushConfig("production", {
      mode: "fcm+web-push",
      tokenKey: validKey32,
      fcmProjectId: "kvitbit-prod",
      vapidPublicKey: validVapidPub,
      vapidPrivateKey: validVapidPriv,
      vapidSubject: "mailto:ops@kvitbit.com",
    });
    expect(push.ok).toBe(true);
    if (!push.ok || push.value.mode !== "fcm+web-push") {
      throw new Error("Expected fcm+web-push push config");
    }
    expect(push.value.fcm.projectId).toBe("kvitbit-prod");
    expect(push.value.vapid.subject).toBe("mailto:ops@kvitbit.com");
    expect(push.value.tokenKey).toBe(validKey32);

    const webhook = resolveWebhookConfig("production", { mode: "http", secretKey: validKey32 });
    expect(webhook.ok).toBe(true);
    if (!webhook.ok) {
      throw new Error("Expected http webhook config");
    }
    expect(webhook.value.cipher).toEqual({ _tag: "key", secretKey: validKey32 });

    expect(resolveBankMailDomain(null)).toEqual({ configured: false });
    expect(resolveBankMailDomain(" KVITBIT.COM ")).toEqual({
      configured: true,
      domain: "kvitbit.com",
    });
  });

  test("resolves the 4 explicit database roles with legacy fallbacks", () => {
    expect(DATABASE_ROLES).toEqual([
      "APP_POOL",
      "APP_DIRECT_LISTEN",
      "RUNNER_DIRECT",
      "MIGRATION_OWNER",
    ]);

    const explicitEnv = {
      KVITBIT_ENV: "production",
      KVITBIT_RUNNER_MODE: "cluster",
      [DATABASE_ROLE_ENV_VARS.APP_POOL]: "postgres://app@ep-pooler.neon.tech/kvitbit",
      [DATABASE_ROLE_ENV_VARS.APP_DIRECT_LISTEN]: "postgres://app@ep-direct.neon.tech/kvitbit",
      [DATABASE_ROLE_ENV_VARS.RUNNER_DIRECT]: "postgres://runner@ep-direct.neon.tech/kvitbit",
      [DATABASE_ROLE_ENV_VARS.MIGRATION_OWNER]: "postgres://owner@ep-direct.neon.tech/kvitbit",
      BETTER_AUTH_SECRET: "auth-secret",
      ALTCHA_HMAC_KEY: "altcha-secret",
      APP_ORIGIN: "https://kvitbit.com",
      EMAIL_FROM: "Kvitbit <noreply@kvitbit.com>",
      RESEND_API_KEY: "re_test_key",
      KVITBIT_BLOB_DRIVER: "gcs",
      KVITBIT_BLOB_BUCKET: "kvitbit-blobs",
    };

    expect(readDatabaseRoleEnv(explicitEnv, "APP_POOL")).toContain("app@ep-pooler");
    expect(readDatabaseRoleEnv(explicitEnv, "APP_DIRECT_LISTEN")).toContain("app@ep-direct");
    expect(readDatabaseRoleEnv(explicitEnv, "RUNNER_DIRECT")).toContain("runner@ep-direct");
    expect(readDatabaseRoleEnv(explicitEnv, "MIGRATION_OWNER")).toContain("owner@ep-direct");

    expect(validateServerRuntimeEnv(explicitEnv, "server").ok).toBe(true);
    expect(validateServerRuntimeEnv(explicitEnv, "worker").ok).toBe(true);

    const pooledListen = {
      ...explicitEnv,
      [DATABASE_ROLE_ENV_VARS.APP_DIRECT_LISTEN]: "postgres://app@ep-pooler.neon.tech/kvitbit",
    };
    const rejected = validateServerRuntimeEnv(pooledListen, "server");
    expect(rejected.ok).toBe(false);
  });

  test("signs, verifies, and bounds BankMailWebhookEnvelope payloads", async () => {
    const envelope: BankMailWebhookEnvelope = {
      version: 1,
      token: "0123456789abcdefghijklmnopqrstuv",
      receivedAt: "2026-12-18T12:00:00.000Z",
      remoteIp: "198.51.100.10",
      heloDomain: "mail.fio.cz",
      mailFrom: "automat@fio.cz",
      messageId: "<msg-1@fio.cz>",
      fromAddress: "automat@fio.cz",
      subject: "Pohyb na uctu",
      date: "Fri, 18 Dec 2026 12:00:00 +0000",
      textBody: "Castka: 1 000,00 CZK",
      htmlBody: null,
      auth: {
        spf: { status: "pass", domain: "fio.cz" },
        dkim: [{ domain: "fio.cz", selector: "s1", status: "pass" }],
        headerFromDomain: "fio.cz",
      },
    };
    const encoded = await Effect.runPromise(
      Schema.encodeEffect(Schema.fromJsonString(BankMailWebhookEnvelope))(envelope),
    );
    const decoded = await Effect.runPromise(
      Schema.decodeEffect(Schema.fromJsonString(BankMailWebhookEnvelope))(encoded),
    );
    expect(decoded).toEqual(envelope);

    const secret = "webhook-secret-value";
    const nowSec = 1_766_059_200;
    const timestampSec = String(nowSec);
    const sig = await Effect.runPromise(
      signBankWebhookBody({ webhookSecret: secret, timestampSec, rawBody: encoded }),
    );
    expect(sig).toMatch(bankWebhookSigPattern);
    expect(
      await Effect.runPromise(
        verifyBankWebhookSignature({
          webhookSecret: secret,
          timestampSec,
          signature: sig,
          rawBody: encoded,
          nowSec,
        }),
      ),
    ).toBe(true);
    expect(
      await Effect.runPromise(
        verifyBankWebhookSignature({
          webhookSecret: secret,
          timestampSec: String(nowSec - 301),
          signature: sig,
          rawBody: encoded,
          nowSec,
        }),
      ),
    ).toBe(false);

    // Multi-byte UTF-8 boundary check: "é" is 2 bytes, "€" is 3 bytes.
    expect(boundUtf8Body("a€b", 3)).toBe("a");
    expect(boundUtf8Body("a€b", 4)).toBe("a€");
  });

  test("loadBootRuntimeConfig preserves raw env keys and rejects dynamic opt-out flags", async () => {
    const base = {
      KVITBIT_ENV: "production",
      [DATABASE_ROLE_ENV_VARS.APP_POOL]: "postgres://app@db/kvitbit",
      BETTER_AUTH_SECRET: "auth-secret",
      ALTCHA_HMAC_KEY: "altcha-secret",
      APP_ORIGIN: "https://kvitbit.com",
      EMAIL_FROM: "Kvitbit <noreply@kvitbit.com>",
      RESEND_API_KEY: "re_key",
      KVITBIT_BLOB_DRIVER: "gcs",
      KVITBIT_BLOB_BUCKET: "kvitbit-blobs",
    };

    const okResult = await Effect.runPromise(
      loadBootRuntimeConfig("server").pipe(Effect.provide(makeRawEnvLayer(base))),
    );
    expect(okResult.env).toBe("production");

    const rejected = await Effect.runPromise(
      loadBootRuntimeConfig("server").pipe(
        Effect.provide(composeRawEnvLayers(base, { KVITBIT_DISABLE_CUSTOM: "true" })),
        Effect.result,
      ),
    );
    expect(rejected._tag).toBe("Failure");
  });
});
