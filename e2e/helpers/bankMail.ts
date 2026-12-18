import { createHmac } from "node:crypto";
import { type APIRequestContext, expect } from "@playwright/test";
import * as Schema from "effect/Schema";
import type { E2EEnvironment } from "../env";
import { decodeJson } from "./decode";

const BankMailIngestResultSchema = Schema.Struct({
  outcome: Schema.String,
  createdMovementIds: Schema.Array(Schema.String),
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

const formatCzechDate = (date: Date): string => {
  const day = String(date.getUTCDate()).padStart(2, "0");
  const month = String(date.getUTCMonth() + 1).padStart(2, "0");
  return `${day}.${month}.${date.getUTCFullYear()}`;
};

const bankMailAddressPattern = /^bank\.([a-z0-9]{32})@([^@\s]+)$/;

export const extractBankMailToken = (address: string, expectedDomain: string): string => {
  const trimmed = address.trim().toLowerCase();
  const match = bankMailAddressPattern.exec(trimmed);
  expect(match, `expected bank.<32-alnum>@<domain>, got "${address}"`).not.toBeNull();
  const token = match?.[1] ?? "";
  const domain = match?.[2] ?? "";
  expect(domain).toBe(expectedDomain.toLowerCase());
  return token;
};

const buildFioIncomeEnvelope = (opts: FioIncomeEmailOptions, now: Date) => {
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

export const postSignedFioIncomeEmail = async (
  api: APIRequestContext,
  env: E2EEnvironment,
  opts: FioIncomeEmailOptions,
): Promise<BankMailIngestResult> => {
  const now = new Date();
  const rawBody = JSON.stringify(buildFioIncomeEnvelope(opts, now));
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
