import { readFile } from "node:fs/promises";
import { inflateRawSync } from "node:zlib";
import { type APIResponse, type Download, expect, type Page, test } from "@playwright/test";
import * as Schema from "effect/Schema";
import { loadE2EEnvironment } from "../env";
import {
  type BootstrappedUser,
  bootstrapContact,
  bootstrapIssuedDocument,
  bootstrapWorkspace,
  loadSharedUser,
  openSignedInContext,
} from "../helpers/bootstrap";
import { decodeJson, IdNumberSchema, IdSchema } from "../helpers/decode";
import { extractPdfText, normalizeSpaces } from "../helpers/pdf";
import { waitForUiSdk } from "../helpers/ui-sdk";

const env = loadE2EEnvironment();
const exportButtonPattern = /^(Export|Exportovat)$/i;
const startExportPattern = /Start workspace export/i;
const downloadExportPattern = /Download workspace export/i;
const downloadReportPattern = /^Download$/i;
const mostOverduePattern = /Most overdue|Nejdéle po splatnosti/;
const recentActivityPattern = /Recent activity|Nedávná aktivita/;
const zipFilenamePattern = /\.zip$/i;
const zipPdfEntryPattern = /^pdfs\/.+\.pdf$/;
const ZIP_LOCAL_MAGIC = Buffer.from([0x50, 0x4b, 0x03, 0x04]);
const DAY_MS = 86_400_000;
const BOM = "\uFEFF";
const LINE_BREAK = /\r?\n/;
const cashflowChartPattern = /Bar chart of incoming and outgoing cashflow/;

// --- Calendar ---------------------------------------------------------------------------------
// The server decides "today" in Europe/Prague. The fixture stays inside the current Prague year
// and never after today, except on 1 January when d4 must be issued and due in the prior year so
// it is genuinely overdue (dueOn >= issuedOn and dueOn < today).

const pragueDay = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Europe/Prague",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

const utcMs = (iso: string): number => Date.parse(`${iso}T00:00:00Z`);
const addDays = (iso: string, days: number): string =>
  new Date(utcMs(iso) + days * DAY_MS).toISOString().slice(0, 10);
const daysBetween = (from: string, to: string): number =>
  Math.round((utcMs(to) - utcMs(from)) / DAY_MS);
const monthOf = (iso: string): string => iso.slice(0, 7);

// --- Fixture ----------------------------------------------------------------------------------

/**
 * #311's multi-document CZK vat_payer fixture. Credit notes are issued on the run date (their
 * tax point alone can be backdated), so revenue by month follows `issuedOn` and VAT follows the
 * tax point.
 */
const buildCalendar = (today: string) => {
  const year = today.slice(0, 4);
  const yearStart = `${year}-01-01`;
  const daysAgo = (days: number): string => {
    const date = addDays(today, -days);
    return date < yearStart ? yearStart : date;
  };
  const d1Issue = daysAgo(50);
  // Keep d4 overdue even on 1 January (core requires dueOn >= issuedOn, and overdue needs dueOn < today).
  const d4Issue = today === yearStart ? addDays(today, -15) : daysAgo(60);
  const d4Due = today === yearStart ? addDays(today, -1) : daysAgo(46);
  return {
    today,
    year,
    yearStart,
    d1: { issue: d1Issue, due: addDays(d1Issue, 14), paidOn: daysAgo(20) },
    d4: { issue: d4Issue, due: d4Due, paidOn: daysAgo(30) },
    d2: { correctedOn: daysAgo(40) },
    // Not due for another 14 days, so it stays in the `not_due` bucket.
    d3: { issue: today, due: addDays(today, 14) },
    e1: {
      issuedOn: daysAgo(45),
      taxableSupplyOn: daysAgo(40),
      dueOn: daysAgo(30),
      paidOn: daysAgo(35),
    },
  };
};
type Calendar = ReturnType<typeof buildCalendar>;

interface Amounts {
  readonly count: number;
  readonly net: number;
  readonly vat: number;
  readonly gross: number;
}
interface Flow {
  readonly in: number;
  readonly out: number;
  readonly net: number;
}
interface VatMonth {
  readonly base: number;
  readonly vat: number;
  readonly documents: number;
}

const vat21 = (net: number): number => (net * 21) / 100;

const addTo = <A>(
  into: Record<string, A>,
  key: string,
  value: A,
  merge: (left: A, right: A) => A,
): void => {
  const current = into[key];
  into[key] = current === undefined ? value : merge(current, value);
};

