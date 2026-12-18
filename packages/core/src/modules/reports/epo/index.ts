/**
 * EPO XML tax exports (Finanční správa "Načíst ze souboru"): DPHDP3 VAT return, DPHKH1 control
 * statement, DPHSHV EC sales list and DPFDP7 personal income tax return with Příloha č. 1.
 * Pure: `resolveTaxQuery` validates a request, `epoContext` classifies the rows the service
 * read, and `buildTaxExport` renders the form with its summary and warnings.
 */
import type {
  Dpfdp7TaxExportQuery,
  Dphdp3TaxExportQuery,
  Dphkh1TaxExportQuery,
  DphshvTaxExportQuery,
  IsoDate,
  TaxExportQuery,
  TaxExportView,
  TaxExportWarning,
  TaxExportWireQuery,
  TaxFilingType,
  TaxForm,
  TaxProfile,
  TaxSubjectType,
} from "@kvitbit/domain/contract";
import {
  compatibleWorkplace,
  Dpfdp7FilingType,
  Dphdp3FilingType,
  Dphkh1FilingType,
  DphshvFilingType,
  Invalid,
  TAX_FILING_TYPES,
} from "@kvitbit/domain/contract";
import * as EffectArray from "effect/Array";
import * as BigDecimal from "effect/BigDecimal";
import * as Effect from "effect/Effect";
import * as Fn from "effect/Function";
import * as Schema from "effect/Schema";
import { profit, regimeOn } from "../compute";
import type { ReportDocument, ReportExpense, ReportTaxpayer, TaxRegimePeriod } from "../source";
import {
  correctionIssues,
  dpfdp7CorrectionOf,
  dphdp3CorrectionOf,
  dphkh1CorrectionOf,
  dphshvCorrectionOf,
  isDeltaFiling,
  triggerWarnings,
} from "./correction";
import { dpfdp7 } from "./dpfdp7";
import { dphdp3 } from "./dphdp3";
import { dphkh1 } from "./dphkh1";
import { dphshv } from "./dphshv";
import { purchasesOf, salesOf } from "./ledger";
import type { EpoContext, EpoIncome, EpoQuery, EpoResult } from "./model";
import { subjectTypeOf, taxpayerDic } from "./party";
import { periodLabel, toVatViewPeriod, vatPeriodOf, yearlyPeriod } from "./period";
import { epoDocument } from "./xml";

export type { EpoContext, EpoQuery, EpoResult } from "./model";

const isDphdp3FilingType = Schema.is(Dphdp3FilingType);
const isDphkh1FilingType = Schema.is(Dphkh1FilingType);
const isDphshvFilingType = Schema.is(DphshvFilingType);
const isDpfdp7FilingType = Schema.is(Dpfdp7FilingType);

const WORKPLACE = /^[0-9]{4}$/u;

interface QueryIssue {
  readonly path: string;
  readonly reason: string;
}

const between = (value: number | undefined, min: number, max: number) =>
  value === undefined || (Number.isInteger(value) && value >= min && value <= max);

const periodIssues = (q: TaxExportWireQuery): ReadonlyArray<QueryIssue> => {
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

const optionIssues = (q: TaxExportWireQuery): ReadonlyArray<QueryIssue> => {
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
  code: "report.export_invalid" as const,
  params: { reason: i.reason },
});

const toInvalid = (first: QueryIssue, rest: ReadonlyArray<QueryIssue>) =>
  Invalid.make({ issues: [toIssue(first), ...EffectArray.map(rest, toIssue)] });

const defaultFilingType = (form: TaxForm): TaxFilingType => TAX_FILING_TYPES[form][0] ?? "B";

const validateWireQuery = (q: TaxExportWireQuery) => {
  const filingType = q.filingType ?? defaultFilingType(q.form);
  const issues = [...periodIssues(q), ...optionIssues(q), ...correctionIssues(q, filingType)];
  const [first, ...rest] = issues;
  return first === undefined ? null : toInvalid(first, rest);
};

const commonWireFields = (q: TaxExportWireQuery) => ({
  year: q.year,
  office: q.office,
  ...(q.workplace !== undefined && { workplace: q.workplace }),
});

const vatWireFields = (q: TaxExportWireQuery) => ({
  ...commonWireFields(q),
  ...(q.month !== undefined && { month: q.month }),
  ...(q.quarter !== undefined && { quarter: q.quarter }),
  ...(q.subjectType !== undefined && { subjectType: q.subjectType }),
});

const toDphdp3Query = (q: TaxExportWireQuery): Dphdp3TaxExportQuery => ({
  form: "DPHDP3",
  ...vatWireFields(q),
  ...(q.filingType !== undefined &&
    isDphdp3FilingType(q.filingType) && { filingType: q.filingType }),
  ...(q.discoveredOn !== undefined && { discoveredOn: q.discoveredOn }),
  ...(q.reason !== undefined && { reason: q.reason }),
  ...(q.previousFilings !== undefined && { previousFilings: q.previousFilings }),
});

