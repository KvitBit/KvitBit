/** Reports module (core-ports section 4.9). Interface only. */

import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type { Caller } from "../caller";
import type { Conflict, Forbidden, Invalid, NotFound, Unavailable } from "../errors";
import { ContactId, DocumentId, ExpenseId, ExportId } from "../ids";
import type { OnClaimError, RequestOptions } from "../ports";
import type { FileDownload } from "../shared";
import { CurrencyCode, DocumentKind, IsoDate, Money, VatTreatment } from "../vocabulary";

export const ReportKind = Schema.Literals([
  "revenue",
  "vat_summary",
  "receivables",
  "expenses",
  "profit",
  "cashflow",
]);
export type ReportKind = typeof ReportKind.Type;

export const ReportPeriod = Schema.Struct({ from: IsoDate, to: IsoDate });
export type ReportPeriod = typeof ReportPeriod.Type;

export interface ReportQuery {
  readonly report: ReportKind;
  readonly period: ReportPeriod;
  readonly groupBy?: "month" | "contact" | "currency" | "category";
  readonly contactId?: ContactId;
}

export const CashflowPoint = Schema.Struct({
  month: Schema.String, // YYYY-MM
  in: Money,
  out: Money,
  net: Money,
});
export type CashflowPoint = typeof CashflowPoint.Type;

const ReportDocumentSummary = Schema.Struct({
  id: DocumentId,
  kind: DocumentKind,
  number: Schema.NullOr(Schema.String),
  contact: Schema.Struct({ id: Schema.NullOr(ContactId), name: Schema.String }),
});

export const ReceivableRow = Schema.Struct({
  ...ReportDocumentSummary.fields,
  currency: CurrencyCode,
  dueOn: Schema.NullOr(IsoDate),
  daysOverdue: Schema.Int,
  outstanding: Money,
  outstandingCzk: Money,
});
export type ReceivableRow = typeof ReceivableRow.Type;

/** Discriminated group key of an `AmountRow` in revenue or expenses reports. */
export const AmountRowGroup = Schema.Union([
  Schema.TaggedStruct("Month", { month: Schema.String }),
  Schema.TaggedStruct("Contact", { id: ContactId, name: Schema.String }),
  Schema.TaggedStruct("ContactName", { name: Schema.String }),
  Schema.TaggedStruct("UnassignedContact", {}),
  Schema.TaggedStruct("Currency", { currency: CurrencyCode }),
  Schema.TaggedStruct("Category", { category: Schema.String }),
  Schema.TaggedStruct("Uncategorized", {}),
]);
export type AmountRowGroup = typeof AmountRowGroup.Type;

/** One group of the revenue or expenses report. */
export const AmountRow = Schema.Struct({
  /** month `YYYY-MM`, contact id (or `name:<name>`), currency code, or category ("" = none). */
  key: Schema.String,
  group: Schema.optional(AmountRowGroup),
  label: Schema.NullOr(Schema.String),
  count: Schema.Int,
  net: Money,
  vat: Money,
  gross: Money,
  /** `currency` grouping only: the gross in the original currency. */
  original: Schema.NullOr(Money),
});
export type AmountRow = typeof AmountRow.Type;

export const AmountTotals = Schema.Struct({
  count: Schema.Int,
  net: Money,
  vat: Money,
  gross: Money,
});
export type AmountTotals = typeof AmountTotals.Type;

export const RevenueView = Schema.Struct({
  report: Schema.Literal("revenue"),
  period: ReportPeriod,
  groupBy: Schema.Literals(["month", "contact", "currency"]),
  rows: Schema.Array(AmountRow),
  totals: AmountTotals,
});
export type RevenueView = typeof RevenueView.Type;