const revenueByMonth = (c: Calendar): Record<string, Amounts> => {
  const rows: Record<string, Amounts> = {};
  const events = [
    [c.d1.issue, 10000],
    [c.d4.issue, 20000],
    [c.today, -5000],
  ] as const;
  for (const [issuedOn, net] of events) {
    if (!issuedOn.startsWith(`${c.year}-`)) continue;
    const amounts = { count: 1, net, vat: vat21(net), gross: net + vat21(net) };
    addTo(rows, monthOf(issuedOn), amounts, (a, b) => ({
      count: a.count + b.count,
      net: a.net + b.net,
      vat: a.vat + b.vat,
      gross: a.gross + b.gross,
    }));
  }
  return rows;
};

const revenueTotals = (c: Calendar): Amounts =>
  Object.values(revenueByMonth(c)).reduce(
    (acc, row) => ({
      count: acc.count + row.count,
      net: acc.net + row.net,
      vat: acc.vat + row.vat,
      gross: acc.gross + row.gross,
    }),
    { count: 0, net: 0, vat: 0, gross: 0 },
  );

const cashflowByMonth = (c: Calendar): Record<string, Flow> => {
  const rows: Record<string, Flow> = {};
  const events = [
    [c.d1.paidOn, 12100, 0],
    [c.d4.paidOn, 5000, 0],
    [c.e1.paidOn, 0, 1210],
  ] as const;
  for (const [paidOn, inAmount, outAmount] of events) {
    const flow = { in: inAmount, out: outAmount, net: inAmount - outAmount };
    addTo(rows, monthOf(paidOn), flow, (a, b) => ({
      in: a.in + b.in,
      out: a.out + b.out,
      net: a.net + b.net,
    }));
  }
  return rows;
};

const outputVatByMonth = (c: Calendar): Record<string, VatMonth> => {
  const rows: Record<string, VatMonth> = {};
  const events = [
    [c.d1.issue, 10000],
    [c.d4.issue, 20000],
    [c.d2.correctedOn, -5000],
  ] as const;
  for (const [taxPoint, base] of events) {
    if (!taxPoint.startsWith(`${c.year}-`)) continue;
    addTo(rows, monthOf(taxPoint), { base, vat: vat21(base), documents: 1 }, (a, b) => ({
      base: a.base + b.base,
      vat: a.vat + b.vat,
      documents: a.documents + b.documents,
    }));
  }
  return rows;
};

const outputVatTotal = (c: Calendar): number =>
  Object.values(outputVatByMonth(c)).reduce((sum, row) => sum + row.vat, 0);

const agingBucket = (daysOverdue: number): string => {
  if (daysOverdue <= 0) return "not_due";
  if (daysOverdue <= 30) return "1_30";
  if (daysOverdue <= 60) return "31_60";
  if (daysOverdue <= 90) return "61_90";
  return "over_90";
};

// --- API shapes -------------------------------------------------------------------------------

const MoneySchema = Schema.Struct({ currency: Schema.String, amount: Schema.String });
const AmountRowSchema = Schema.Struct({
  key: Schema.String,
  count: Schema.Number,
  net: MoneySchema,
  vat: MoneySchema,
  gross: MoneySchema,
});
const AmountReportSchema = Schema.Struct({
  rows: Schema.Array(AmountRowSchema),
  totals: Schema.Struct({
    count: Schema.Number,
    net: MoneySchema,
    vat: MoneySchema,
    gross: MoneySchema,
  }),
  incomplete: Schema.optional(Schema.Number),
});
const FlowPointSchema = Schema.Struct({
  month: Schema.String,
  in: MoneySchema,
  out: MoneySchema,
  net: MoneySchema,
});
const CashflowReportSchema = Schema.Struct({
  points: Schema.Array(FlowPointSchema),
  totals: Schema.Struct({ in: MoneySchema, out: MoneySchema, net: MoneySchema }),
});
const ReceivableSchema = Schema.Struct({
  id: Schema.String,
  number: Schema.NullOr(Schema.String),
  dueOn: Schema.NullOr(Schema.String),
  daysOverdue: Schema.Number,
  outstanding: MoneySchema,
});
const ReceivablesReportSchema = Schema.Struct({
  asOf: Schema.String,
  buckets: Schema.Array(
    Schema.Struct({
      bucket: Schema.String,
      count: Schema.Number,
      total: MoneySchema,
      documents: Schema.Array(ReceivableSchema),
    }),
  ),
  total: MoneySchema,
  overdue: Schema.Struct({ total: MoneySchema, count: Schema.Number }),
});
const VatLineSchema = Schema.Struct({
  month: Schema.String,
  base: MoneySchema,
  vat: MoneySchema,
  documents: Schema.Array(Schema.Unknown),
});
const VatReportSchema = Schema.Struct({
  output: Schema.Array(VatLineSchema),
  input: Schema.Array(VatLineSchema),
  totals: Schema.Struct({ output: MoneySchema, input: MoneySchema, payable: MoneySchema }),
});
const DashboardSchema = Schema.Struct({
  revenue: MoneySchema,
  unpaid: MoneySchema,
  overdue: Schema.Struct({ total: MoneySchema, count: Schema.Number }),
  expenses: MoneySchema,
  incompleteExpenses: Schema.Number,
  cashflow: Schema.Array(FlowPointSchema),
  overdueDocuments: Schema.Array(ReceivableSchema),
  recentActivity: Schema.Array(
    Schema.Struct({ kind: Schema.String, document: Schema.Struct({ id: Schema.String }) }),
  ),
});
const DocumentLinesSchema = Schema.Struct({ lines: Schema.Array(IdSchema) });

