import type { ExportFormat, ReportGroupBy } from "@kvitbit/api-contract";
import { IsoDate, type ReportKind } from "@kvitbit/domain/contract";
import { Period } from "@kvitbit/ui-port/view-models";
import * as DateTime from "effect/DateTime";
import * as Fn from "effect/Function";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import type { DownloadRequest } from "../../platform/transfer";
import { safeFileName } from "../../platform/transfer/http";

export {
  type AgingBucketKey,
  type DecodedReport,
  decodeReportView,
  type ReceivableDocumentRow,
  type ReceivablesReportData,
} from "../shared/report-codecs";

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