export const ExpensesView = Schema.Struct({
  report: Schema.Literal("expenses"),
  period: ReportPeriod,
  groupBy: Schema.Literals(["month", "contact", "currency", "category"]),
  rows: Schema.Array(AmountRow),
  totals: AmountTotals,
  /** Incomplete Expenses left out of the figures. */
  incomplete: Schema.Int,
});
export type ExpensesView = typeof ExpensesView.Type;

export const ProfitRow = Schema.Struct({
  month: Schema.String,
  revenue: Money,
  expenses: Money,
  profit: Money,
});
export type ProfitRow = typeof ProfitRow.Type;

export const ProfitView = Schema.Struct({
  report: Schema.Literal("profit"),
  /** Added by the report service. A missing count means coverage is unknown. */
  incomplete: Schema.optionalKey(Schema.Int),
  period: ReportPeriod,
  rows: Schema.Array(ProfitRow),
  totals: Schema.Struct({ revenue: Money, expenses: Money, profit: Money }),
});
export type ProfitView = typeof ProfitView.Type;

export const CashflowView = Schema.Struct({
  report: Schema.Literal("cashflow"),
  period: ReportPeriod,
  points: Schema.Array(CashflowPoint),
  totals: Schema.Struct({ in: Money, out: Money, net: Money }),
});
export type CashflowView = typeof CashflowView.Type;

export const AgingBucket = Schema.Literals(["not_due", "1_30", "31_60", "61_90", "over_90"]);
export type AgingBucket = typeof AgingBucket.Type;

export const ReceivablesView = Schema.Struct({
  report: Schema.Literal("receivables"),
  period: ReportPeriod,
  asOf: IsoDate,
  buckets: Schema.Array(
    Schema.Struct({
      bucket: AgingBucket,
      count: Schema.Int,
      total: Money,
      documents: Schema.Array(ReceivableRow),
    }),
  ),
  total: Money,
  overdue: Schema.Struct({ total: Money, count: Schema.Int }),
});
export type ReceivablesView = typeof ReceivablesView.Type;

/** A drill-down reference: which entity a VAT figure comes from. */
export const VatSource = Schema.Union([
  Schema.TaggedStruct("Document", { id: DocumentId }),
  Schema.TaggedStruct("Expense", { id: ExpenseId }),
]);
export type VatSource = typeof VatSource.Type;

export const VatLine = Schema.Struct({
  /** Tax point month `YYYY-MM`. */
  month: Schema.String,
  treatment: VatTreatment,
  ratePercent: Schema.BigDecimal,
  base: Money,
  vat: Money,
  /** The documents and Expenses behind the figure (drill-down), sorted by kind then id. */
  documents: Schema.Array(VatSource),
});
export type VatLine = typeof VatLine.Type;

export const VatSummaryView = Schema.Struct({
  report: Schema.Literal("vat_summary"),
  /** Added by the report service. A missing count means coverage is unknown. */
  incomplete: Schema.optionalKey(Schema.Int),
  period: ReportPeriod,
  /** Issued documents, Payment Tax Documents and Credit Notes (Final Invoice advances netted), plus self-assessed reverse charge on Expenses. */
  output: Schema.Array(VatLine),
  /** Deductible input VAT from Expenses. */
  input: Schema.Array(VatLine),
  totals: Schema.Struct({ output: Money, input: Money, payable: Money }),
});
export type VatSummaryView = typeof VatSummaryView.Type;

export const ReportView = Schema.Union([
  RevenueView,
  ExpensesView,
  ProfitView,
  CashflowView,
  ReceivablesView,
  VatSummaryView,
]);
export type ReportView = typeof ReportView.Type;

export const DashboardActivity = Schema.Struct({
  id: Schema.String,
  kind: Schema.Literals(["sent", "viewed", "paid"]),
  at: Schema.String,
  document: ReportDocumentSummary,
});
export type DashboardActivity = typeof DashboardActivity.Type;

