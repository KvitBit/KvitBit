import { createHmac } from "node:crypto";
import { type APIRequestContext, expect } from "@playwright/test";
import * as Schema from "effect/Schema";
import type { E2EEnvironment } from "../env";
import { decodeJson } from "./decode";

const BankMailIngestResultSchema = Schema.Struct({
  outcome: Schema.String,
  movementIds: Schema.Array(Schema.String),
  inboundLogId: Schema.NullOr(Schema.String),
});

export type BankMailIngestResult = Schema.Schema.Type<typeof BankMailIngestResultSchema>;

export interface FioIncomeEmailOptions {
  readonly token: string;
  readonly amountCzech: string;
  readonly idPokynu: string;
  readonly counterpartyName: string;
  readonly counterpartyAccount: string;
  readonly variableSymbol?: string;
}

const bankMailAddressPattern = /^bank\.([a-z0-9]{32})@([^@\s]+)$/;

const formatCzechDate = (date: Date): string => {
  const day = String(date.getUTCDate()).padStart(2, "0");
  const month = String(date.getUTCMonth() + 1).padStart(2, "0");
  return `${day}.${month}.${date.getUTCFullYear()}`;
};

export const extractBankMailToken = (address: string, expectedDomain: string): string => {
  const trimmed = address.trim().toLowerCase();
  const match = bankMailAddressPattern.exec(trimmed);
  expect(match, `expected bank.<32-alnum>@<domain>, got "${address}"`).not.toBeNull();
  const token = match?.[1] ?? "";
  const domain = match?.[2] ?? "";
  expect(domain).toBe(expectedDomain.toLowerCase());
  return token;
};

interface BankMailEnvelopePayload {
  readonly version: 1;
  readonly token: string;
  readonly receivedAt: string;
  readonly remoteIp: string;
  readonly heloDomain: string;
  readonly mailFrom: string;
  readonly messageId: string;
  readonly fromAddress: string;
  readonly subject: string;
  readonly date: string;
  readonly textBody: string;
  readonly htmlBody: null;
  readonly auth: {
    readonly spf: { readonly status: "pass" | "fail"; readonly domain: string };
    readonly dkim: ReadonlyArray<{
      readonly domain: string;
      readonly selector: string;
      readonly status: "pass" | "fail";
    }>;
    readonly headerFromDomain: string;
  };
}

const postSignedEnvelope = async (
  api: APIRequestContext,
  env: E2EEnvironment,
  envelope: BankMailEnvelopePayload,
  now: Date,
): Promise<BankMailIngestResult> => {
  const rawBody = JSON.stringify(envelope);
  const timestamp = String(Math.floor(now.getTime() / 1000));
  const signature = createHmac("sha256", env.bankMailWebhookSecret)
    .update(`${timestamp}.${rawBody}`)
    .digest("hex");

  const res = await api.post("/api/internal/bank-mail/ingest", {
    headers: {
      "content-type": "application/json",
      "x-kvitbit-timestamp": timestamp,
      "x-kvitbit-signature": `v1=${signature}`,
    },
    data: rawBody,
  });
  expect(res.status(), `bank mail ingest failed (${res.status()}): ${await res.text()}`).toBe(200);
  return decodeJson(res, BankMailIngestResultSchema);
};

const buildFioIncomeEnvelope = (
  opts: FioIncomeEmailOptions,
  now: Date,
): BankMailEnvelopePayload => {
  const lines = [
    "Dobrý den,",
    "",
    `zůstatek účtu 2000145399 se ${formatCzechDate(now)} v 10:00 zvýšil o ${opts.amountCzech} CZK.`,
    "",
    "Další parametry",
    "Typ pohybu: Bezhotovostní příjem",
    `Protistrana: ${opts.counterpartyAccount} (${opts.counterpartyName})`,
    `ID pokynu: ${opts.idPokynu}`,
    ...(opts.variableSymbol === undefined ? [] : [`Variabilní symbol: ${opts.variableSymbol}`]),
    "",
    "Aktuální zůstatek: 120 000,00 CZK",
    "",
    "Fio banka",
  ];
  return {
    version: 1,
    token: opts.token,
    receivedAt: now.toISOString(),
    remoteIp: "194.228.41.10",
    heloDomain: "mail.fio.cz",
    mailFrom: "automat@fio.cz",
    messageId: `<e2e-${opts.idPokynu}@fio.cz>`,
    fromAddress: "automat@fio.cz",
    subject: "Fio banka - příjem na účtu",
    date: now.toUTCString(),
    textBody: lines.join("\n"),
    htmlBody: null,
    auth: {
      spf: { status: "pass", domain: "fio.cz" },
      dkim: [{ domain: "fio.cz", selector: "20160512", status: "pass" }],
      headerFromDomain: "fio.cz",
    },
  };
};

export const postSignedFioIncomeEmail = (
  api: APIRequestContext,
  env: E2EEnvironment,
  opts: FioIncomeEmailOptions,
): Promise<BankMailIngestResult> => {
  const now = new Date();
  return postSignedEnvelope(api, env, buildFioIncomeEnvelope(opts, now), now);
};

export const postSignedAuthRejectedEmail = (
  api: APIRequestContext,
  env: E2EEnvironment,
  opts: { readonly token: string; readonly fromAddress: string; readonly messageTag: string },
): Promise<BankMailIngestResult> => {
  const now = new Date();
  const domain = opts.fromAddress.split("@")[1] ?? "invalid.test";
  return postSignedEnvelope(
    api,
    env,
    {
      version: 1,
      token: opts.token,
      receivedAt: now.toISOString(),
      remoteIp: "203.0.113.10",
      heloDomain: domain,
      mailFrom: opts.fromAddress,
      messageId: `<e2e-rejected-${opts.messageTag}@${domain}>`,
      fromAddress: opts.fromAddress,
      subject: "Fio banka - příjem na účtu",
      date: now.toUTCString(),
      textBody: "Unauthenticated spoofed bank alert.",
      htmlBody: null,
      auth: {
        spf: { status: "fail", domain },
        dkim: [],
        headerFromDomain: domain,
      },
    },
    now,
  );
};
