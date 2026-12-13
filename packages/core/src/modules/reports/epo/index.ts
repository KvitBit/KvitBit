/**
 * EPO XML tax exports (Finanční správa "Načíst ze souboru"): DPHDP3 VAT return, DPHKH1 control
 * statement, DPHSHV EC sales list and DPFDP7 personal income tax return with Příloha č. 1.
 * Pure: `resolveTaxQuery` validates a request, `epoContext` classifies the rows the service
 * read, and `buildTaxExport` renders the form with its summary and warnings.
 */
import type {
  IsoDate,
  TaxExportQuery,
  TaxExportView,
  TaxExportWarning,
  TaxForm,
  TaxProfile,
  TaxSubjectType,
} from "@kvitbit/domain/contract";
import { compatibleWorkplace, Invalid, TAX_FILING_TYPES } from "@kvitbit/domain/contract";
import * as EffectArray from "effect/Array";
import * as BigDecimal from "effect/BigDecimal";
import * as Effect from "effect/Effect";
import * as Fn from "effect/Function";
import * as Struct from "effect/Struct";
import { profit, regimeOn } from "../compute";
import type { ReportDocument, ReportExpense, ReportTaxpayer, TaxRegimePeriod } from "../source";
import { correctionIssues, correctionOf, isDeltaFiling, triggerWarnings } from "./correction";
import { dpfdp7 } from "./dpfdp7";
import { dphdp3 } from "./dphdp3";
import { dphkh1 } from "./dphkh1";
import { dphshv } from "./dphshv";
import { purchasesOf, salesOf } from "./ledger";
import type { EpoBuilder, EpoContext, EpoIncome, EpoQuery } from "./model";
import { subjectTypeOf, taxpayerDic } from "./party";
import { periodLabel, periodOf } from "./period";
import { epoDocument } from "./xml";

export type { EpoContext, EpoQuery, EpoResult } from "./model";

const BUILDERS: Readonly<Record<TaxForm, EpoBuilder>> = {
  DPHDP3: dphdp3,
  DPHKH1: dphkh1,
  DPHSHV: dphshv,
  DPFDP7: dpfdp7,
};

const WORKPLACE = /^[0-9]{4}$/u;

interface QueryIssue {
  readonly path: string;
  readonly reason: string;
}

const between = (value: number | undefined, min: number, max: number) =>
  value === undefined || (Number.isInteger(value) && value >= min && value <= max);

const periodIssues = (q: TaxExportQuery): ReadonlyArray<QueryIssue> => {
  const issues: Array<QueryIssue> = [];
  if (!between(q.year, 2000, 2099)) issues.push({ path: "year", reason: "out_of_range" });
  if (!between(q.month, 1, 12)) issues.push({ path: "month", reason: "out_of_range" });
  if (!between(q.quarter, 1, 4)) issues.push({ path: "quarter", reason: "out_of_range" });
  const both = q.month !== undefined && q.quarter !== undefined;
  const neither = q.month === undefined && q.quarter === undefined;
  if (q.form === "DPFDP7" && !neither) issues.push({ path: "month", reason: "yearly_form" });
  if (q.form !== "DPFDP7" && (both || neither)) {
    issues.push({ path: "month", reason: "month_or_quarter" });
  }
  return issues;
};

const optionIssues = (q: TaxExportQuery): ReadonlyArray<QueryIssue> => {
  const issues: Array<QueryIssue> = [];
  if (
    q.workplace !== undefined &&
    !(q.form === "DPFDP7" && q.workplace === "") &&
    !WORKPLACE.test(q.workplace)
  ) {
    issues.push({ path: "workplace", reason: "four_digits" });
  }
  if (compatibleWorkplace({ office: q.office, code: q.workplace }) !== q.workplace) {
    issues.push({ path: "workplace", reason: "office_mismatch" });
  }
  if (q.filingType !== undefined && !TAX_FILING_TYPES[q.form].includes(q.filingType)) {
    issues.push({ path: "filingType", reason: "not_supported" });
  }
  if (q.form === "DPFDP7" && q.subjectType === "P") {
    issues.push({ path: "subjectType", reason: "natural_person_form" });
  }
  issues.push(...quarterlyKhIssues(q.form, q.subjectType, q.quarter));
  return issues;
};