export const DashboardView = Schema.Struct({
  period: Schema.Struct({ from: IsoDate, to: IsoDate }),
  revenue: Money, // CZK, issued in period, as the revenue report
  unpaid: Money, // CZK, open receivables today
  overdue: Schema.Struct({ total: Money, count: Schema.Int }),
  expenses: Money, // CZK, complete Expenses in period
  incompleteExpenses: Schema.Int,
  cashflow: Schema.Array(CashflowPoint), // 12 months, oldest first
  overdueDocuments: Schema.Array(ReceivableRow),
  recentActivity: Schema.Array(DashboardActivity),
});
export type DashboardView = typeof DashboardView.Type;

export const FxRateView = Schema.Struct({
  currency: CurrencyCode,
  rate: Schema.BigDecimal,
  quantity: Schema.Int,
  fixingDate: IsoDate,
  source: Schema.Literal("cnb"),
});
export type FxRateView = typeof FxRateView.Type;

export const ExportJobView = Schema.Struct({
  id: ExportId,
  status: Schema.Literals(["running", "ready", "failed"]),
  createdAt: Schema.String,
  readyAt: Schema.NullOr(Schema.String),
  expiresAt: Schema.NullOr(Schema.String), // ready for 7 days
  sizeBytes: Schema.NullOr(Schema.Int),
});
export type ExportJobView = typeof ExportJobView.Type;

// Tax exports (Finanční správa EPO XML) --------------------------------------------------------

/** EPO structure codes Reports exports: VAT return, control statement, EC sales list, DPFO. */
export const TaxForm = Schema.Literals(["DPHDP3", "DPHKH1", "DPHSHV", "DPFDP7"]);
export type TaxForm = typeof TaxForm.Type;

/** Regional tax offices (`c_ufo`, krajské finanční úřady 451-464). */
export const TaxOfficeCode = Schema.Literals([
  "451",
  "452",
  "453",
  "454",
  "455",
  "456",
  "457",
  "458",
  "459",
  "460",
  "461",
  "462",
  "463",
  "464",
]);
export type TaxOfficeCode = typeof TaxOfficeCode.Type;

/** `typ_ds`: F natural person, P legal person. */
export const TaxSubjectType = Schema.Literals(["F", "P"]);
export type TaxSubjectType = typeof TaxSubjectType.Type;

export const Dphdp3FilingType = Schema.Literals(["B", "O", "D", "E"]);
export type Dphdp3FilingType = typeof Dphdp3FilingType.Type;
export const Dphkh1FilingType = Schema.Literals(["B", "O", "N", "E"]);
export type Dphkh1FilingType = typeof Dphkh1FilingType.Type;
export const DphshvFilingType = Schema.Literals(["R", "N"]);
export type DphshvFilingType = typeof DphshvFilingType.Type;
export const Dpfdp7FilingType = Schema.Literals(["B", "O", "D", "E"]);
export type Dpfdp7FilingType = typeof Dpfdp7FilingType.Type;

/**
 * Filing type as each form codes it. DPHDP3 and DPFDP7: B řádné, O opravné, D dodatečné,
 * E dodatečné opravné. DPHKH1: B, O, N následné, E. DPHSHV: R souhrnné, N následné.
 */
export const TaxFilingType = Schema.Literals(["B", "O", "D", "E", "N", "R"]);
export type TaxFilingType = typeof TaxFilingType.Type;

/** Filing types each form supports; the first is the default (řádné, DPHSHV souhrnné). */
export const TAX_FILING_TYPES: Readonly<Record<TaxForm, ReadonlyArray<TaxFilingType>>> = {
  DPHDP3: ["B", "O", "D", "E"],
  DPHKH1: ["B", "O", "N", "E"],
  DPHSHV: ["R", "N"],
  DPFDP7: ["B", "O", "D", "E"],
};

/**
 * Dodatečné (D, E) and následné (N, KH E) filings correct a period already filed. DPHDP3 D/E
 * and DPHSHV N carry only the changes against `previousFilings`; DPHKH1 N/E and DPFDP7 D/E
 * restate the whole period.
 */
