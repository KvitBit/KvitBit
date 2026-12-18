import type { ExportFormat, ReportGroupBy } from "@kvitbit/api-contract";
import {
  type AmountRow,
  type AmountTotals,
  type ContactId,
  type CurrencyCode,
  type DocumentId,
  type DocumentKind,
  type ExpenseId,
  IsoDate,
  type Money,
  type ReportKind,
  type ReportView,
  type VatLine,
  type VatTreatment,
} from "@kvitbit/domain/contract";
import { Period } from "@kvitbit/ui-port/view-models";
import * as Arr from "effect/Array";
import * as BigDecimal from "effect/BigDecimal";
import * as DateTime from "effect/DateTime";
import * as Fn from "effect/Function";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import type { DownloadRequest } from "../../platform/transfer";
import { safeFileName } from "../../platform/transfer/http";

interface ReportPeriod {
  readonly from: IsoDate | null;
  readonly to: IsoDate | null;
}

interface ReportMoney {
  readonly amount: string;
  readonly currency: CurrencyCode;
}

interface ReportAmountRow {
  readonly key: string;
  readonly label: string | null;
  readonly count: number;
  readonly net: ReportMoney;
  readonly vat: ReportMoney;
  readonly gross: ReportMoney;
  readonly original: ReportMoney | null;
}

interface ReportAmountTotals {
  readonly count: number;
  readonly net: ReportMoney;
  readonly vat: ReportMoney;
  readonly gross: ReportMoney;
}

interface RevenueReportData {
  readonly report: "revenue";
  readonly period: ReportPeriod;
  readonly groupBy: "month" | "contact" | "currency";
  readonly rows: ReadonlyArray<ReportAmountRow>;
  readonly totals: ReportAmountTotals;
}

interface ExpensesReportData {
  readonly report: "expenses";
  readonly period: ReportPeriod;
  readonly groupBy: "month" | "contact" | "currency" | "category";
  readonly rows: ReadonlyArray<ReportAmountRow>;
  readonly totals: ReportAmountTotals;
  readonly incomplete: number;
}

interface ProfitReportRow {
  readonly month: string;
  readonly revenue: ReportMoney;
  readonly expenses: ReportMoney;
  readonly profit: ReportMoney;
}

interface ProfitReportData {
  readonly report: "profit";
  readonly period: ReportPeriod;
  readonly incomplete: number | null;
  readonly rows: ReadonlyArray<ProfitReportRow>;
  readonly totals: {
    readonly revenue: ReportMoney;
    readonly expenses: ReportMoney;
    readonly profit: ReportMoney;
  };
}

interface CashflowReportPoint {
  readonly month: string;
  readonly in: ReportMoney;
  readonly out: ReportMoney;
  readonly net: ReportMoney;
}

interface CashflowReportData {
  readonly report: "cashflow";
  readonly period: ReportPeriod;
  readonly points: ReadonlyArray<CashflowReportPoint>;
  readonly totals: {
    readonly in: ReportMoney;
    readonly out: ReportMoney;
    readonly net: ReportMoney;
  };
}

export type AgingBucketKey = "not_due" | "1_30" | "31_60" | "61_90" | "over_90";

export interface ReceivableDocumentRow {
  readonly id: DocumentId;
  readonly kind: DocumentKind;
  readonly number: string | null;
  readonly contact: { readonly id: ContactId | null; readonly name: string };
  readonly currency: CurrencyCode;
  readonly dueOn: IsoDate | null;
  readonly daysOverdue: number;
  readonly outstanding: ReportMoney;
  readonly outstandingCzk: ReportMoney;
}

export interface ReceivablesReportData {
  readonly report: "receivables";
  readonly period: ReportPeriod;
  readonly asOf: IsoDate | null;
  readonly buckets: ReadonlyArray<{
    readonly bucket: AgingBucketKey;
    readonly count: number;
    readonly total: ReportMoney;
    readonly documents: ReadonlyArray<ReceivableDocumentRow>;
  }>;
  readonly total: ReportMoney;
  readonly overdue: { readonly total: ReportMoney; readonly count: number };
}

