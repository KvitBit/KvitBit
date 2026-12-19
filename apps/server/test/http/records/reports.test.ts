import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { PaymentsModule, ReportsModule } from "@kvitbit/core";
import { ExportJobs as RuntimeExportJobs } from "@kvitbit/core/runtime";
import {
  ContactId,
  Contacts,
  CurrencyCode,
  type DocumentId,
  Documents,
  ExportId,
  IsoDate,
  type MemberCaller,
  MoneyMath,
  Payments,
  TaxExportView,
} from "@kvitbit/domain/contract";
import { BlobStorage } from "@kvitbit/domain/ports";
import * as Arr from "effect/Array";
import * as BigDecimal from "effect/BigDecimal";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as Str from "effect/String";
import * as TestClock from "effect/testing/TestClock";
import { captureAnalytics } from "../../analytics-fixture";
import { as, type Harness, json, makeHarness, TEST_NOW, type TestUser } from "../harness";

let h: Harness;
let owner: TestUser;
let member: MemberCaller;
let wsBase: string;
let invoiceId: DocumentId;
let analytics: ReturnType<typeof captureAnalytics>;

beforeEach(async () => {
  analytics = captureAnalytics();
  h = makeHarness({
    analytics: analytics.layer,
    fixings: [
      {
        fixingDate: IsoDate.make("2026-11-23"),
        sequence: 226,
        rates: [
          {
            code: CurrencyCode.make("EUR"),
            quantity: 1,
            rate: BigDecimal.fromStringUnsafe("25.15"),
          },
        ],
      },
    ],
  });
  await h.run(TestClock.setTime(TEST_NOW));
  owner = h.addUser("Olga");
  member = await h.createWorkspace(owner);
  wsBase = `/api/v1/workspaces/${member.workspaceId}`;

  invoiceId = await h.run(
    Effect.gen(function* () {
      const contacts = yield* Contacts;
      const documents = yield* Documents;
      const contact = yield* contacts.save(member, {
        name: "Odběratel a.s.",
        ico: "25596641",
        address: { city: "Brno", country: "CZ" },
        roles: ["customer"],
      });
      const contactId = yield* Schema.decodeUnknownEffect(ContactId)(contact["id"]);
      const invoice = yield* documents.issue(member, {
        input: {
          kind: "invoice",
          contact: contactId,
          issuedOn: IsoDate.make("2026-11-20"),
          due: { inDays: 2 },
          lines: [
            {
              description: "Služba",
              quantity: BigDecimal.fromStringUnsafe("1"),
              unitPrice: BigDecimal.fromStringUnsafe("2000.00"),
            },
          ],
        },
      });
      return invoice.id;
    }),
  );
});

afterEach(async () => {
  await h.dispose();
});