export const isCorrectiveFiling = (filingType: TaxFilingType): boolean =>
  filingType === "D" || filingType === "E" || filingType === "N";

/** DPFDP7 §7 expenses: a flat-rate percentage (with its statutory cap) or actual expenses. */
export const IncomeExpenseMode = Schema.Literals([
  "flat_80",
  "flat_60",
  "flat_40",
  "flat_30",
  "actual",
]);
export type IncomeExpenseMode = typeof IncomeExpenseMode.Type;

const taxExportQueryCommon = {
  year: Schema.Int,
  office: TaxOfficeCode,
  /** `c_pracufo`, the territorial workplace (4 digits). DPFDP7 accepts "" to skip the profile default. */
  workplace: Schema.optional(Schema.String),
};

const vatPeriodQueryFields = {
  month: Schema.optional(Schema.Int),
  quarter: Schema.optional(Schema.Int),
  subjectType: Schema.optional(TaxSubjectType),
};

export const Dphdp3TaxExportQuery = Schema.Struct({
  form: Schema.Literal("DPHDP3"),
  ...taxExportQueryCommon,
  ...vatPeriodQueryFields,
  filingType: Schema.optional(Dphdp3FilingType),
  /** `d_zjist`, the day the reasons for a corrective filing were found. */
  discoveredOn: Schema.optional(IsoDate),
  /** DPHDP3 D/E: the reasons for the filing, written as `VetaR` lines of 72 characters. */
  reason: Schema.optional(Schema.String),
  /** DPHDP3 D/E: the EPO XML files already filed for the form and period. */
  previousFilings: Schema.String.pipe(Schema.Array, Schema.optional),
});
export type Dphdp3TaxExportQuery = typeof Dphdp3TaxExportQuery.Type;

export const Dphkh1TaxExportQuery = Schema.Struct({
  form: Schema.Literal("DPHKH1"),
  ...taxExportQueryCommon,
  ...vatPeriodQueryFields,
  filingType: Schema.optional(Dphkh1FilingType),
  /** `d_zjist`, the day the reasons for a corrective filing were found. */
  discoveredOn: Schema.optional(IsoDate),
  /** DPHKH1 N/E `c_jed_vyzvy`: the tax office call's reference, `99999999/99/9999-99999-999999`. */
  callReference: Schema.optional(Schema.String),
});
export type Dphkh1TaxExportQuery = typeof Dphkh1TaxExportQuery.Type;

export const DphshvTaxExportQuery = Schema.Struct({
  form: Schema.Literal("DPHSHV"),
  ...taxExportQueryCommon,
  ...vatPeriodQueryFields,
  filingType: Schema.optional(DphshvFilingType),
  /** DPHSHV N: the EPO XML files already filed for the form and period. */
  previousFilings: Schema.String.pipe(Schema.Array, Schema.optional),
});
export type DphshvTaxExportQuery = typeof DphshvTaxExportQuery.Type;

export const Dpfdp7TaxExportQuery = Schema.Struct({
  form: Schema.Literal("DPFDP7"),
  ...taxExportQueryCommon,
  subjectType: Schema.optional(Schema.Literal("F")),
  filingType: Schema.optional(Dpfdp7FilingType),
  expenseMode: Schema.optional(IncomeExpenseMode),
  /** `d_zjist`, the day the reasons for a corrective filing were found. */
  discoveredOn: Schema.optional(IsoDate),
  /** DPFDP7 D/E: the reasons for the filing, written as `VetaR` lines of 72 characters. */
  reason: Schema.optional(Schema.String),
  /** DPFDP7 D/E ř.78: the last known tax, whole CZK. */
  lastKnownTax: Schema.optional(Schema.Int),
  /** DPFDP7 D/E ř.81: the last known tax loss, whole CZK (0 when omitted). */
  lastKnownLoss: Schema.optional(Schema.Int),
});
export type Dpfdp7TaxExportQuery = typeof Dpfdp7TaxExportQuery.Type;