type VatSourceRef =
  | { readonly _tag: "Document"; readonly id: DocumentId }
  | { readonly _tag: "Expense"; readonly id: ExpenseId };

interface VatLineData {
  readonly month: string;
  readonly treatment: VatTreatment;
  readonly ratePercent: string;
  readonly base: ReportMoney;
  readonly vat: ReportMoney;
  readonly documents: ReadonlyArray<VatSourceRef>;
}

interface VatSummaryReportData {
  readonly report: "vat_summary";
  readonly period: ReportPeriod;
  readonly incomplete: number | null;
  readonly output: ReadonlyArray<VatLineData>;
  readonly input: ReadonlyArray<VatLineData>;
  readonly totals: {
    readonly output: ReportMoney;
    readonly input: ReportMoney;
    readonly payable: ReportMoney;
  };
}

export type DecodedReport =
  | RevenueReportData
  | ExpensesReportData
  | ProfitReportData
  | CashflowReportData
  | ReceivablesReportData
  | VatSummaryReportData;

export const REPORT_TABS: ReadonlyArray<ReportKind> = [
  "vat_summary",
  "profit",
  "receivables",
  "revenue",
  "expenses",
  "cashflow",
];

// --- Route & Period helpers -----------------------------------------------------------------------

const REPORT_BY_SEGMENT: Readonly<Record<string, ReportKind>> = {
  revenue: "revenue",
  "vat-summary": "vat_summary",
  vat_summary: "vat_summary",
  receivables: "receivables",
  expenses: "expenses",
  profit: "profit",
  cashflow: "cashflow",
};

export const parseReportKind = (segment: string | undefined): ReportKind =>
  (segment !== undefined ? REPORT_BY_SEGMENT[segment] : undefined) ?? "vat_summary";

const pad2 = (n: number): string => Str.padStart(2, "0")(String(n));
const yearText = (year: number): string => Str.padStart(4, "0")(String(year));

const daysInMonth = (year: number, month1: number): number =>
  DateTime.makeUnsafe({ year, month: month1, day: 1 }).pipe(
    DateTime.endOf("month"),
    DateTime.toPartsUtc,
  ).day;

export const isValidPeriod = Schema.is(Period);

export const currentMonthPeriod = (now: Date = DateTime.toDateUtc(DateTime.nowUnsafe())): Period =>
  Period.make(`${yearText(now.getUTCFullYear())}-${pad2(now.getUTCMonth() + 1)}`);

export const periodPresets = (
  now: Date = DateTime.toDateUtc(DateTime.nowUnsafe()),
): {
  readonly thisMonth: Period;
  readonly lastMonth: Period;
  readonly thisQuarter: Period;
  readonly thisYear: Period;
  readonly lastYear: Period;
} => {
  const y = now.getUTCFullYear();
  const m = now.getUTCMonth() + 1;
  const firstSupportedMonth = y === 0 && m === 1;
  const prevY = m === 1 && !firstSupportedMonth ? y - 1 : y;
  const prevM = firstSupportedMonth ? m : m === 1 ? 12 : m - 1;
  const q = Math.floor((m - 1) / 3) + 1;
  return {
    thisMonth: Period.make(`${yearText(y)}-${pad2(m)}`),
    lastMonth: Period.make(`${yearText(prevY)}-${pad2(prevM)}`),
    thisQuarter: Period.make(`${yearText(y)}-Q${q}`),
    thisYear: Period.make(yearText(y)),
    lastYear: Period.make(yearText(Math.max(0, y - 1))),
  };
};

