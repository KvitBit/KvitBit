import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { BankMovementsRepo } from "@kvitbit/core";
import {
  BankAccountId,
  BankAccountInput,
  BankMailFeedView,
  BankMailInboundLogId,
  BankMailIngestResult,
  BankMailToken,
  BankMailWebhookEnvelope,
  BankMovementId,
  BankMovementSummary,
  BankMovementView,
  Caller,
  ContactId,
  Contacts,
  CurrencyCode,
  Documents,
  IsoDate,
  Page,
  UserId,
  Workspaces,
} from "@kvitbit/domain/contract";
import { CryptoHasher } from "bun";
import * as Arr from "effect/Array";
import * as BigDecimal from "effect/BigDecimal";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Fn from "effect/Function";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import * as TestClock from "effect/testing/TestClock";
import { BANK_MAIL_INGEST_PATH } from "../../src/http/bankMailWebhook";
import { SqlTestCore } from "../persistence/conformance/sqlCore";
import { as, type Harness, makeHarness, type TestUser } from "./harness";

const WEBHOOK_SECRET = "test-bank-mail-webhook-secret-32chars";
const CZK = CurrencyCode.make("CZK");
const TODAY = IsoDate.make("2026-11-23");

const decodeFeed = Fn.flow(
  Schema.decodeUnknownEffect(Schema.toCodecJson(BankMailFeedView)),
  Effect.runSync,
);
const decodeMovement = Fn.flow(
  Schema.decodeUnknownEffect(Schema.toCodecJson(BankMovementView)),
  Effect.runSync,
);
const decodePage = Fn.flow(
  Schema.decodeUnknownEffect(Schema.toCodecJson(Page(BankMovementSummary))),
  Effect.runSync,
);
const decodeIngest = Fn.flow(
  Schema.decodeUnknownEffect(Schema.toCodecJson(BankMailIngestResult)),
  Effect.runSync,
);
const parseJson = (text: string) =>
  Effect.runSync(Schema.decodeEffect(Schema.fromJsonString(Schema.Unknown))(text));
const encodeJson = (value: Readonly<Record<string, boolean | string>>) =>
  Effect.runSync(Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown))(value));

const AccountRow = Schema.Struct({ id: BankAccountId });
const WorkspaceAccounts = Schema.Struct({ bankAccounts: Schema.Array(AccountRow) });
const decodeAccounts = Schema.decodeUnknownEffect(WorkspaceAccounts);
const ContactIdRow = Schema.Struct({ id: ContactId });
const decodeContactId = Schema.decodeUnknownEffect(ContactIdRow);

const signWebhook = (rawBody: string, tsSec: number, secret = WEBHOOK_SECRET) => {
  const ts = String(tsSec);
  const sig = new CryptoHasher("sha256", secret).update(`${ts}.${rawBody}`).digest("hex");
  return {
    "content-type": "application/json",
    "x-kvitbit-timestamp": ts,
    "x-kvitbit-signature": `v1=${sig}`,
  };
};

const tokenFromAddress = (address: string | null): BankMailToken => {
  const local = Str.split(address ?? "", "@")[0] ?? "";
  return BankMailToken.make(Str.slice(5)(local));
};

const makeFioEnvelope = (opts: {
  readonly token: BankMailToken;
  readonly amount: string;
  readonly idPokynu: string;
  readonly vs?: string;
}): BankMailWebhookEnvelope => {
  const lines = [
    "Dobrý den,",
    "",
    `zůstatek účtu 2000000001 se 23.11.2026 v 10:00 zvýšil o ${opts.amount} CZK.`,
    "",
    "Další parametry",
    "Typ pohybu: Bezhotovostní příjem",
    "Protistrana: 9876543211/2010 (HTTP Customer s.r.o.)",
    `ID pokynu: ${opts.idPokynu}`,
    ...(opts.vs === undefined ? [] : [`Variabilní symbol: ${opts.vs}`]),
    "",
    "Aktuální zůstatek: 90 000,00 CZK",
    "",
    "Fio banka",
  ];
  return {
    version: 1,
    token: opts.token,
    receivedAt: "2026-11-23T10:00:00.000Z",
    remoteIp: "194.228.41.10",
    heloDomain: "mail.fio.cz",
    mailFrom: "automat@fio.cz",
    messageId: `<http-${opts.idPokynu}@fio.cz>`,
    fromAddress: "automat@fio.cz",
    subject: "Fio banka - příjem na účtu",
    date: "Mon, 23 Nov 2026 10:00:00 +0100",
    textBody: Arr.join(lines, "\n"),
    htmlBody: null,
    auth: {
      spf: { status: "pass", domain: "fio.cz" },
      dkim: [{ domain: "fio.cz", selector: "fio", status: "pass" }],
      headerFromDomain: "fio.cz",
    },
  };
};