/**
 * One tax export request, discriminated by `form`. VAT forms take `month` or `quarter`
 * (exactly one); DPFDP7 takes the year only. Omitted options default per form.
 */
export const TaxExportQuery = Schema.Union([
  Dphdp3TaxExportQuery,
  Dphkh1TaxExportQuery,
  DphshvTaxExportQuery,
  Dpfdp7TaxExportQuery,
]);
export type TaxExportQuery = typeof TaxExportQuery.Type;

/**
 * Flat wire-level tax export request used at the HTTP boundary (where `:form` is a path param
 * and invalid cross-form combinations are validated into structured `Invalid` issues).
 */
export const TaxExportWireQuery = Schema.Struct({
  form: TaxForm,
  year: Schema.Int,
  month: Schema.optional(Schema.Int),
  quarter: Schema.optional(Schema.Int),
  office: TaxOfficeCode,
  workplace: Schema.optional(Schema.String),
  subjectType: Schema.optional(TaxSubjectType),
  filingType: Schema.optional(TaxFilingType),
  expenseMode: Schema.optional(IncomeExpenseMode),
  discoveredOn: Schema.optional(IsoDate),
  callReference: Schema.optional(Schema.String),
  reason: Schema.optional(Schema.String),
  previousFilings: Schema.String.pipe(Schema.Array, Schema.optional),
  lastKnownTax: Schema.optional(Schema.Int),
  lastKnownLoss: Schema.optional(Schema.Int),
});
export type TaxExportWireQuery = typeof TaxExportWireQuery.Type;

/** Add a code here also to the api-contract test pinning the GET alias's frozen subset. */
export const TaxExportWarningCode = Schema.Literals([
  "missing_taxpayer_dic", // VetaP needs the Issuing Entity's DIČ
  "not_vat_payer", // the Tax Regime in the period does not file this VAT form
  "missing_counterparty_dic", // KH: a document over 10,000 CZK whose counterparty has no DIČ
  "reverse_charge_code_assumed", // KH A1/B1: kod_pred_pl defaulted, check it in EPO
  "missing_supplier_document_number", // KH: an Expense without the supplier's number
  "missing_eu_vat_id", // SH: an EU supply whose buyer has no VAT ID (blocks)
  "invalid_eu_vat_id", // SH: a buyer VAT ID VIES cannot take (Czech, too long, XI services) (blocks)
  "unknown_supplier_origin", // DPH/KH: a self-assessed Expense whose supplier's state is unknown (blocks)
  "subject_type_mismatch", // the chosen person type contradicts the Issuing Entity's legal form (blocks)
  "dpfo_year_unsupported", // DPFDP7 01.01.02 accepts tax years 2024 and 2025 only (blocks)
  "dpfo_accrual_basis", // §7 income counted by issue date, not by payment
  "dpfo_complete_in_epo", // CZ-NACE, months of activity, advances and deductions are entered in EPO
  "dpfo_profile_applied", // the Tax Profile's family, deductions and advances are in the return
  "dpfo_profile_year_missing", // the Tax Profile has family or disability facts but no months for the year
  "dpfo_attachment_required", // claims need confirmations attached in EPO; `subject` lists their PP_* codes
  "gift_deduction_below_minimum", // gifts under 2 % of the base and under 1,000 CZK are not deductible
  "gift_deduction_capped", // gifts above 30 % of the base were cut to it
  "mortgage_interest_capped", // housing loan interest above the yearly or monthly cap was cut to it
  "savings_deduction_capped", // pension, life insurance, DIP and care insurance above 48,000 CZK were cut
  "tax_bonus_income_test", // §7 revenue under 6× the minimum wage: the child tax bonus is left out
  "flat_rate_cap_applied", // flat-rate expenses hit the statutory cap
  "incomplete_expenses", // incomplete Expenses are left out
  "no_activity", // nothing to report in the period
  "discovery_date_required", // DPHDP3/DPFDP7 D/E need d_zjist (blocks)
  "discovery_date_invalid", // d_zjist lies before the period or after today (blocks)
  "kh_trigger_required", // DPHKH1 N/E need either d_zjist or c_jed_vyzvy, not both (blocks)
  "previous_filing_required", // DPHDP3 D/E and DPHSHV N need the filings they correct (blocks)
  "previous_filing_invalid", // a previous filing is not EPO XML of the form (blocks)
  "previous_filing_mismatch", // a previous filing is for another period or taxpayer (blocks)
  "previous_filing_baseline", // previous filings need exactly one řádné/opravné (SH: souhrnné) filing (blocks)
  "previous_filing_duplicate", // the same previous filing was given twice (blocks)
  "previous_filing_order", // two DPHSHV N filings share a filing date; their given order is used
  "previous_filing_manual_rows", // previous rows Kvitbit does not compute are left unchanged
  "previous_filing_assessed", // the tax office may have assessed figures other than those filed
  "no_changes", // the corrective filing reports no change (blocks)
  "last_known_tax_required", // DPFDP7 D/E need ř.78, the last known tax (blocks)
  "supplementary_reason_missing", // a dodatečné filing lowering or keeping the tax needs reasons (§141(5))
  "dpfo_difference_provisional", // ř.79/80 change once the return is completed in EPO
  "dpfo_profile_withheld", // the caller may not export the Tax Profile, so the return leaves it out
]);
export type TaxExportWarningCode = typeof TaxExportWarningCode.Type;