type Money = typeof MoneySchema.Type;

const amountOf = (money: Money): number => {
  expect(money.currency).toBe("CZK");
  return Number(money.amount);
};

const nonZero = <A extends Record<string, number>>(rows: Record<string, A>): Record<string, A> =>
  Object.fromEntries(Object.entries(rows).filter(([, row]) => Object.values(row).some(Boolean)));

const amountRows = (rows: typeof AmountReportSchema.Type.rows): Record<string, Amounts> =>
  Object.fromEntries(
    rows.map((row) => [
      row.key,
      {
        count: row.count,
        net: amountOf(row.net),
        vat: amountOf(row.vat),
        gross: amountOf(row.gross),
      },
    ]),
  );

const flowRows = (points: typeof CashflowReportSchema.Type.points): Record<string, Flow> =>
  nonZero(
    Object.fromEntries(
      points.map((p) => [
        p.month,
        { in: amountOf(p.in), out: amountOf(p.out), net: amountOf(p.net) },
      ]),
    ),
  );

const vatRows = (lines: typeof VatReportSchema.Type.output): Record<string, VatMonth> =>
  Object.fromEntries(
    lines.map((l) => [
      l.month,
      { base: amountOf(l.base), vat: amountOf(l.vat), documents: l.documents.length },
    ]),
  );

const getView = async <A>(
  user: BootstrappedUser,
  workspaceId: string,
  path: string,
  schema: Schema.Codec<A, unknown>,
): Promise<A> => {
  const res = await user.api.get(`/api/v1/workspaces/${workspaceId}/${path}`);
  expect(res.ok(), `${path} failed (${res.status()}): ${await res.text()}`).toBe(true);
  return decodeJson(res, schema);
};

const expectOk = async (res: APIResponse, what: string): Promise<void> => {
  expect(res.ok(), `${what} failed (${res.status()}): ${await res.text()}`).toBe(true);
};

// --- Seeding ----------------------------------------------------------------------------------

interface SeededFixture {
  readonly d1: { readonly id: string; readonly number: string };
  readonly d2: { readonly id: string; readonly number: string };
  readonly d3: { readonly id: string; readonly number: string };
  readonly d4: { readonly id: string; readonly number: string };
  readonly e1Number: string;
}

const postPayment = async (
  user: BootstrappedUser,
  workspaceId: string,
  target: { readonly document: string } | { readonly expense: string },
  amount: string,
  paidOn: string,
): Promise<void> => {
  const res = await user.api.post(`/api/v1/workspaces/${workspaceId}/payments`, {
    data: { target, amount: { amount, currency: "CZK" }, paidOn, method: "bank_transfer" },
  });
  await expectOk(res, `payment ${amount}`);
};

interface ExpenseBody {
  readonly status?: "incomplete";
  readonly supplier?: { readonly contact: string };
  readonly supplierDocumentNumber: string;
  readonly issuedOn?: string;
  readonly taxableSupplyOn?: string;
  readonly dueOn?: string;
  readonly currency?: "CZK";
  readonly category?: string;
  readonly total?: string;
  readonly vat?: ReadonlyArray<{ treatment: string; base: string; vat: string }>;
}

const recordExpense = async (
  user: BootstrappedUser,
  workspaceId: string,
  data: ExpenseBody,
): Promise<string> => {
  const res = await user.api.post(`/api/v1/workspaces/${workspaceId}/expenses`, { data });
  await expectOk(res, "record expense");
  return (await decodeJson(res, IdSchema)).id;
};