/** Converts a Period (`2026`, `2026-Q4`, `2026-11`) into inclusive `{ from, to }` IsoDates. */
export const periodToRange = (period: Period): { readonly from: IsoDate; readonly to: IsoDate } => {
  const yearPart = Str.slice(0, 4)(period);
  const year = Number.parseInt(yearPart, 10);
  if (period.length === 4) {
    return { from: IsoDate.make(`${yearPart}-01-01`), to: IsoDate.make(`${yearPart}-12-31`) };
  }
  if (Str.includes("-Q")(period)) {
    const q = Number.parseInt(Str.slice(6)(period), 10);
    const startMonth = (q - 1) * 3 + 1;
    const endMonth = startMonth + 2;
    return {
      from: IsoDate.make(`${yearPart}-${pad2(startMonth)}-01`),
      to: IsoDate.make(`${yearPart}-${pad2(endMonth)}-${pad2(daysInMonth(year, endMonth))}`),
    };
  }
  const month = Number.parseInt(Str.slice(5, 7)(period), 10);
  return {
    from: IsoDate.make(`${yearPart}-${pad2(month)}-01`),
    to: IsoDate.make(`${yearPart}-${pad2(month)}-${pad2(daysInMonth(year, month))}`),
  };
};

/** Steps a Period backwards (`delta = -1`) or forwards (`delta = 1`) in its own granularity. */
export const shiftPeriod: {
  (delta: -1 | 1): (period: Period) => Period;
  (period: Period, delta: -1 | 1): Period;
} = Fn.dual(2, (period: Period, delta: -1 | 1): Period => {
  const year = Number.parseInt(Str.slice(0, 4)(period), 10);
  const inRange = (nextYear: number, suffix = "") =>
    nextYear < 0 || nextYear > 9999 ? period : Period.make(`${yearText(nextYear)}${suffix}`);
  if (period.length === 4) return inRange(year + delta);
  if (Str.includes("-Q")(period)) {
    const q = Number.parseInt(Str.slice(6)(period), 10);
    const total = year * 4 + (q - 1) + delta;
    const ny = Math.floor(total / 4);
    const nq = (total % 4) + 1;
    return inRange(ny, `-Q${nq}`);
  }
  const month = Number.parseInt(Str.slice(5, 7)(period), 10);
  const total = year * 12 + (month - 1) + delta;
  const ny = Math.floor(total / 12);
  const nm = (total % 12) + 1;
  return inRange(ny, `-${pad2(nm)}`);
});

// --- Export request builder -----------------------------------------------------------------------

export const buildReportExportRequest = (params: {
  readonly workspaceId: string;
  readonly report: ReportKind;
  readonly period: Period;
  readonly format: ExportFormat;
  readonly groupBy?: ReportGroupBy | undefined;
}): DownloadRequest => {
  const range = periodToRange(params.period);
  const ext = params.format === "csv" ? "csv" : "pdf";
  const contentType = params.format === "csv" ? "text/csv; charset=utf-8" : "application/pdf";
  return {
    path: `/workspaces/${params.workspaceId}/reports/${params.report}/export`,
    query: {
      format: params.format,
      from: range.from,
      to: range.to,
      groupBy: params.groupBy,
    },
    filename: safeFileName(`kvitbit-${params.report}-${params.period}.${ext}`),
    contentType,
  };
};

// --- Closed ReportView projection -----------------------------------------------------------------

const formatMoney = (money: Money): ReportMoney => ({
  amount: BigDecimal.format(money.amount),
  currency: money.currency,
});

const mapAmountRow = (row: AmountRow): ReportAmountRow => ({
  key: row.key,
  label: row.label,
  count: row.count,
  net: formatMoney(row.net),
  vat: formatMoney(row.vat),
  gross: formatMoney(row.gross),
  original: row.original === null ? null : formatMoney(row.original),
});

const mapAmountTotals = (totals: AmountTotals): ReportAmountTotals => ({
  count: totals.count,
  net: formatMoney(totals.net),
  vat: formatMoney(totals.vat),
  gross: formatMoney(totals.gross),
});

const mapVatLine = (line: VatLine): VatLineData => ({
  month: line.month,
  treatment: line.treatment,
  ratePercent: BigDecimal.format(line.ratePercent),
  base: formatMoney(line.base),
  vat: formatMoney(line.vat),
  documents: line.documents,
});