/** `error` blocks the download (the file would be rejected); the rest are advisory. */
export const TaxExportWarning = Schema.Struct({
  code: TaxExportWarningCode,
  severity: Schema.Literals(["error", "warning", "info"]),
  /** The document or Expense it concerns (number, else id), when it concerns one. */
  subject: Schema.optional(Schema.String),
  amount: Schema.optional(Money),
  count: Schema.optional(Schema.Int),
});
export type TaxExportWarning = typeof TaxExportWarning.Type;

/** Add a key here also to the api-contract test pinning the GET alias's frozen subset. */
export const TaxSummaryKey = Schema.Literals([
  // DPHDP3
  "output_vat",
  "input_vat",
  "vat_payable",
  "excess_deduction",
  // DPHKH1
  "kh_a1_rows",
  "kh_a2_rows",
  "kh_a4_rows",
  "kh_a5_base",
  "kh_b1_rows",
  "kh_b2_rows",
  "kh_b3_base",
  // DPHSHV
  "sh_rows",
  "sh_goods",
  "sh_services",
  // DPFDP7
  "income",
  "expenses",
  "tax_base",
  "tax_base_rounded",
  "tax",
  "tax_after_credits",
  "deductions", // ř.54, from the Tax Profile
  "tax_credits", // ř.70
  "child_benefit", // ř.72
  "tax_bonus", // ř.77a
  "advances_paid", // ř.84-86
  "tax_balance", // ř.91: to pay (+) or overpaid (−)
  // Corrective filings
  "vat_difference", // DPHDP3 D/E ř.66
  "sh_storno_rows", // DPHSHV N cancelled rows
  "tax_difference", // DPFDP7 D/E ř.80
]);
export type TaxSummaryKey = typeof TaxSummaryKey.Type;

/** A headline figure: an amount (CZK) or a row count. */
export const TaxSummaryLine = Schema.Struct({
  key: TaxSummaryKey,
  amount: Schema.optional(Money),
  count: Schema.optional(Schema.Int),
});
export type TaxSummaryLine = typeof TaxSummaryLine.Type;

/**
 * DPFDP7 only: whether the Workspace's Tax Profile fed the return, and the filing defaults it
 * holds (a client may preselect them; omitted query options already fall back to them).
 */