const seedFixture = async (
  user: BootstrappedUser,
  workspaceId: string,
  contactId: string,
  c: Calendar,
): Promise<SeededFixture> => {
  const issue = (
    options: Parameters<typeof bootstrapIssuedDocument>[3],
  ): ReturnType<typeof bootstrapIssuedDocument> =>
    bootstrapIssuedDocument(user, workspaceId, contactId, options);

  const e1Number = `E1-${env.runId}`;
  const expenses = (async () => {
    const e1 = await recordExpense(user, workspaceId, {
      supplier: { contact: contactId },
      supplierDocumentNumber: e1Number,
      issuedOn: c.e1.issuedOn,
      taxableSupplyOn: c.e1.taxableSupplyOn,
      dueOn: c.e1.dueOn,
      currency: "CZK",
      category: "software",
      total: "1210.00",
      vat: [{ treatment: "standard", base: "1000.00", vat: "210.00" }],
    });
    // X1: the negative control. Incomplete expenses never reach the totals.
    await recordExpense(user, workspaceId, {
      status: "incomplete",
      supplierDocumentNumber: `X1-${env.runId}`,
    });
    await postPayment(user, workspaceId, { expense: e1 }, "1210.00", c.e1.paidOn);
  })();

  // Numbers are gapless, so the documents are issued one after another.
  const documents = (async () => {
    const d1 = await issue({
      issueDate: c.d1.issue,
      dueDate: c.d1.due,
      unitPrice: "10000.00",
      vatRate: "21",
    });
    const d4 = await issue({
      issueDate: c.d4.issue,
      dueDate: c.d4.due,
      unitPrice: "20000.00",
      vatRate: "21",
    });
    const d3 = await issue({
      kind: "proforma",
      issueDate: c.d3.issue,
      dueDate: c.d3.due,
      unitPrice: "5000.00",
      vatRate: "21",
    });
    await Promise.all([
      postPayment(user, workspaceId, { document: d1.id }, "12100.00", c.d1.paidOn),
      postPayment(user, workspaceId, { document: d4.id }, "5000.00", c.d4.paidOn),
    ]);
    const d4Lines = await getView(user, workspaceId, `documents/${d4.id}`, DocumentLinesSchema);
    const line = d4Lines.lines[0];
    expect(line, "D4 has one line").toBeDefined();
    const credit = await user.api.post(
      `/api/v1/workspaces/${workspaceId}/documents/${d4.id}/credit-notes`,
      {
        data: {
          reason: "Partial refund of consulting services",
          lines: [{ line: line?.id, unitPrice: "5000.00" }],
          correctedOn: c.d2.correctedOn,
        },
      },
    );
    await expectOk(credit, "partial credit note");
    const d2 = await decodeJson(credit, IdNumberSchema);
    return { d1, d2, d3, d4 };
  })();

  const [seeded] = await Promise.all([documents, expenses]);
  return {
    d1: { id: seeded.d1.id, number: seeded.d1.number },
    d2: seeded.d2,
    d3: { id: seeded.d3.id, number: seeded.d3.number },
    d4: { id: seeded.d4.id, number: seeded.d4.number },
    e1Number,
  };
};

// --- UI helpers -------------------------------------------------------------------------------

/** The UI formats money with Intl; Playwright treats NBSP and narrow NBSP as whitespace. */
const uiMoney = (amount: number): string =>
  `CZK ${amount.toLocaleString("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

const kpiOf = (page: Page, label: string) =>
  page.locator(`xpath=//*[@id="main"]//div[./span[1][normalize-space(.)="${label}"]]`).first();

const expectKpi = async (page: Page, label: string, value: number, note?: string) => {
  const kpi = kpiOf(page, label);
  const expected = [`${label} ${uiMoney(value)}`, ...(note === undefined ? [] : [note])];
  await Promise.all(
    expected.map((text) => expect(kpi).toContainText(text, { useInnerText: true })),
  );
};

const openReport = async (page: Page, slug: string, report: string, year: string) => {
  await page.goto(`/w/${slug}/reports/${report}?period=${year}`, { waitUntil: "domcontentloaded" });
  await expect(page.locator("#main h1")).toBeVisible();
};

// --- CSV, PDF and ZIP helpers -------------------------------------------------------------------

const stripBom = (text: string): string => (text.startsWith(BOM) ? text.slice(1) : text);

interface CsvDialect {
  readonly delimiter: "," | ";";
  readonly locale: "en" | "cs";
}

const csvRecords = (
  csv: string,
): { readonly dialect: CsvDialect; readonly records: Array<Record<string, string>> } => {
  const text = stripBom(csv);
  const delimiter = (text.split(LINE_BREAK, 1)[0] ?? "").includes(";") ? ";" : ",";
  const rows: Array<Array<string>> = [];
  let row: Array<string> = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < text.length; i += 1) {
    const char = text.charAt(i);
    if (quoted) {
      if (char !== '"') cell += char;
      else if (text.charAt(i + 1) === '"') {
        cell += '"';
        i += 1;
      } else quoted = false;
    } else if (char === '"') quoted = true;
    else if (char === delimiter) {
      row.push(cell);
      cell = "";
    } else if (char === "\n" || char === "\r") {
      if (char === "\r" && text.charAt(i + 1) === "\n") i += 1;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
    } else cell += char;
  }
  if (cell !== "" || row.length > 0) {
    row.push(cell);
    rows.push(row);
  }
  const [header = [], ...body] = rows;
  return {
    dialect: { delimiter, locale: delimiter === ";" ? "cs" : "en" },
    records: body.map((r) => Object.fromEntries(header.map((name, i) => [name, r[i] ?? ""]))),
  };
};