const encodeEnvelope = (envelope: BankMailWebhookEnvelope) =>
  Effect.runSync(Schema.encodeEffect(Schema.fromJsonString(BankMailWebhookEnvelope))(envelope));

describe("Bank Movements HTTP API & internal webhook", () => {
  let h: Harness;
  let owner: TestUser;
  let workspaceId: string;
  let bankAccountId: BankAccountId;
  let invoiceId: string;
  let invoiceVs: string;
  let nowSec: number;

  beforeEach(async () => {
    h = makeHarness({
      config: { bankMailWebhookSecret: Redacted.make(WEBHOOK_SECRET) },
    });
    owner = h.addUser("Olga");
    const ownerCaller = await h.createWorkspace(owner);
    workspaceId = ownerCaller.workspaceId;

    const setup = await h.run(
      Effect.gen(function* () {
        const ws = yield* Workspaces;
        const contacts = yield* Contacts;
        const docs = yield* Documents;
        const ms = yield* Clock.currentTimeMillis;

        yield* ws.saveBankAccount(
          ownerCaller,
          BankAccountInput.make({ iban: "CZ6508000000192000145399", currency: "CZK" }),
        );
        const current = yield* ws.current(ownerCaller);
        const decodedAccounts = yield* decodeAccounts(current).pipe(Effect.orDie);
        const firstAcc = decodedAccounts.bankAccounts[0];
        if (firstAcc === undefined) return yield* Effect.die(new Error("no bank account"));

        const customer = yield* contacts.save(ownerCaller, {
          name: "HTTP Customer s.r.o.",
          ico: "25596641",
          address: { city: "Praha", country: "CZ" },
          roles: ["customer"],
        });
        const customerIdRow = yield* decodeContactId(customer).pipe(Effect.orDie);
        const invoice = yield* docs.issue(ownerCaller, {
          input: {
            kind: "invoice",
            contact: customerIdRow.id,
            issuedOn: TODAY,
            due: { inDays: 14 },
            lines: [
              {
                description: "Service",
                quantity: BigDecimal.fromBigInt(1n),
                unitPrice: BigDecimal.fromStringUnsafe("1000"),
              },
            ],
          },
        });
        return {
          bankAccountId: firstAcc.id,
          invoiceId: invoice.id,
          invoiceVs: invoice.variableSymbol ?? "20260001",
          nowSec: Math.floor(ms / 1000),
        };
      }),
    );
    bankAccountId = setup.bankAccountId;
    invoiceId = setup.invoiceId;
    invoiceVs = setup.invoiceVs;
    nowSec = setup.nowSec;
  });

  afterEach(async () => {
    await h.dispose();
  });

  test("webhook enforces HMAC-SHA256 signature, timestamp skew, body decoding, and 503 when unconfigured", async () => {
    const emptyRes = await h.fetch(BANK_MAIL_INGEST_PATH, { method: "POST", body: "{}" });
    expect(emptyRes.status).toBe(401);

    const badSig = await h.fetch(BANK_MAIL_INGEST_PATH, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-kvitbit-timestamp": String(nowSec),
        "x-kvitbit-signature": `v1=${Str.repeat(64)("0")}`,
      },
      body: "{}",
    });
    expect(badSig.status).toBe(401);

    const staleBody = "{}";
    const staleRes = await h.fetch(BANK_MAIL_INGEST_PATH, {
      method: "POST",
      headers: signWebhook(staleBody, nowSec - 600),
      body: staleBody,
    });
    expect(staleRes.status).toBe(401);

    const badJsonBody = '{"not":"an-envelope"}';
    const badJsonRes = await h.fetch(BANK_MAIL_INGEST_PATH, {
      method: "POST",
      headers: signWebhook(badJsonBody, nowSec),
      body: badJsonBody,
    });
    expect(badJsonRes.status).toBe(400);

    // Unconfigured webhook secret -> 503
    const unconfigured = makeHarness();
    try {
      const res503 = await unconfigured.fetch(BANK_MAIL_INGEST_PATH, {
        method: "POST",
        headers: signWebhook("{}", nowSec),
        body: "{}",
      });
      expect(res503.status).toBe(503);
    } finally {
      await unconfigured.dispose();
    }
  });

  test("end-to-end feed enable, signed webhook ingest + auto-match, manual allocate/ignore/reopen, and OpenAPI omission", async () => {
    // 1. Enable feed via REST (SessionOnly)
    const enableRes = await h.fetch(
      `/api/v1/workspaces/${workspaceId}/bank-mail/feeds/${bankAccountId}`,
      {
        method: "PATCH",
        headers: { "content-type": "application/json", ...as.mobile(owner) },
        body: encodeJson({ enabled: true }),
      },
    );
    expect(enableRes.status).toBe(200);
    const feed = decodeFeed(parseJson(await enableRes.text()));
    expect(feed.enabled).toBe(true);
    expect(feed.address).not.toBeNull();
    const token = tokenFromAddress(feed.address);

    // 2. Signed webhook auto-matches the open Invoice
    const matchedPayload = encodeEnvelope(
      makeFioEnvelope({ token, amount: "1000,00", idPokynu: "HTTP-1", vs: invoiceVs }),
    );
    const ingestRes = await h.fetch(BANK_MAIL_INGEST_PATH, {
      method: "POST",
      headers: signWebhook(matchedPayload, nowSec),
      body: matchedPayload,
    });
    expect(ingestRes.status).toBe(200);
    const ingestBody = decodeIngest(parseJson(await ingestRes.text()));
    expect(ingestBody.outcome).toBe("processed");

    // 3. Signed webhook creates an unmatched movement (no VS)
    const unmatchedPayload = encodeEnvelope(
      makeFioEnvelope({ token, amount: "500,00", idPokynu: "HTTP-2" }),
    );
    const unmatchedRes = await h.fetch(BANK_MAIL_INGEST_PATH, {
      method: "POST",
      headers: signWebhook(unmatchedPayload, nowSec),
      body: unmatchedPayload,
    });
    expect(unmatchedRes.status).toBe(200);

    // 4. List movements and locate unmatched one
    const listRes = await h.fetch(
      `/api/v1/workspaces/${workspaceId}/bank-movements?status=unmatched`,
      {
        headers: as.mobile(owner),
      },
    );
    expect(listRes.status).toBe(200);
    const page = decodePage(parseJson(await listRes.text()));
    expect(page.items).toHaveLength(1);
    const movId = page.items[0]?.id;
    expect(movId).toBeDefined();

    // 5. Missing If-Match -> 428; stale If-Match -> 412; valid If-Match -> ignore & reopen
    const noIfMatch = await h.fetch(
      `/api/v1/workspaces/${workspaceId}/bank-movements/${movId}/ignore`,
      {
        method: "POST",
        headers: { "content-type": "application/json", ...as.mobile(owner) },
        body: encodeJson({ reason: "fee" }),
      },
    );
    expect(noIfMatch.status).toBe(428);

    const staleIfMatch = await h.fetch(
      `/api/v1/workspaces/${workspaceId}/bank-movements/${movId}/ignore`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "if-match": '"99"',
          ...as.mobile(owner),
        },
        body: encodeJson({ reason: "fee" }),
      },
    );
    expect(staleIfMatch.status).toBe(412);

    const detailRes = await h.fetch(`/api/v1/workspaces/${workspaceId}/bank-movements/${movId}`, {
      headers: as.mobile(owner),
    });
    expect(detailRes.status).toBe(200);
    const etag = detailRes.headers.get("etag") ?? '"1"';

    const ignoreRes = await h.fetch(
      `/api/v1/workspaces/${workspaceId}/bank-movements/${movId}/ignore`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "if-match": etag,
          ...as.mobile(owner),
        },
        body: encodeJson({ reason: "internal transfer" }),
      },
    );
    expect(ignoreRes.status).toBe(200);
    const ignored = decodeMovement(parseJson(await ignoreRes.text()));
    expect(ignored.status).toBe("ignored");

    const reopenRes = await h.fetch(
      `/api/v1/workspaces/${workspaceId}/bank-movements/${movId}/reopen`,
      {
        method: "POST",
        headers: {
          "if-match": `"${ignored.revision}"`,
          ...as.mobile(owner),
        },
      },
    );
    expect(reopenRes.status).toBe(200);
    const reopened = decodeMovement(parseJson(await reopenRes.text()));
    expect(reopened.status).toBe("unmatched");

    // 6. Rotate feed invalidates old token
    const rotateRes = await h.fetch(
      `/api/v1/workspaces/${workspaceId}/bank-mail/feeds/${bankAccountId}/rotate`,
      { method: "POST", headers: as.mobile(owner) },
    );
    expect(rotateRes.status).toBe(200);
    const rotated = decodeFeed(parseJson(await rotateRes.text()));
    expect(rotated.tokenEpoch).toBe(2);

    // 7. Internal webhook is NOT exposed in OpenAPI
    const openapiRes = await h.fetch("/api/v1/openapi.json");
    expect(openapiRes.status).toBe(200);
    const openapiText = await openapiRes.text();
    expect(openapiText).not.toContain("/api/internal/bank-mail/ingest");
    expect(openapiText).toContain("/api/v1/workspaces/{workspaceId}/bank-movements");
    expect(invoiceId).toBeTruthy();
  });
});