export const TaxExportProfileUse = Schema.Struct({
  applied: Schema.Boolean,
  officeCode: Schema.optional(TaxOfficeCode),
  workplaceCode: Schema.optional(Schema.String),
  expenseMode: Schema.optional(IncomeExpenseMode),
});
export type TaxExportProfileUse = typeof TaxExportProfileUse.Type;

/** One populated DPHDP3 field, with the exact signed whole-CZK text written to EPO XML. */
export const Dphdp3Field = Schema.Struct({
  row: Schema.Int,
  record: Schema.Literals(["Veta1", "Veta2", "Veta4", "Veta6"]),
  column: Schema.Literals(["base", "tax", "deduction", "total"]),
  attribute: Schema.String,
  valueCzk: Schema.String,
});
export type Dphdp3Field = typeof Dphdp3Field.Type;

const purchaseIdentity = {
  expenseId: ExpenseId,
  supplierName: Schema.String,
  supplierDocumentNumber: Schema.NullOr(Schema.String),
  taxPoint: IsoDate,
};
const assessedAmounts = { baseCzk: Schema.String, taxCzk: Schema.String };
const Dphdp3Purchase = Schema.Struct({ ...purchaseIdentity, row: Schema.Int, ...assessedAmounts });
const Dphkh1A2 = Schema.Struct({
  ...purchaseIdentity,
  entry: Schema.Int,
  standard: Schema.Struct(assessedAmounts),
  reduced: Schema.Struct(assessedAmounts),
});

export const MonthlyTaxExportPeriod = Schema.Struct({
  year: Schema.Int,
  month: Schema.Int,
  quarter: Schema.Null,
  from: IsoDate,
  to: IsoDate,
});
export const QuarterlyTaxExportPeriod = Schema.Struct({
  year: Schema.Int,
  month: Schema.Null,
  quarter: Schema.Int,
  from: IsoDate,
  to: IsoDate,
});
export const YearlyTaxExportPeriod = Schema.Struct({
  year: Schema.Int,
  month: Schema.Null,
  quarter: Schema.Null,
  from: IsoDate,
  to: IsoDate,
});
export const VatTaxExportPeriod = Schema.Union([MonthlyTaxExportPeriod, QuarterlyTaxExportPeriod]);
export type VatTaxExportPeriod = typeof VatTaxExportPeriod.Type;
export const TaxExportPeriod = Schema.Union([
  MonthlyTaxExportPeriod,
  QuarterlyTaxExportPeriod,
  YearlyTaxExportPeriod,
]);
export type TaxExportPeriod = typeof TaxExportPeriod.Type;

const taxExportViewCommon = {
  /** `<FORM>-<period>.xml`, e.g. `DPHDP3-2026-11.xml`, `DPHKH1-2026-Q3.xml`, `DPFDP7-2025.xml`. */
  filename: Schema.String,
  summary: Schema.Array(TaxSummaryLine),
  warnings: Schema.Array(TaxExportWarning),
  /** True when a warning has severity `error`; the file download then fails Invalid. */
  blocked: Schema.Boolean,
  /** Populated by core for DPFDP7 only; kept optional on the wire for backwards compatibility. */
  taxProfile: Schema.optional(TaxExportProfileUse),
};

export const Dphdp3TaxExportView = Schema.Struct({
  form: Schema.Literal("DPHDP3"),
  period: VatTaxExportPeriod,
  ...taxExportViewCommon,
  /** DPHDP3 only. B/O period values or D/E differences, one entry per emitted attribute. */
  dphdp3Rows: Dphdp3Field.pipe(Schema.Array, Schema.optionalKey),
  /** With expense.read, per-document contributions before whole-row rounding. Omitted on D/E returns. */
  dphdp3Purchases: Dphdp3Purchase.pipe(Schema.Array, Schema.optionalKey),
});
export type Dphdp3TaxExportView = typeof Dphdp3TaxExportView.Type;