describe("reports group", () => {
  test("dashboard, run (with and without groupBy), and export (csv and pdf)", async () => {
    const payment = await h.run(
      Effect.flatMap(Payments, (payments) =>
        payments.record(member, {
          target: { document: invoiceId },
          amount: MoneyMath.make(BigDecimal.fromStringUnsafe("500"), CurrencyCode.make("CZK")),
        }),
      ),
    );
    const paymentView = await Effect.runPromise(
      Schema.decodeUnknownEffect(PaymentsModule.PaymentViewData)(payment.payment),
    );
    const dash = await h.fetch(`${wsBase}/reports/dashboard?from=2026-11-01&to=2026-11-30`, {
      headers: as.mobile(owner),
    });
    expect(dash.status).toBe(200);
    const dashBody = Schema.decodeUnknownEffect(
      Schema.Struct({
        period: Schema.Unknown,
        revenue: Schema.Struct({ currency: Schema.String }),
        cashflow: Schema.Array(Schema.Unknown),
        overdueDocuments: Schema.Array(
          Schema.Struct({
            id: Schema.String,
            daysOverdue: Schema.Int,
            outstanding: Schema.Struct({ amount: Schema.String, currency: Schema.String }),
          }),
        ),
        recentActivity: Schema.Array(
          Schema.Struct({
            id: Schema.String,
            kind: Schema.String,
            at: Schema.String,
            document: Schema.Struct({ id: Schema.String }),
          }),
        ),
      }),
    )(await dash.json()).pipe(Effect.runSync);
    expect(dashBody.period).toEqual({ from: "2026-11-01", to: "2026-11-30" });
    expect(dashBody.revenue.currency).toBe("CZK");
    expect(dashBody.cashflow.length).toBe(12);
    expect(dashBody.overdueDocuments).toEqual([
      { id: invoiceId, daysOverdue: 1, outstanding: { amount: "1500", currency: "CZK" } },
    ]);
    expect(dashBody.recentActivity).toEqual([
      {
        id: paymentView.id,
        kind: "paid",
        at: "2026-11-23T09:00:00.000Z",
        document: { id: invoiceId },
      },
    ]);

    const rev = await h.fetch(
      `${wsBase}/reports/revenue?from=2026-11-01&to=2026-11-30&groupBy=month`,
      { headers: as.mobile(owner) },
    );
    expect(rev.status).toBe(200);
    const period = { from: "2026-11-01", to: "2026-11-30" };
    const zero = { amount: "0", currency: "CZK" };
    const invoiceTotal = { amount: "2000", currency: "CZK" };
    const revenueTotals = { count: 1, net: invoiceTotal, vat: zero, gross: invoiceTotal };
    expect(await rev.json()).toEqual({
      report: "revenue",
      period,
      groupBy: "month",
      rows: [
        {
          key: "2026-11",
          group: { _tag: "Month", month: "2026-11" },
          label: null,
          original: null,
          ...revenueTotals,
        },
      ],
      totals: revenueTotals,
    });

    const vat = await h.fetch(`${wsBase}/reports/vat_summary?from=2026-11-01&to=2026-11-30`, {
      headers: as.mobile(owner),
    });
    expect(vat.status).toBe(200);
    expect(await vat.json()).toEqual({
      report: "vat_summary",
      incomplete: 0,
      period,
      output: [
        {
          month: "2026-11",
          ratePercent: "0",
          treatment: "outside_scope",
          base: invoiceTotal,
          vat: zero,
          documents: [{ _tag: "Document", id: invoiceId }],
        },
      ],
      input: [],
      totals: { output: zero, input: zero, payable: zero },
    });

    const csv = await h.fetch(
      `${wsBase}/reports/revenue/export?format=csv&from=2026-11-01&to=2026-11-30`,
      { headers: as.mobile(owner) },
    );
    expect(csv.status).toBe(200);
    expect(csv.headers.get("content-type")).toBe("text/csv; charset=utf-8");
    expect(csv.headers.get("content-disposition")).toStartWith("attachment; filename=");
    expect(csv.headers.get("x-content-type-options")).toBe("nosniff");
    expect(csv.headers.get("cache-control")).toBe("private, no-store");
    expect((await csv.text()).length).toBeGreaterThan(0);

    const pdf = await h.fetch(
      `${wsBase}/reports/revenue/export?format=pdf&from=2026-11-01&to=2026-11-30`,
      { headers: as.mobile(owner) },
    );
    expect(pdf.status).toBe(200);
    expect(pdf.headers.get("content-type")).toBe("application/pdf");
    expect(pdf.headers.get("content-disposition")).toStartWith("attachment; filename=");
    expect((await pdf.arrayBuffer()).byteLength).toBeGreaterThan(0);
    expect(analytics.capture.mock.calls).toEqual([
      [
        {
          event: "report_generated",
          distinctId: owner.id,
          properties: { workspaceId: member.workspaceId, channel: "mobile" },
        },
      ],
      [
        {
          event: "report_generated",
          distinctId: owner.id,
          properties: { workspaceId: member.workspaceId, channel: "mobile" },
        },
      ],
      [
        {
          event: "report_exported",
          distinctId: owner.id,
          properties: { workspaceId: member.workspaceId, report: "revenue", format: "csv" },
        },
      ],
      [
        {
          event: "report_exported",
          distinctId: owner.id,
          properties: { workspaceId: member.workspaceId, report: "revenue", format: "pdf" },
        },
      ],
    ]);
  });

  test("fxRate returns CNB fixing for seeded currency and 422 for missing rate", async () => {
    const eur = await h.fetch(`${wsBase}/fx-rates/EUR?on=2026-11-23`, {
      headers: as.mobile(owner),
    });
    expect(eur.status).toBe(200);
    const body = await eur.json();
    expect(body).toEqual({
      currency: "EUR",
      rate: "25.15",
      quantity: 1,
      fixingDate: "2026-11-23",
      source: "cnb",
    });

    const missing = await h.fetch(`${wsBase}/fx-rates/USD?on=2026-11-23`, {
      headers: as.mobile(owner),
    });
    expect(missing.status).toBe(422);
    expect(
      Schema.decodeUnknownEffect(
        Schema.Struct({ issues: Schema.Array(Schema.Struct({ code: Schema.String })) }),
      )(await missing.json()).pipe(Effect.runSync).issues[0]?.code,
    ).toBe("fx.rate_missing");
  });

  test("startExport (202 + Idempotency-Key), getExport, and exportFile (409 while running, 200 ZIP when ready)", async () => {
    const started = await h.fetch(`${wsBase}/exports`, {
      method: "POST",
      headers: { ...as.mobile(owner), "idempotency-key": "export-key-0001" },
    });
    expect(started.status).toBe(202);
    const startedBody = await started.json();
    const job = Schema.decodeUnknownEffect(Schema.Struct({ id: ExportId, status: Schema.String }))(
      startedBody,
    ).pipe(Effect.runSync);
    expect(job.status).toBe("running");

    const replay = await h.fetch(`${wsBase}/exports`, {
      method: "POST",
      headers: { ...as.mobile(owner), "idempotency-key": "export-key-0001" },
    });
    expect(replay.status).toBe(202);
    expect(replay.headers.get("idempotent-replayed")).toBe("true");
    expect(await replay.json()).toEqual(startedBody);

    const status = await h.fetch(`${wsBase}/exports/${job.id}`, { headers: as.mobile(owner) });
    expect(status.status).toBe(200);
    expect(await status.json()).toEqual(startedBody);

    const notReady = await h.fetch(`${wsBase}/exports/${job.id}/file`, {
      headers: as.mobile(owner),
    });
    expect(notReady.status).toBe(409);

    // Complete the export job and upload its ZIP blob in TestCore
    const zipBytes = new Uint8Array([
      0x50, 0x4b, 0x05, 0x06, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
    ]);
    await h.run(
      Effect.gen(function* () {
        const blobs = yield* BlobStorage;
        const jobs = yield* RuntimeExportJobs;
        const key = ReportsModule.exportBlobKey(member.workspaceId, job.id);
        yield* blobs.put(key, Stream.make(zipBytes), {
          contentType: "application/zip",
          maxBytes: 1024 * 1024,
        });
        yield* jobs.finish(member.workspaceId, job.id, zipBytes.byteLength);
      }),
    );

    const readyFile = await h.fetch(`${wsBase}/exports/${job.id}/file`, {
      headers: as.mobile(owner),
    });
    expect(readyFile.status).toBe(200);
    expect(readyFile.headers.get("content-type")).toBe("application/zip");
    expect(readyFile.headers.get("content-disposition")).toStartWith("attachment; filename=");
    expect(readyFile.headers.get("x-content-type-options")).toBe("nosniff");
    expect(readyFile.headers.get("cache-control")).toBe("private, no-store");
    expect(new Uint8Array(await readyFile.arrayBuffer())).toEqual(zipBytes);

    const unknown = await h.fetch(`${wsBase}/exports/01900000-0000-7000-8000-000000000099`, {
      headers: as.mobile(owner),
    });
    expect(unknown.status).toBe(404);
  });

  describe("EPO tax exports", () => {
    const issueCode = async (res: Response) =>
      Schema.decodeUnknownEffect(
        Schema.Struct({
          issues: Schema.Array(
            Schema.Struct({ code: Schema.String, params: Schema.optional(Schema.Unknown) }),
          ),
        }),
      )(await res.json()).pipe(Effect.runSync).issues[0];

    const setTaxpayerDic = async () => {
      const ws = await h.fetch(wsBase, { headers: as.mobile(owner) });
      const etag = ws.headers.get("etag") ?? "";
      const patched = await h.fetch(`${wsBase}/issuing-entity`, {
        ...json({ dic: "CZ25596641" }),
        method: "PATCH",
        headers: { "content-type": "application/json", "if-match": etag, ...as.mobile(owner) },
      });
      return patched.status;
    };

    const taxExport = (path: string, body: Schema.Json) =>
      h.fetch(`${wsBase}/tax-exports/${path}`, {
        ...json(body),
        method: "POST",
        headers: { "content-type": "application/json", ...as.mobile(owner) },
      });

    test("preview returns the TaxExportView for a POST body", async () => {
      const res = await taxExport("DPHDP3/preview", {
        year: 2026,
        month: 11,
        office: "451",
        subjectType: "P",
      });
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body).toMatchObject({
        form: "DPHDP3",
        period: { year: 2026, month: 11, quarter: null, from: "2026-11-01", to: "2026-11-30" },
        filename: "DPHDP3-2026-11.xml",
        blocked: true,
      });
      // The wire carries Money amounts as strings: decode with the JSON codec.
      const view = Schema.decodeUnknownEffect(Schema.toCodecJson(TaxExportView))(body).pipe(
        Effect.runSync,
      );
      expect(view.summary).toBeArray();
      if (view.form !== "DPHDP3") throw new Error(`Expected DPHDP3, got ${view.form}`);
      expect(view.dphdp3Rows).toEqual([]);
      expect(view.dphdp3Purchases).toEqual([]);
      const legacy = await h.fetch(
        `${wsBase}/tax-exports/DPHDP3/preview?year=2026&month=11&office=451`,
        { headers: as.mobile(owner) },
      );
      expect(legacy.status).toBe(200);
      const legacyView = await legacy.json();
      expect(legacyView).not.toHaveProperty("dphdp3Rows");
      expect(legacyView).not.toHaveProperty("dphdp3Purchases");
      expect(view.warnings).toContainEqual({ code: "missing_taxpayer_dic", severity: "error" });
    });

    test("corrective DPHDP3 preview fields match the downloaded XML", async () => {
      expect(await setTaxpayerDic()).toBe(200);
      const input = {
        year: 2026,
        month: 10,
        office: "451",
        filingType: "D",
        discoveredOn: "2026-11-20",
        previousFilings: [
          '<Pisemnost><DPHDP3><VetaD dapdph_forma="B" rok="2026" mesic="10"/><VetaP dic="25596641"/><Veta1 obrat23="100" dan23="21"/><Veta6 dan_zocelk="21" dano_da="21"/></DPHDP3></Pisemnost>',
        ],
      };
      const res = await taxExport("DPHDP3/preview", input);
      expect(res.status).toBe(200);
      const view = await Schema.decodeUnknownPromise(Schema.toCodecJson(TaxExportView))(
        await res.json(),
      );
      expect(view.blocked).toBe(false);
      if (view.form !== "DPHDP3") throw new Error(`Expected DPHDP3, got ${view.form}`);
      expect(view.dphdp3Rows).toMatchObject([
        { row: 1, column: "base", valueCzk: "-100" },
        { row: 1, column: "tax", valueCzk: "-21" },
        { row: 62, column: "total", valueCzk: "-21" },
        { row: 66, column: "total", valueCzk: "-21" },
      ]);
      const file = await taxExport("DPHDP3", input);
      expect(file.status).toBe(200);
      const lines = Str.split(await file.text(), "\n");
      for (const field of view.dphdp3Rows ?? []) {
        const line = Option.getOrThrow(Arr.findFirst(lines, Str.includes(`<${field.record} `)));
        expect(line).toContain(` ${field.attribute}="${field.valueCzk}"`);
      }
    });

    test("download is 422 tax_export_blocked while the preview has an error", async () => {
      const res = await taxExport("DPHDP3", { year: 2026, month: 11, office: "451" });
      expect(res.status).toBe(422);
      expect(await issueCode(res)).toMatchObject({
        code: "report.export_invalid",
        params: { reason: "tax_export_blocked" },
      });
      expect(analytics.capture.mock.calls).toEqual([]);
    });

    test("download streams UTF-8 XML as an attachment once unblocked", async () => {
      expect(await setTaxpayerDic()).toBe(200);
      const res = await taxExport("DPHKH1", {
        year: 2026,
        quarter: 3,
        office: "452",
        workplace: "2103",
      });
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toBe("application/xml; charset=utf-8");
      expect(res.headers.get("content-disposition")).toStartWith(
        'attachment; filename="DPHKH1-2026-Q3.xml"',
      );
      expect(res.headers.get("cache-control")).toBe("private, no-store");
      expect(await res.text()).toStartWith("<?xml");
      expect(analytics.capture.mock.calls).toEqual([
        [
          {
            event: "issuing_entity_updated",
            distinctId: owner.id,
            properties: { workspaceId: member.workspaceId, channel: "mobile" },
          },
        ],
        [
          {
            event: "tax_export_downloaded",
            distinctId: owner.id,
            properties: { workspaceId: member.workspaceId, form: "DPHKH1" },
          },
        ],
      ]);
    });

    test("bad periods and unknown codes are 422", async () => {
      const both = await taxExport("DPHDP3/preview", {
        year: 2026,
        month: 11,
        quarter: 4,
        office: "451",
      });
      expect(both.status).toBe(422);
      expect(await issueCode(both)).toMatchObject({ code: "report.export_invalid" });

      const monthly = await taxExport("DPFDP7/preview", { year: 2025, month: 1, office: "451" });
      expect(monthly.status).toBe(422);

      const office = await taxExport("DPHDP3/preview", { year: 2026, month: 11, office: "999" });
      expect(office.status).toBe(422);

      const mismatch = await taxExport("DPHKH1", {
        year: 2026,
        quarter: 3,
        office: "452",
        workplace: "2001",
      });
      expect(mismatch.status).toBe(422);
      expect(await issueCode(mismatch)).toMatchObject({
        code: "report.export_invalid",
        params: { reason: "office_mismatch" },
      });

      const form = await taxExport("DPXXX/preview", { year: 2026, month: 11, office: "451" });
      expect(form.status).toBe(422);
    });
    test("a corrective preview reads the earlier filings from the body", async () => {
      const res = await taxExport("DPHSHV/preview", {
        year: 2026,
        month: 11,
        office: "451",
        filingType: "N",
        previousFilings: ["<Pisemnost/>"],
      });
      expect(res.status).toBe(200);
      const view = Schema.decodeUnknownEffect(Schema.toCodecJson(TaxExportView))(
        await res.json(),
      ).pipe(Effect.runSync);
      expect(view.warnings).toContainEqual({
        code: "previous_filing_invalid",
        severity: "error",
        subject: "1",
      });
      expect(view.blocked).toBe(true);

      // Earlier files may take the body past the general 1 MB JSON limit.
      const large = await taxExport("DPHSHV/preview", {
        year: 2026,
        month: 11,
        office: "451",
        filingType: "N",
        previousFilings: Array.from(
          { length: 4 },
          () => `<Pisemnost/>${Str.repeat(400 * 1024)(" ")}`,
        ),
      });
      expect(large.status).toBe(200);

      const unused = await taxExport("DPHDP3/preview", {
        year: 2026,
        month: 11,
        office: "451",
        discoveredOn: "2026-12-01",
      });
      expect(unused.status).toBe(422);
      expect(await issueCode(unused)).toMatchObject({
        code: "report.export_invalid",
        params: { reason: "not_applicable" },
      });
    });

    test("the deprecated GET aliases serve the same export from a query string", async () => {
      expect(await setTaxpayerDic()).toBe(200);
      const get = (path: string) =>
        h.fetch(`${wsBase}/tax-exports/${path}`, { headers: as.mobile(owner) });
      const query = "year=2026&quarter=3&office=452&workplace=2103";
      const preview = await get(`DPHKH1/preview?${query}`);
      expect(preview.status).toBe(200);
      expect(preview.headers.get("deprecation")).toStartWith("@");
      const posted = await taxExport("DPHKH1/preview", {
        year: 2026,
        quarter: 3,
        office: "452",
        workplace: "2103",
      });
      expect(posted.headers.get("deprecation")).toBeNull();
      const legacyView = Schema.decodeUnknownEffect(Schema.JsonObject)(await preview.json()).pipe(
        Effect.runSync,
      );
      expect(legacyView).not.toHaveProperty("dphkh1A2");
      expect(await posted.json()).toEqual({ ...legacyView, dphkh1A2: [] });

      const file = await get(`DPHKH1?${query}`);
      expect(file.status).toBe(200);
      expect(file.headers.get("content-type")).toBe("application/xml; charset=utf-8");
      expect(file.headers.get("deprecation")).toStartWith("@");
      expect(await file.text()).toStartWith("<?xml");

      const bad = await get("DPHDP3/preview?year=2026&month=11&quarter=4&office=451");
      expect(bad.status).toBe(422);

      // Corrective filings carry earlier files and dates only in the POST body.
      const shv = "year=2026&month=11&office=451&filingType=N";
      const [shvPreview, shvFile] = await Promise.all([
        get(`DPHSHV/preview?${shv}`),
        get(`DPHSHV?${shv}`),
      ]);
      expect([shvPreview.status, shvFile.status]).toEqual([422, 422]);
      const issue = {
        code: "request.malformed",
        params: { reason: "corrective_filing_requires_post" },
      };
      expect(await Promise.all([issueCode(shvPreview), issueCode(shvFile)])).toMatchObject([
        issue,
        issue,
      ]);

      // A filing type the form lacks keeps the core's own rejection.
      const unsupported = await get("DPHDP3/preview?year=2026&month=11&office=451&filingType=N");
      expect(unsupported.status).toBe(422);
      expect(await issueCode(unsupported)).not.toMatchObject({
        params: { reason: "corrective_filing_requires_post" },
      });
    });
  });
});