// §101e: only a natural person on quarterly VAT may file the control statement quarterly.
const quarterlyKhIssues = (
  form: TaxForm,
  subjectType: TaxSubjectType | undefined,
  quarter: number | undefined,
): ReadonlyArray<QueryIssue> =>
  form === "DPHKH1" && subjectType === "P" && quarter !== undefined
    ? [{ path: "quarter", reason: "monthly_for_legal_person" }]
    : [];

const toIssue = (i: QueryIssue) => ({
  path: [i.path],
  code: "request.malformed" as const,
  params: { reason: i.reason },
});

const toInvalid = (first: QueryIssue, rest: ReadonlyArray<QueryIssue>) =>
  Invalid.make({ issues: [toIssue(first), ...EffectArray.map(rest, toIssue)] });

/** Validates a request and applies the defaults; Invalid{request.malformed} per bad field. */
export const resolveTaxQuery = Effect.fn("resolveTaxQuery")(function* (q: TaxExportQuery) {
  const filingType = q.filingType ?? TAX_FILING_TYPES[q.form][0] ?? "B";
  const issues = [...periodIssues(q), ...optionIssues(q), ...correctionIssues(q, filingType)];
  const [first, ...rest] = issues;
  if (first !== undefined) return yield* toInvalid(first, rest);
  const query: EpoQuery = {
    form: q.form,
    period: periodOf(q),
    office: q.office,
    workplace: q.workplace === "" ? undefined : q.workplace,
    subjectType: q.subjectType ?? "F",
    filingType,
    expenseMode: q.expenseMode ?? "flat_60",
    correction: correctionOf(q),
  };
  return query;
});

/**
 * DPFDP7: a workplace or expense mode the request omits falls back to the Tax Profile's filing
 * defaults (the office is a required request field).
 */
export const withProfileDefaults = ({
  request,
  query,
  profile,
}: {
  readonly request: TaxExportQuery;
  readonly query: EpoQuery;
  readonly profile: TaxProfile | null;
}): EpoQuery =>
  query.form !== "DPFDP7" || profile === null
    ? query
    : {
        ...query,
        workplace:
          request.workplace === ""
            ? undefined
            : (request.workplace ??
              (profile.officeCode === undefined || profile.officeCode === request.office
                ? compatibleWorkplace({ office: request.office, code: profile.workplaceCode })
                : undefined)),
        expenseMode: request.expenseMode ?? profile.defaultExpenseMode ?? query.expenseMode,
      };

/**
 * The person type once the taxpayer is read: the requested one, else what the Issuing Entity's
 * legal form shows, else F. DPFDP7 is always F. The quarterly control statement check runs
 * again on an inferred P.
 */
export const settleSubjectType = Effect.fn("settleSubjectType")(function* (
  request: TaxExportQuery,
  query: EpoQuery,
  taxpayer: ReportTaxpayer | null,
) {
  if (query.form === "DPFDP7") return query;
  const subjectType =
    request.subjectType ?? subjectTypeOf(taxpayer?.legalForm ?? null) ?? query.subjectType;
  const [first, ...rest] = quarterlyKhIssues(
    query.form,
    subjectType,
    query.period.quarter ?? undefined,
  );
  if (first !== undefined) return yield* toInvalid(first, rest);
  const settled: EpoQuery = { ...query, subjectType };
  return settled;
});

/** What the service reads for one export. */
export interface TaxExportData {
  readonly taxpayer: ReportTaxpayer | null;
  readonly regimes: ReadonlyArray<TaxRegimePeriod>;
  /** By tax point for VAT forms, by issue date for DPFDP7. */
  readonly documents: ReadonlyArray<ReportDocument>;
  readonly expenses: ReadonlyArray<ReportExpense>;
  readonly incompleteExpenses: number;
  readonly filedOn: IsoDate;
  /** DPFDP7 only; null without a Tax Profile. */
  readonly taxProfile: TaxProfile | null;
}

const NO_TAXPAYER: ReportTaxpayer = {
  name: "",
  legalForm: null,
  ico: null,
  dic: null,
  street: null,
  city: null,
  postalCode: null,
  country: "CZ",
  email: null,
  phone: null,
};

