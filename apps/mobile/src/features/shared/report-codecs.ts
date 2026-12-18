/** Shared projections from closed `@kvitbit/domain/contract` `ReportView` payloads. */
import type {
  AmountRow,
  AmountTotals,
  ContactId,
  CurrencyCode,
  DocumentId,
  DocumentKind,
  ExpenseId,
  IsoDate,
  Money,
  ReportKind,
  ReportView,
  VatLine,
  VatTreatment,
} from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import * as BigDecimal from "effect/BigDecimal";
import * as Fn from "effect/Function";

export interface ReportPeriod {
  readonly from: IsoDate | null;
  readonly to: IsoDate | null;
}

export interface ReportMoney {
  readonly amount: string;
  readonly currency: CurrencyCode;
}

export interface ReportAmountRow {
  readonly key: string;
  readonly label: string | null;
  readonly count: number;
  readonly net: ReportMoney;
  readonly vat: ReportMoney;
  readonly gross: ReportMoney;
  readonly original: ReportMoney | null;
}

export interface ReportAmountTotals {
  readonly count: number;
  readonly net: ReportMoney;
  readonly vat: ReportMoney;
  readonly gross: ReportMoney;
}

export interface RevenueReportData {
  readonly report: "revenue";
  readonly period: ReportPeriod;
  readonly groupBy: "month" | "contact" | "currency";
  readonly rows: ReadonlyArray<ReportAmountRow>;
  readonly totals: ReportAmountTotals;
}

export interface ExpensesReportData {
  readonly report: "expenses";
  readonly period: ReportPeriod;
  readonly groupBy: "month" | "contact" | "currency" | "category";
  readonly rows: ReadonlyArray<ReportAmountRow>;
  readonly totals: ReportAmountTotals;
  readonly incomplete: number;
}

export interface ProfitReportRow {
  readonly month: string;
  readonly revenue: ReportMoney;
  readonly expenses: ReportMoney;
  readonly profit: ReportMoney;
}

export interface ProfitReportData {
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

export interface CashflowReportPoint {
  readonly month: string;
  readonly in: ReportMoney;
  readonly out: ReportMoney;
  readonly net: ReportMoney;
}

export interface CashflowReportData {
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

export interface VatLineData {
  readonly month: string;
  readonly treatment: VatTreatment;
  readonly ratePercent: string;
  readonly base: ReportMoney;
  readonly vat: ReportMoney;
  readonly documents: ReadonlyArray<VatSourceRef>;
}

export interface VatSummaryReportData {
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