type CsvRecord = Readonly<Record<string, string>>;

const field = (record: CsvRecord, name: string): string => record[name] ?? "";

const csvNumber = (value: string | undefined): number => Number((value ?? "").replace(",", "."));

const csvHeader = (csv: string): string => stripBom(csv).split(LINE_BREAK, 1)[0]?.trim() ?? "";

const pdfMoney = (locale: "en" | "cs", amount: number): string => {
  const grouped = amount.toLocaleString("en-US", { minimumFractionDigits: 2 });
  return locale === "cs"
    ? `${grouped.replaceAll(",", " ").replace(".", ",")} Kč`
    : `${grouped} CZK`;
};

const zipEntries = (zip: Buffer): Map<string, Buffer> => {
  // The archive has no comment, so the end-of-central-directory record is the last 22 bytes.
  const end = zip.length - 22;
  expect(zip.readUInt32LE(end), "ZIP end record").toBe(0x06054b50);
  const count = zip.readUInt16LE(end + 10);
  let cursor = zip.readUInt32LE(end + 16);
  const entries = new Map<string, Buffer>();
  for (let i = 0; i < count; i += 1) {
    expect(zip.readUInt32LE(cursor), "ZIP central header").toBe(0x02014b50);
    const method = zip.readUInt16LE(cursor + 10);
    const compressedSize = zip.readUInt32LE(cursor + 20);
    const nameLength = zip.readUInt16LE(cursor + 28);
    const extraLength = zip.readUInt16LE(cursor + 30);
    const commentLength = zip.readUInt16LE(cursor + 32);
    const local = zip.readUInt32LE(cursor + 42);
    const name = zip.toString("utf8", cursor + 46, cursor + 46 + nameLength);
    const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
    const data = zip.subarray(start, start + compressedSize);
    entries.set(name, method === 8 ? inflateRawSync(data) : data);
    cursor += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
};

const readDownload = async (download: Pick<Download, "failure" | "path">): Promise<Buffer> => {
  expect(await download.failure()).toBeNull();
  return readFile(await download.path());
};

const REVENUE_CSV_HEADER = ["group", "label", "count", "net_czk", "vat_czk", "gross_czk"];

const expectRevenueCsv = (csv: string, c: Calendar): CsvDialect => {
  const { dialect, records } = csvRecords(csv);
  expect(csvHeader(csv).split(dialect.delimiter)).toEqual(REVENUE_CSV_HEADER);
  const rows = Object.fromEntries(
    records.map((r) => [
      field(r, "group"),
      {
        count: Number(field(r, "count")),
        net: csvNumber(field(r, "net_czk")),
        vat: csvNumber(field(r, "vat_czk")),
        gross: csvNumber(field(r, "gross_czk")),
      },
    ]),
  );
  expect(rows).toEqual(revenueByMonth(c));
  return dialect;
};

// --- Flow -------------------------------------------------------------------------------------

test.describe("Group 9: Dashboard, Reports (Revenue/Expense/Cashflow/Receivables/VAT) & Async ZIP Export", () => {
  test("9.1–9.7 dashboard, all 5 reports, CSV/PDF report exports & cluster-backed full workspace ZIP export", async ({
    browser,
  }) => {
    const user = await loadSharedUser(env);
    const ws = await bootstrapWorkspace(user, {
      name: `Analytics VAT ${env.runId}`,
      taxRegime: "vat_payer",
    });
    const contact = await bootstrapContact(user, ws.id, env, "reports-exports", "client");
    const c = buildCalendar(pragueDay.format(new Date()));
    const expectedRevenue = revenueTotals(c);
    const expectedOutputVat = outputVatTotal(c);
    const fixture = await seedFixture(user, ws.id, contact.id, c);
    const period = `from=${c.year}-01-01&to=${c.year}-12-31`;
    const reportPath = (report: string, extra = ""): string =>
      `reports/${report}?${period}${extra}`;

    const ctx = await openSignedInContext(browser, env, user);
    const page = await ctx.newPage();

    try {
      await test.step("9.1 dashboard API and UI show exact KPIs, overdue list and payment activity", async () => {
        const dash = await getView(
          user,
          ws.id,
          `reports/dashboard?from=${c.yearStart}&to=${c.today}`,
          DashboardSchema,
        );
        expect(amountOf(dash.revenue)).toBe(expectedRevenue.net);
        expect(amountOf(dash.unpaid)).toBe(19200);
        expect(amountOf(dash.overdue.total)).toBe(13150);
        expect(dash.overdue.count).toBe(1);
        expect(amountOf(dash.expenses)).toBe(1000);
        expect(dash.incompleteExpenses).toBe(1);
        expect(dash.cashflow).toHaveLength(12);
        expect(dash.cashflow.at(-1)?.month).toBe(monthOf(c.today));
        expect(flowRows(dash.cashflow)).toEqual(cashflowByMonth(c));
        expect(dash.overdueDocuments.map((d) => d.number)).toEqual([fixture.d4.number]);
        expect(dash.overdueDocuments[0]).toMatchObject({
          id: fixture.d4.id,
          dueOn: c.d4.due,
          daysOverdue: daysBetween(c.d4.due, c.today),
        });
        expect(dash.overdueDocuments.map((d) => amountOf(d.outstanding))).toEqual([13150]);
        const paid = dash.recentActivity.filter((a) => a.kind === "paid").map((a) => a.document.id);
        expect(paid).toEqual(expect.arrayContaining([fixture.d1.id, fixture.d4.id]));

        await page.goto(`/w/${ws.slug}`, { waitUntil: "domcontentloaded" });
        await expect(page.locator("#main h1")).toBeVisible();
        await expectKpi(page, "Revenue (period)", expectedRevenue.net);
        await expectKpi(page, "Unpaid", 19200);
        await expectKpi(page, "Overdue", 13150, "1 overdue");
        await expectKpi(page, "Expenses (period)", 1000, "1 incomplete");

        const chart = page.getByRole("img", {
          name: cashflowChartPattern,
        });
        await expect(chart.locator('[data-slot="bar-chart-label"]')).toHaveCount(12);
        const bars = Object.entries(cashflowByMonth(c)).flatMap(([month, flow]) =>
          [flow.in, flow.out]
            .filter(Boolean)
            .map((value) => `span[title="${month.slice(5)}: ${value}"]`),
        );
        await Promise.all(bars.map((bar) => expect(chart.locator(bar)).not.toHaveCount(0)));

        const overdue = page.getByRole("list", { name: mostOverduePattern });
        const overdueRow = overdue.getByRole("listitem").filter({ hasText: fixture.d4.number });
        await expect(overdueRow.getByRole("link")).toHaveAttribute(
          "href",
          `/w/${ws.slug}/documents/${fixture.d4.id}`,
        );
        await expect(overdueRow.locator("time")).toHaveAttribute("datetime", c.d4.due);
        await expect(overdueRow).toContainText(uiMoney(13150), { useInnerText: true });
        await expect(overdue.getByRole("listitem")).toHaveCount(1);

        const activity = page.getByRole("list", { name: recentActivityPattern });
        await Promise.all(
          [fixture.d1, fixture.d4].map((doc) => {
            const paymentLink = activity
              .getByRole("link", { name: `Payment recorded for ${doc.number}` })
              .or(activity.getByRole("link", { name: `Zaznamenána platba k ${doc.number}` }));
            return expect(paymentLink.first()).toHaveAttribute(
              "href",
              `/w/${ws.slug}/documents/${doc.id}`,
            );
          }),
        );
      });

      await test.step("9.2 revenue report API and UI", async () => {
        const revenue = await getView(
          user,
          ws.id,
          reportPath("revenue", "&groupBy=month"),
          AmountReportSchema,
        );
        expect(revenue.totals.count).toBe(expectedRevenue.count);
        expect(amountOf(revenue.totals.net)).toBe(expectedRevenue.net);
        expect(amountOf(revenue.totals.vat)).toBe(expectedRevenue.vat);
        expect(amountOf(revenue.totals.gross)).toBe(expectedRevenue.gross);
        expect(amountRows(revenue.rows)).toEqual(revenueByMonth(c));

        await openReport(page, ws.slug, "revenue", c.year);
        await expectKpi(page, "Net", expectedRevenue.net);
        await expectKpi(page, "VAT", expectedRevenue.vat);
        await expectKpi(page, "Gross", expectedRevenue.gross, `${expectedRevenue.count} documents`);
        const table = page.locator("#main table");
        await Promise.all(
          Object.values(revenueByMonth(c))
            .filter((row) => row.gross > 0)
            .map((row) => expect(table).toContainText(uiMoney(row.gross), { useInnerText: true })),
        );
      });

      await test.step("9.3 expenses report API and UI exclude the incomplete expense", async () => {
        const expenses = await getView(
          user,
          ws.id,
          reportPath("expenses", "&groupBy=month"),
          AmountReportSchema,
        );
        expect(expenses.totals.count).toBe(1);
        expect(amountOf(expenses.totals.net)).toBe(1000);
        expect(amountOf(expenses.totals.vat)).toBe(210);
        expect(amountOf(expenses.totals.gross)).toBe(1210);
        expect(expenses.incomplete).toBe(1);
        expect(amountRows(expenses.rows)).toEqual({
          [monthOf(c.e1.issuedOn)]: { count: 1, net: 1000, vat: 210, gross: 1210 },
        });

        await openReport(page, ws.slug, "expenses", c.year);
        await expectKpi(page, "Net", 1000);
        await expectKpi(page, "VAT", 210);
        await expectKpi(page, "Gross", 1210, "1 expenses");
        await expect(page.locator("#main")).toContainText(
          "1 incomplete expenses are excluded from totals.",
          { useInnerText: true },
        );
      });

      await test.step("9.4 cashflow report API and UI", async () => {
        const cashflow = await getView(user, ws.id, reportPath("cashflow"), CashflowReportSchema);
        expect(amountOf(cashflow.totals.in)).toBe(17100);
        expect(amountOf(cashflow.totals.out)).toBe(1210);
        expect(amountOf(cashflow.totals.net)).toBe(15890);
        expect(flowRows(cashflow.points)).toEqual(cashflowByMonth(c));

        await openReport(page, ws.slug, "cashflow", c.year);
        await expectKpi(page, "Money in", 17100);
        await expectKpi(page, "Money out", 1210);
        await expectKpi(page, "Net", 15890);
      });

      await test.step("9.5 receivables report API and UI age the overdue invoice from asOf", async () => {
        const receivables = await getView(
          user,
          ws.id,
          reportPath("receivables"),
          ReceivablesReportSchema,
        );
        const daysOverdue = daysBetween(c.d4.due, receivables.asOf);
        expect(daysOverdue).toBeGreaterThan(0);
        expect(amountOf(receivables.total)).toBe(19200);
        expect(amountOf(receivables.overdue.total)).toBe(13150);
        expect(receivables.overdue.count).toBe(1);
        expect(
          Object.fromEntries(
            receivables.buckets
              .filter((b) => b.count > 0)
              .map((b) => [b.bucket, [b.count, amountOf(b.total)]]),
          ),
        ).toEqual({ not_due: [1, 6050], [agingBucket(daysOverdue)]: [1, 13150] });
        const notDue = receivables.buckets.find((b) => b.bucket === "not_due");
        expect(notDue?.documents.map((d) => [d.number, d.dueOn, amountOf(d.outstanding)])).toEqual([
          [fixture.d3.number, c.d3.due, 6050],
        ]);
        const aged = receivables.buckets.find((b) => b.bucket === agingBucket(daysOverdue));
        expect(
          aged?.documents.map((d) => [d.number, d.daysOverdue, amountOf(d.outstanding)]),
        ).toEqual([[fixture.d4.number, daysOverdue, 13150]]);

        await openReport(page, ws.slug, "receivables", c.year);
        await expectKpi(page, "Unpaid", 19200);
        await expectKpi(page, "Overdue", 13150, "1 documents");
        const d3Row = page.getByRole("row").filter({ hasText: fixture.d3.number });
        await expect(d3Row).toContainText(uiMoney(6050), { useInnerText: true });
        const d4Row = page.getByRole("row").filter({ hasText: fixture.d4.number });
        await expect(d4Row).toContainText(uiMoney(13150), { useInnerText: true });
      });

      await test.step("9.6 VAT summary report API and UI", async () => {
        const vat = await getView(user, ws.id, reportPath("vat_summary"), VatReportSchema);
        expect(amountOf(vat.totals.output)).toBe(expectedOutputVat);
        expect(amountOf(vat.totals.input)).toBe(210);
        expect(amountOf(vat.totals.payable)).toBe(expectedOutputVat - 210);
        expect(vatRows(vat.output)).toEqual(outputVatByMonth(c));
        expect(vatRows(vat.input)).toEqual({
          [monthOf(c.e1.taxableSupplyOn)]: { base: 1000, vat: 210, documents: 1 },
        });

        await openReport(page, ws.slug, "vat-summary", c.year);
        await expectKpi(page, "Output VAT", expectedOutputVat);
        await expectKpi(page, "Input VAT", 210);
        await expectKpi(page, "VAT payable", expectedOutputVat - 210);
      });

      await test.step("9.8 open the EPO tax export from revenue and focus its missing office field", async () => {
        await openReport(page, ws.slug, "revenue", c.year);
        await waitForUiSdk(page);
        await page.getByTestId("tax-export-entry").click();
        const panel = page.getByTestId("tax-export-panel");
        await expect(panel).toBeInViewport();
        const office = page.locator("#tax-export-office button");
        await expect(office).toBeVisible();
        await panel.getByRole("button", { name: "Show preview" }).click();
        await expect(panel).toContainText("Select a tax office to preview the export.");
        await expect(office).toBeFocused();
      });

      await test.step("9.7 report CSV and PDF exports carry the exact figures", async () => {
        const [csvRes, pdfRes] = await Promise.all([
          user.api.get(
            `/api/v1/workspaces/${ws.id}/reports/revenue/export?${period}&groupBy=month&format=csv`,
          ),
          user.api.get(
            `/api/v1/workspaces/${ws.id}/reports/revenue/export?${period}&groupBy=month&format=pdf`,
          ),
        ]);
        await expectOk(csvRes, "revenue CSV export");
        await expectOk(pdfRes, "revenue PDF export");
        const dialect = expectRevenueCsv(await csvRes.text(), c);

        const pdf = await pdfRes.body();
        expect(pdf.subarray(0, 5).toString("utf8")).toBe("%PDF-");
        const text = normalizeSpaces(extractPdfText(pdf).text);
        expect(text).toContain(dialect.locale === "cs" ? "Přehled výnosů" : "Revenue report");
        expect(text).toContain(`${c.year}-01-01 – ${c.year}-12-31`);
        for (const amount of [expectedRevenue.net, expectedRevenue.vat, expectedRevenue.gross]) {
          expect(text).toContain(normalizeSpaces(pdfMoney(dialect.locale, amount)));
        }

        // The dialog's own CSV download takes the same path as the API call above.
        await openReport(page, ws.slug, "revenue", c.year);
        await page.getByRole("button", { name: exportButtonPattern }).click();
        const reportDialog = page.locator("#reports-export-dialog");
        await expect(reportDialog).toBeVisible();
        const reportDownload = page.waitForEvent("download");
        await reportDialog.getByRole("button", { name: downloadReportPattern }).click();
        const csvDownload = await reportDownload;
        expect(csvDownload.suggestedFilename()).toBe(`kvitbit-revenue-${c.year}.csv`);
        expectRevenueCsv((await readDownload(csvDownload)).toString("utf8"), c);
      });

      await test.step("9.7 start async full workspace ZIP export via UI, resume after reload, and download real ZIP", async () => {
        await openReport(page, ws.slug, "revenue", c.year);
        await page.getByRole("button", { name: exportButtonPattern }).click();
        const dialog = page.locator("#reports-export-dialog");
        await expect(dialog).toBeVisible();
        const started = page.waitForResponse(
          (response) =>
            response.request().method() === "POST" &&
            new URL(response.url()).pathname === `/api/v1/workspaces/${ws.id}/exports`,
        );
        await dialog.getByRole("button", { name: startExportPattern }).click();
        const startResponse = await started;
        expect(startResponse.ok(), await startResponse.text()).toBe(true);
        const { id } = await decodeJson(startResponse, IdSchema);

        // The pending label can appear before the response is saved.
        await expect
          .poll(() =>
            page.evaluate(
              ({ workspaceId, exportId }) =>
                Object.keys(localStorage).some(
                  (key) =>
                    key.startsWith("kvitbit:report-export:") &&
                    key.endsWith(`:${workspaceId}`) &&
                    localStorage.getItem(key) === exportId,
                ),
              { workspaceId: ws.id, exportId: id },
            ),
          )
          .toBe(true);

        await page.reload({ waitUntil: "domcontentloaded" });
        await page.getByRole("button", { name: exportButtonPattern }).click();
        const readyBtn = page
          .locator("#reports-export-dialog")
          .getByRole("button", { name: downloadExportPattern });
        await expect(readyBtn).toBeVisible({ timeout: 60_000 });

        const downloadPromise = page.waitForEvent("download");
        await readyBtn.click();
        const download = await downloadPromise;
        expect(download.suggestedFilename()).toMatch(zipFilenamePattern);
        const zip = await readDownload(download);
        expect(zip.length).toBeGreaterThan(ZIP_LOCAL_MAGIC.length);
        expect(zip.subarray(0, 4).equals(ZIP_LOCAL_MAGIC)).toBe(true);

        const entries = zipEntries(zip);
        const names = [...entries.keys()];
        expect(names).toEqual(
          expect.arrayContaining([
            "reports/issued-documents.csv",
            "reports/payments.csv",
            "reports/complete-expenses.csv",
          ]),
        );
        expect(names.filter((name) => zipPdfEntryPattern.test(name)).length).toBeGreaterThan(0);

        const csvOf = (name: string) =>
          csvRecords(entries.get(name)?.toString("utf8") ?? "").records;
        const gross = new Map(
          csvOf("reports/issued-documents.csv").map((r) => [field(r, "number"), field(r, "gross")]),
        );
        expect(csvNumber(gross.get(fixture.d1.number))).toBe(12100);
        expect(csvNumber(gross.get(fixture.d4.number))).toBe(24200);
        expect(csvNumber(gross.get(fixture.d2.number))).toBe(-6050);
        expect(csvOf("reports/payments.csv")).toHaveLength(3);
        expect(
          csvOf("reports/complete-expenses.csv").map((r) => [
            field(r, "supplier_document_number"),
            field(r, "category"),
            csvNumber(field(r, "gross")),
          ]),
        ).toEqual([[fixture.e1Number, "software", 1210]]);
      });
    } finally {
      await ctx.close();
      await user.api.dispose();
    }
  });
});