const mapReceivablesReport = (
  value: Extract<ReportView, { readonly report: "receivables" }>,
): ReceivablesReportData => ({
  report: "receivables",
  period: value.period,
  asOf: value.asOf,
  buckets: Arr.map(value.buckets, (bucket) => ({
    bucket: bucket.bucket,
    count: bucket.count,
    total: formatMoney(bucket.total),
    documents: Arr.map(bucket.documents, (doc) => ({
      id: doc.id,
      kind: doc.kind,
      number: doc.number,
      contact: doc.contact,
      currency: doc.currency,
      dueOn: doc.dueOn,
      daysOverdue: doc.daysOverdue,
      outstanding: formatMoney(doc.outstanding),
      outstandingCzk: formatMoney(doc.outstandingCzk),
    })),
  })),
  total: formatMoney(value.total),
  overdue: {
    total: formatMoney(value.overdue.total),
    count: value.overdue.count,
  },
});

const mapReport = (value: ReportView): DecodedReport => {
  switch (value.report) {
    case "revenue":
      return {
        report: "revenue",
        period: value.period,
        groupBy: value.groupBy,
        rows: Arr.map(value.rows, mapAmountRow),
        totals: mapAmountTotals(value.totals),
      };
    case "expenses":
      return {
        report: "expenses",
        period: value.period,
        groupBy: value.groupBy,
        rows: Arr.map(value.rows, mapAmountRow),
        totals: mapAmountTotals(value.totals),
        incomplete: value.incomplete,
      };
    case "profit":
      return {
        report: "profit",
        period: value.period,
        incomplete: value.incomplete ?? null,
        rows: Arr.map(value.rows, (row) => ({
          month: row.month,
          revenue: formatMoney(row.revenue),
          expenses: formatMoney(row.expenses),
          profit: formatMoney(row.profit),
        })),
        totals: {
          revenue: formatMoney(value.totals.revenue),
          expenses: formatMoney(value.totals.expenses),
          profit: formatMoney(value.totals.profit),
        },
      };
    case "cashflow":
      return {
        report: "cashflow",
        period: value.period,
        points: Arr.map(value.points, (pt) => ({
          month: pt.month,
          in: formatMoney(pt.in),
          out: formatMoney(pt.out),
          net: formatMoney(pt.net),
        })),
        totals: {
          in: formatMoney(value.totals.in),
          out: formatMoney(value.totals.out),
          net: formatMoney(value.totals.net),
        },
      };
    case "receivables":
      return mapReceivablesReport(value);
    case "vat_summary":
      return {
        report: "vat_summary",
        period: value.period,
        incomplete: value.incomplete ?? null,
        output: Arr.map(value.output, mapVatLine),
        input: Arr.map(value.input, mapVatLine),
        totals: {
          output: formatMoney(value.totals.output),
          input: formatMoney(value.totals.input),
          payable: formatMoney(value.totals.payable),
        },
      };
  }
};

export const decodeReportView: {
  (fallbackReport: ReportKind): (value: ReportView) => DecodedReport;
  (value: ReportView, fallbackReport: ReportKind): DecodedReport;
} = Fn.dual(2, (value: ReportView, _fallbackReport: ReportKind): DecodedReport => mapReport(value));

// --- Workspace data export (async ZIP) ------------------------------------------------------------

/** AsyncStorage slot holding a Workspace's pending export id, so the screen resumes polling. */
export const pendingExportSlot = (workspaceId: string): string =>
  `kvitbit.report-export.${workspaceId}`;

export const EXPORT_POLL_INTERVAL = "2 seconds";

/** `exportFile` streams the ZIP; the server's Content-Disposition name wins over this fallback. */
export const buildDataExportDownload = (params: {
  readonly workspaceId: string;
  readonly exportId: string;
}): DownloadRequest => ({
  path: `/workspaces/${params.workspaceId}/exports/${params.exportId}/file`,
  filename: "kvitbit-export.zip",
  contentType: "application/zip",
});