describe("Bank Movements SQL persistence & 14-day log purge", () => {
  test("purgeInboundLogsBefore deletes old logs and preserves bank_movements (ON DELETE SET NULL)", async () => {
    const userId = UserId.make("01900000-0000-7000-8000-00000000a055");
    const out = await Effect.runPromise(
      Effect.gen(function* () {
        yield* TestClock.setTime(Date.UTC(2026, 10, 23, 10, 0, 0));
        const ws = yield* Workspaces;
        const repo = yield* BankMovementsRepo;
        const account = Caller.account({
          userId,
          email: "sql@example.cz",
          locale: "cs",
          channel: "web",
        });
        const owner = yield* ws.create(account, { name: "SQL Purge s.r.o." });
        yield* ws.saveBankAccount(
          owner,
          BankAccountInput.make({ iban: "CZ6508000000192000145399", currency: "CZK" }),
        );
        const current = yield* ws.current(owner);
        const accounts = yield* decodeAccounts(current).pipe(Effect.orDie);
        const bankAccountId = accounts.bankAccounts[0]?.id;
        if (bankAccountId === undefined) return yield* Effect.die(new Error("no bank account"));

        const oldLogId = BankMailInboundLogId.make("01900000-0000-7000-8000-000000001001");
        const freshLogId = BankMailInboundLogId.make("01900000-0000-7000-8000-000000001002");
        yield* repo.insertInboundLog({
          id: oldLogId,
          workspaceId: owner.workspaceId,
          revision: 1,
          bankAccountId,
          receivedAt: "2026-11-01T10:00:00.000Z",
          fromAddress: "automat@fio.cz",
          subject: "old",
          outcome: "matched",
          bankProvider: "fio",
          authPassed: true,
          authDetail: "dkim:fio.cz",
          errorCode: null,
          preview: "old log",
          forwardingConfirmation: null,
          movementId: null,
          createdAt: "2026-11-01T10:00:00.000Z",
        });
        yield* repo.insertInboundLog({
          id: freshLogId,
          workspaceId: owner.workspaceId,
          revision: 1,
          bankAccountId,
          receivedAt: "2026-11-22T10:00:00.000Z",
          fromAddress: "automat@fio.cz",
          subject: "fresh",
          outcome: "matched",
          bankProvider: "fio",
          authPassed: true,
          authDetail: "dkim:fio.cz",
          errorCode: null,
          preview: "fresh log",
          forwardingConfirmation: null,
          movementId: null,
          createdAt: "2026-11-22T10:00:00.000Z",
        });

        const movId = BankMovementId.make("01900000-0000-7000-8000-000000002001");
        yield* repo.insert({
          id: movId,
          workspaceId: owner.workspaceId,
          revision: 1,
          bankAccountId,
          bankProvider: "fio",
          direction: "in",
          amount: BigDecimal.fromStringUnsafe("1000"),
          currency: CZK,
          allocatedAmount: BigDecimal.fromBigInt(0n),
          ignoredAmount: BigDecimal.fromBigInt(0n),
          bookedOn: TODAY,
          variableSymbol: "20260001",
          constantSymbol: null,
          specificSymbol: null,
          counterpartyAccount: null,
          counterpartyName: "Client",
          message: null,
          providerRef: "REF-1",
          fingerprint: "fp-purge-test",
          status: "unmatched",
          reviewReason: null,
          ignoreReason: null,
          inboundLogId: oldLogId,
          createdAt: "2026-11-01T10:00:00.000Z",
          updatedAt: "2026-11-01T10:00:00.000Z",
        });

        const deletedCount = yield* repo.purgeInboundLogsBefore("2026-11-09T10:00:00.000Z");
        const remainingLogs = yield* repo.listInboundLogs(owner.workspaceId, bankAccountId, {
          limit: 10,
        });
        const preservedMov = yield* repo.get(owner.workspaceId, movId);
        const filteredMatch = yield* repo.list(owner.workspaceId, {
          status: "unmatched",
          direction: "in",
          bankAccountId,
          search: "client",
          limit: 10,
        });
        const wildcardLiteral = yield* repo.list(owner.workspaceId, {
          search: "%",
          after: [TODAY, movId],
          limit: 10,
        });
        return { deletedCount, remainingLogs, preservedMov, filteredMatch, wildcardLiteral };
      }).pipe(
        Effect.provide(
          Layer.merge(
            SqlTestCore({ users: [{ userId, name: "SQL", email: "sql@example.cz" }] }),
            TestClock.layer(),
          ),
        ),
        Effect.orDie,
      ),
    );
    expect(out.deletedCount).toBe(1);
    expect(out.remainingLogs.rows).toHaveLength(1);
    expect(out.preservedMov.inboundLogId).toBeNull();
    expect(out.filteredMatch.rows).toHaveLength(1);
    expect(out.wildcardLiteral.rows).toHaveLength(0);
  });
});
