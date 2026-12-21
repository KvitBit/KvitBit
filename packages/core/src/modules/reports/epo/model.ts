/**
 * What every EPO form builder receives (`EpoContext`) and returns (`EpoResult`). Queries and
 * results are discriminated unions by `form`, eliminating cross-form optional bags.
 */
import type {
  Dpfdp7FilingType,
  Dphdp3Field,
  Dphdp3FilingType,
  Dphdp3TaxExportView,
  Dphkh1FilingType,
  Dphkh1TaxExportView,
  DphshvFilingType,
  IncomeExpenseMode,
  IsoDate,
  TaxExportProfileUse,
  TaxExportWarning,
  TaxForm,
  TaxOfficeCode,
  TaxProfile,
  TaxRegime,
  TaxSubjectType,
  TaxSummaryKey,
  TaxSummaryLine,
} from "@kvitbit/domain/contract";
import type * as BigDecimal from "effect/BigDecimal";
import * as Fn from "effect/Function";
import { czk } from "../compute";
import type { ReportTaxpayer } from "../source";
import type { EpoPurchase, EpoSale } from "./ledger";
import type { VatEpoPeriod, YearlyEpoPeriod } from "./period";
import type { XmlElement } from "./xml";

/** Per-form corrective filing inputs (empty on řádné/opravné filings). */
export interface Dphdp3Correction {
  readonly discoveredOn: IsoDate | undefined;
  readonly reason: string | undefined;
  readonly previousFilings: ReadonlyArray<string>;
}

export interface Dphkh1Correction {
  readonly discoveredOn: IsoDate | undefined;
  readonly callReference: string | undefined;
}

export interface DphshvCorrection {
  readonly previousFilings: ReadonlyArray<string>;
}

export interface Dpfdp7Correction {
  readonly discoveredOn: IsoDate | undefined;
  readonly reason: string | undefined;
  readonly lastKnownTax: number | undefined;
  readonly lastKnownLoss: number;
}

/** Combined correction bag for wire parsing and test fixture helpers. */
export interface EpoCorrection {
  readonly discoveredOn: IsoDate | undefined;
  readonly callReference: string | undefined;
  readonly reason: string | undefined;
  readonly previousFilings: ReadonlyArray<string>;
  readonly lastKnownTax: number | undefined;
  readonly lastKnownLoss: number;
}

interface EpoQueryCommon {
  readonly office: TaxOfficeCode;
  readonly workplace: string | undefined;
}

export interface Dphdp3Query extends EpoQueryCommon {
  readonly form: "DPHDP3";
  readonly period: VatEpoPeriod;
  readonly subjectType: TaxSubjectType;
  readonly filingType: Dphdp3FilingType;
  readonly correction: Dphdp3Correction;
}

export interface Dphkh1Query extends EpoQueryCommon {
  readonly form: "DPHKH1";
  readonly period: VatEpoPeriod;
  readonly subjectType: TaxSubjectType;
  readonly filingType: Dphkh1FilingType;
  readonly correction: Dphkh1Correction;
}

export interface DphshvQuery extends EpoQueryCommon {
  readonly form: "DPHSHV";
  readonly period: VatEpoPeriod;
  readonly subjectType: TaxSubjectType;
  readonly filingType: DphshvFilingType;
  readonly correction: DphshvCorrection;
}

export interface Dpfdp7Query extends EpoQueryCommon {
  readonly form: "DPFDP7";
  readonly period: YearlyEpoPeriod;
  readonly subjectType: "F";
  readonly filingType: Dpfdp7FilingType;
  readonly expenseMode: IncomeExpenseMode;
  readonly correction: Dpfdp7Correction;
}

/** A validated request with every default applied, discriminated by `form`. */
export type EpoQuery = Dphdp3Query | Dphkh1Query | DphshvQuery | Dpfdp7Query;

type EpoQueryFor<F extends TaxForm> = Extract<EpoQuery, { readonly form: F }>;

/** DPFDP7 inputs for the tax year, CZK (the Profit report's figures). */
export interface EpoIncome {
  /** Revenue net of VAT: issued Invoices and their Credit Notes by issue date. */
  readonly revenue: BigDecimal.BigDecimal;
  /** Complete Expenses by issue date, with non-deductible VAT. */
  readonly expenses: BigDecimal.BigDecimal;
  readonly incompleteExpenses: number;
}

export interface EpoContext<Q extends EpoQuery = EpoQuery> {
  readonly includePurchaseDetails?: boolean;
  readonly query: Q;
  readonly taxpayer: ReportTaxpayer;
  /** The Tax Regime in force on the last day of the period. */
  readonly regime: TaxRegime;
  /** `d_poddp`: today in Prague. */
  readonly filedOn: IsoDate;
  /** Issued tax documents with the tax point in the period. */
  readonly sales: ReadonlyArray<EpoSale>;
  /** Complete Expenses with the tax point in the period. */
  readonly purchases: ReadonlyArray<EpoPurchase>;
  readonly income: EpoIncome;
  /** DPFDP7: the Workspace's Tax Profile; null without one (and for the VAT forms). */
  readonly taxProfile: TaxProfile | null;
}

interface EpoResultCommon {
  /** The form element's children in XSD order. */
  readonly vety: ReadonlyArray<XmlElement>;
  readonly summary: ReadonlyArray<TaxSummaryLine>;
  readonly warnings: ReadonlyArray<TaxExportWarning>;
}

interface Dphdp3Result extends EpoResultCommon {
  readonly form: "DPHDP3";
  readonly dphdp3Rows: ReadonlyArray<Dphdp3Field>;
  readonly dphdp3Purchases?: Dphdp3TaxExportView["dphdp3Purchases"];
}

interface Dphkh1Result extends EpoResultCommon {
  readonly form: "DPHKH1";
  readonly dphkh1A2?: Dphkh1TaxExportView["dphkh1A2"];
}

interface DphshvResult extends EpoResultCommon {
  readonly form: "DPHSHV";
}

interface Dpfdp7Result extends EpoResultCommon {
  readonly form: "DPFDP7";
  readonly taxProfile: TaxExportProfileUse;
}

export type EpoResult = Dphdp3Result | Dphkh1Result | DphshvResult | Dpfdp7Result;

type EpoResultFor<F extends TaxForm> = Extract<EpoResult, { readonly form: F }>;

export type EpoBuilder<F extends TaxForm = TaxForm> = (
  ctx: EpoContext<EpoQueryFor<F>>,
) => EpoResultFor<F>;

export const amountLine: {
  (amount: BigDecimal.BigDecimal): (key: TaxSummaryKey) => TaxSummaryLine;
  (key: TaxSummaryKey, amount: BigDecimal.BigDecimal): TaxSummaryLine;
} = Fn.dual(
  2,
  (key: TaxSummaryKey, amount: BigDecimal.BigDecimal): TaxSummaryLine => ({
    key,
    amount: czk(amount),
  }),
);

export const countLine: {
  (count: number): (key: TaxSummaryKey) => TaxSummaryLine;
  (key: TaxSummaryKey, count: number): TaxSummaryLine;
} = Fn.dual(2, (key: TaxSummaryKey, count: number): TaxSummaryLine => ({ key, count }));