const toDphkh1Query = (q: TaxExportWireQuery): Dphkh1TaxExportQuery => ({
  form: "DPHKH1",
  ...vatWireFields(q),
  ...(q.filingType !== undefined &&
    isDphkh1FilingType(q.filingType) && { filingType: q.filingType }),
  ...(q.discoveredOn !== undefined && { discoveredOn: q.discoveredOn }),
  ...(q.callReference !== undefined && { callReference: q.callReference }),
});

const toDphshvQuery = (q: TaxExportWireQuery): DphshvTaxExportQuery => ({
  form: "DPHSHV",
  ...vatWireFields(q),
  ...(q.filingType !== undefined &&
    isDphshvFilingType(q.filingType) && { filingType: q.filingType }),
  ...(q.previousFilings !== undefined && { previousFilings: q.previousFilings }),
});

const toDpfdp7Query = (q: TaxExportWireQuery): Dpfdp7TaxExportQuery => ({
  form: "DPFDP7",
  ...commonWireFields(q),
  ...(q.subjectType === "F" && { subjectType: "F" as const }),
  ...(q.filingType !== undefined &&
    isDpfdp7FilingType(q.filingType) && { filingType: q.filingType }),
  ...(q.expenseMode !== undefined && { expenseMode: q.expenseMode }),
  ...(q.discoveredOn !== undefined && { discoveredOn: q.discoveredOn }),
  ...(q.reason !== undefined && { reason: q.reason }),
  ...(q.lastKnownTax !== undefined && { lastKnownTax: q.lastKnownTax }),
  ...(q.lastKnownLoss !== undefined && { lastKnownLoss: q.lastKnownLoss }),
});

const narrowWireQuery = (q: TaxExportWireQuery): TaxExportQuery => {
  switch (q.form) {
    case "DPHDP3":
      return toDphdp3Query(q);
    case "DPHKH1":
      return toDphkh1Query(q);
    case "DPHSHV":
      return toDphshvQuery(q);
    case "DPFDP7":
      return toDpfdp7Query(q);
  }
};

/** Validates a flat wire request and narrows it to a discriminated `TaxExportQuery`. */
export const parseTaxExportQuery = Effect.fn("parseTaxExportQuery")(function* (
  q: TaxExportWireQuery,
): Effect.fn.Return<TaxExportQuery, Invalid> {
  const invalid = validateWireQuery(q);
  if (invalid !== null) return yield* invalid;
  return narrowWireQuery(q);
});

const buildEpoQuery = (q: TaxExportWireQuery): EpoQuery => {
  const office = q.office;
  const workplace = q.workplace === "" ? undefined : q.workplace;
  const subjectType = q.subjectType ?? "F";
  switch (q.form) {
    case "DPHDP3":
      return {
        form: "DPHDP3",
        period: vatPeriodOf(q),
        office,
        workplace,
        subjectType,
        filingType:
          q.filingType !== undefined && isDphdp3FilingType(q.filingType) ? q.filingType : "B",
        correction: dphdp3CorrectionOf(q),
      };
    case "DPHKH1":
      return {
        form: "DPHKH1",
        period: vatPeriodOf(q),
        office,
        workplace,
        subjectType,
        filingType:
          q.filingType !== undefined && isDphkh1FilingType(q.filingType) ? q.filingType : "B",
        correction: dphkh1CorrectionOf(q),
      };
    case "DPHSHV":
      return {
        form: "DPHSHV",
        period: vatPeriodOf(q),
        office,
        workplace,
        subjectType,
        filingType:
          q.filingType !== undefined && isDphshvFilingType(q.filingType) ? q.filingType : "R",
        correction: dphshvCorrectionOf(q),
      };
    case "DPFDP7":
      return {
        form: "DPFDP7",
        period: yearlyPeriod(q.year),
        office,
        workplace,
        subjectType: "F",
        filingType:
          q.filingType !== undefined && isDpfdp7FilingType(q.filingType) ? q.filingType : "B",
        expenseMode: q.expenseMode ?? "flat_60",
        correction: dpfdp7CorrectionOf(q),
      };
  }
};