const ZERO_INCOME: EpoIncome = {
  revenue: BigDecimal.fromBigInt(0n),
  expenses: BigDecimal.fromBigInt(0n),
  incompleteExpenses: 0,
};

const incomeOf = (query: EpoQuery, data: TaxExportData): EpoIncome => {
  if (query.form !== "DPFDP7") return ZERO_INCOME;
  const view = profit(data.documents, data.expenses, data.regimes, query.period);
  return {
    revenue: view.totals.revenue.amount,
    expenses: view.totals.expenses.amount,
    incompleteExpenses: data.incompleteExpenses,
  };
};

export const epoContext: {
  (data: TaxExportData): (query: EpoQuery) => EpoContext;
  (query: EpoQuery, data: TaxExportData): EpoContext;
} = Fn.dual(2, (query: EpoQuery, data: TaxExportData): EpoContext => {
  const yearly = query.form === "DPFDP7";
  return {
    query,
    taxpayer: data.taxpayer ?? NO_TAXPAYER,
    regime: regimeOn(data.regimes, query.period.to),
    filedOn: data.filedOn,
    sales: yearly ? [] : salesOf(data.documents, query.period),
    purchases: yearly
      ? []
      : purchasesOf(data.expenses, query.period, (date) => regimeOn(data.regimes, date)),
    income: incomeOf(query, data),
    taxProfile: yearly ? data.taxProfile : null,
  };
});

const FORM_REGIMES: Readonly<Record<TaxForm, ReadonlySet<string>>> = {
  DPHDP3: new Set(["vat_payer", "identified_person"]),
  DPHKH1: new Set(["vat_payer"]),
  DPHSHV: new Set(["vat_payer", "identified_person"]),
  DPFDP7: new Set(["vat_payer", "identified_person", "non_vat_payer"]),
};

/** Warnings every form shares: the taxpayer's DIČ, the regime, an empty VAT period. */
export const commonWarnings = (ctx: EpoContext): ReadonlyArray<TaxExportWarning> => {
  const warnings: Array<TaxExportWarning> = [];
  if (taxpayerDic(ctx.taxpayer) === null) {
    warnings.push({ code: "missing_taxpayer_dic", severity: "error" });
  }
  const shown = subjectTypeOf(ctx.taxpayer.legalForm);
  if (shown !== null && shown !== ctx.query.subjectType) {
    warnings.push({ code: "subject_type_mismatch", severity: "error" });
  }
  if (!FORM_REGIMES[ctx.query.form].has(ctx.regime)) {
    warnings.push({ code: "not_vat_payer", severity: "warning" });
  }
  // A filing of changes only is judged by its changes (`no_changes`), not by the period's rows.
  const periodRows = ctx.query.form !== "DPFDP7" && !isDeltaFiling(ctx);
  if (periodRows && ctx.sales.length === 0 && ctx.purchases.length === 0) {
    warnings.push({ code: "no_activity", severity: "info" });
  }
  return warnings;
};

/** `DPHDP3-2026-11.xml`, `DPHKH1-2026-Q3.xml`, `DPFDP7-2025.xml`. */
export const taxExportFilename = (query: EpoQuery): string =>
  `${query.form}-${periodLabel(query.period)}.xml`;

export const buildTaxExport = (
  ctx: EpoContext,
): { readonly view: TaxExportView; readonly xml: string } => {
  const result = BUILDERS[ctx.query.form](ctx);
  const warnings = [...commonWarnings(ctx), ...triggerWarnings(ctx), ...result.warnings];
  const { period } = ctx.query;
  return {
    view: {
      form: ctx.query.form,
      period: {
        year: period.year,
        month: period.month,
        quarter: period.quarter,
        from: period.from,
        to: period.to,
      },
      filename: taxExportFilename(ctx.query),
      summary: result.summary,
      ...Struct.pick(result, ["dphdp3Rows", "dphdp3Purchases", "dphkh1A2"]),
      warnings,
      blocked: EffectArray.some(warnings, (w) => w.severity === "error"),
      taxProfile: result.taxProfile,
    },
    xml: epoDocument(ctx.query.form, result.vety),
  };
};