export const Dphkh1TaxExportView = Schema.Struct({
  form: Schema.Literal("DPHKH1"),
  period: VatTaxExportPeriod,
  ...taxExportViewCommon,
  /** With expense.read, one-based VetaA2 order and full assessed CZK amounts by rate. */
  dphkh1A2: Dphkh1A2.pipe(Schema.Array, Schema.optionalKey),
});
export type Dphkh1TaxExportView = typeof Dphkh1TaxExportView.Type;

export const DphshvTaxExportView = Schema.Struct({
  form: Schema.Literal("DPHSHV"),
  period: VatTaxExportPeriod,
  ...taxExportViewCommon,
});
export type DphshvTaxExportView = typeof DphshvTaxExportView.Type;

export const Dpfdp7TaxExportView = Schema.Struct({
  form: Schema.Literal("DPFDP7"),
  period: YearlyTaxExportPeriod,
  ...taxExportViewCommon,
});
export type Dpfdp7TaxExportView = typeof Dpfdp7TaxExportView.Type;

export const TaxExportView = Schema.Union([
  Dphdp3TaxExportView,
  Dphkh1TaxExportView,
  DphshvTaxExportView,
  Dpfdp7TaxExportView,
]);
export type TaxExportView = typeof TaxExportView.Type;

export class Reports extends Context.Service<
  Reports,
  {
    readonly run: (
      caller: Caller,
      q: ReportQuery,
    ) => Effect.Effect<ReportView, Invalid | Unavailable | Forbidden>;
    readonly export: (
      caller: Caller,
      q: ReportQuery,
      format: "csv" | "pdf",
    ) => Effect.Effect<FileDownload, Invalid | Unavailable | Forbidden>;
    /** Dashboard tiles and a 12-month cashflow series ending at period.to (report.run). */
    readonly dashboard: (
      caller: Caller,
      period: ReportPeriod,
    ) => Effect.Effect<DashboardView, Invalid | Unavailable | Forbidden>;
    /** Tax export preview: headline figures, DPHDP3 fields and warnings for one EPO form (report.export). */
    readonly taxExportPreview: (
      caller: Caller,
      q: TaxExportQuery,
    ) => Effect.Effect<TaxExportView, Invalid | Unavailable | Forbidden>;
    /**
     * The EPO XML file (UTF-8, `application/xml`) for MOJE daně "Načíst ze souboru"
     * (report.export). Invalid{request.malformed, reason `tax_export_blocked`} when the preview has
     * an `error` warning.
     */
    readonly taxExportFile: (
      caller: Caller,
      q: TaxExportQuery,
    ) => Effect.Effect<FileDownload, Invalid | Unavailable | Forbidden>;
    /** CNB fixing for a currency on a date, through the fx_fixings cache (report.run). */
    readonly fxRate: (
      caller: Caller,
      q: {
        readonly currency: CurrencyCode;
        readonly on: IsoDate;
      },
    ) => Effect.Effect<FxRateView, Invalid | Unavailable | Forbidden>;

    // Full data export (report.export): ZIP of document PDFs, Expense attachments and CSVs.
    /** Starts the DataExport workflow. Returns the running job when one is already running. */
    readonly startExport: <E extends OnClaimError = never>(
      caller: Caller,
      opts?: RequestOptions<E>,
    ) => Effect.Effect<ExportJobView, Conflict | Unavailable | Forbidden | E>;
    readonly getExport: (
      caller: Caller,
      id: ExportId,
    ) => Effect.Effect<ExportJobView, NotFound | Unavailable | Forbidden>;
    /** The ZIP. Conflict{illegal_transition, export.not_ready} while running or failed; NotFound after expiry. */
    readonly exportFile: (
      caller: Caller,
      id: ExportId,
    ) => Effect.Effect<FileDownload, NotFound | Conflict | Unavailable | Forbidden>;
  }
>()("@kvitbit/domain/modules/reports") {}