/** Validates a request and applies the defaults; Invalid{request.malformed} per bad field. */
export const resolveTaxQuery = Effect.fn("resolveTaxQuery")(function* (
  q: TaxExportQuery | TaxExportWireQuery,
): Effect.fn.Return<EpoQuery, Invalid> {
  const invalid = validateWireQuery(q);
  if (invalid !== null) return yield* invalid;
  return buildEpoQuery(q);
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
  readonly request: TaxExportQuery | TaxExportWireQuery;
  readonly query: EpoQuery;
  readonly profile: TaxProfile | null;
}): EpoQuery => {
  if (query.form !== "DPFDP7" || profile === null) return query;
  const requestedExpenseMode = request.form === "DPFDP7" ? request.expenseMode : undefined;
  const fallbackWorkplace =
    profile.officeCode === undefined || profile.officeCode === request.office
      ? compatibleWorkplace({ office: request.office, code: profile.workplaceCode })
      : undefined;
  return {
    ...query,
    workplace: request.workplace === "" ? undefined : (request.workplace ?? fallbackWorkplace),
    expenseMode: requestedExpenseMode ?? profile.defaultExpenseMode ?? query.expenseMode,
  };
};

/**
 * The person type once the taxpayer is read: the requested one, else what the Issuing Entity's
 * legal form shows, else F. DPFDP7 is always F. The quarterly control statement check runs
 * again on an inferred P.
 */
export const settleSubjectType = Effect.fn("settleSubjectType")(function* (
  request: TaxExportQuery | TaxExportWireQuery,
  query: EpoQuery,
  taxpayer: ReportTaxpayer | null,
): Effect.fn.Return<EpoQuery, Invalid> {
  if (query.form === "DPFDP7") return query;
  const subjectType =
    request.subjectType ?? subjectTypeOf(taxpayer?.legalForm ?? null) ?? query.subjectType;
  const [first, ...rest] = quarterlyKhIssues(
    query.form,
    subjectType,
    query.period.kind === "quarter" ? query.period.quarter : undefined,
  );
  if (first !== undefined) return yield* toInvalid(first, rest);
  return { ...query, subjectType };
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
  (data: TaxExportData): <Q extends EpoQuery>(query: Q) => EpoContext<Q>;
  <Q extends EpoQuery>(query: Q, data: TaxExportData): EpoContext<Q>;
} = Fn.dual(2, <Q extends EpoQuery>(query: Q, data: TaxExportData): EpoContext<Q> => {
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

const withQuery = <Q extends EpoQuery>(ctx: EpoContext, query: Q): EpoContext<Q> => ({
  ...ctx,
  query,
});

interface ViewBase {
  readonly filename: string;
  readonly summary: EpoResult["summary"];
  readonly warnings: ReadonlyArray<TaxExportWarning>;
  readonly blocked: boolean;
}

const finishExport = <R extends EpoResult>(
  ctx: EpoContext,
  result: R,
  toView: (base: ViewBase) => TaxExportView,
): { readonly view: TaxExportView; readonly xml: string } => {
  const warnings = [...commonWarnings(ctx), ...triggerWarnings(ctx), ...result.warnings];
  return {
    view: toView({
      filename: taxExportFilename(ctx.query),
      summary: result.summary,
      warnings,
      blocked: EffectArray.some(warnings, (w) => w.severity === "error"),
    }),
    xml: epoDocument(ctx.query.form, result.vety),
  };
};

export const buildTaxExport = (
  ctx: EpoContext,
): { readonly view: TaxExportView; readonly xml: string } => {
  switch (ctx.query.form) {
    case "DPHDP3": {
      const result = dphdp3(withQuery(ctx, ctx.query));
      const period = toVatViewPeriod(ctx.query.period);
      return finishExport(ctx, result, (base) => ({
        form: "DPHDP3",
        period,
        ...base,
        dphdp3Rows: result.dphdp3Rows,
        ...(result.dphdp3Purchases !== undefined && { dphdp3Purchases: result.dphdp3Purchases }),
      }));
    }
    case "DPHKH1": {
      const result = dphkh1(withQuery(ctx, ctx.query));
      const period = toVatViewPeriod(ctx.query.period);
      return finishExport(ctx, result, (base) => ({
        form: "DPHKH1",
        period,
        ...base,
        ...(result.dphkh1A2 !== undefined && { dphkh1A2: result.dphkh1A2 }),
      }));
    }
    case "DPHSHV": {
      const result = dphshv(withQuery(ctx, ctx.query));
      const period = toVatViewPeriod(ctx.query.period);
      return finishExport(ctx, result, (base) => ({
        form: "DPHSHV",
        period,
        ...base,
      }));
    }
    case "DPFDP7": {
      const result = dpfdp7(withQuery(ctx, ctx.query));
      const period = {
        year: ctx.query.period.year,
        month: null,
        quarter: null,
        from: ctx.query.period.from,
        to: ctx.query.period.to,
      } as const;
      return finishExport(ctx, result, (base) => ({
        form: "DPFDP7",
        period,
        ...base,
        taxProfile: result.taxProfile,
      }));
    }
  }
};
