/**
 * What every EPO form builder receives (`EpoContext`) and returns (`EpoResult`). Builders are
 * pure: the service reads `ReportsSource` once, `ledger.ts` classifies the rows into CZK
 * figures, and each builder only maps those figures onto its form's records (`Veta*`).
 */
import type {
  Dphdp3Field,
  IncomeExpenseMode,
  IsoDate,
  TaxExportProfileUse,
  TaxExportView,
  TaxExportWarning,
  TaxFilingType,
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
import type { EpoPeriod } from "./period";
import type { XmlElement } from "./xml";

/** Corrective filing inputs (all empty on a řádné/opravné filing). */
export interface EpoCorrection {
  readonly discoveredOn: IsoDate | undefined;
  readonly callReference: string | undefined;
  readonly reason: string | undefined;
  readonly previousFilings: ReadonlyArray<string>;
  readonly lastKnownTax: number | undefined;
  readonly lastKnownLoss: number;
}

/** A validated request with every default applied. */
export interface EpoQuery {
  readonly form: TaxForm;
  readonly period: EpoPeriod;
  readonly office: TaxOfficeCode;
  readonly workplace: string | undefined;
  readonly subjectType: TaxSubjectType;
  readonly filingType: TaxFilingType;
  readonly expenseMode: IncomeExpenseMode;
  readonly correction: EpoCorrection;
}

/** DPFDP7 inputs for the tax year, CZK (the Profit report's figures). */
export interface EpoIncome {
  /** Revenue net of VAT: issued Invoices and their Credit Notes by issue date. */
  readonly revenue: BigDecimal.BigDecimal;
  /** Complete Expenses by issue date, with non-deductible VAT. */
  readonly expenses: BigDecimal.BigDecimal;
  readonly incompleteExpenses: number;
}

export interface EpoContext {
  readonly includePurchaseDetails?: boolean;
  readonly query: EpoQuery;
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

export interface EpoResult extends Pick<TaxExportView, "dphdp3Purchases" | "dphkh1A2"> {
  /** The form element's children in XSD order. */
  readonly vety: ReadonlyArray<XmlElement>;
  readonly dphdp3Rows?: ReadonlyArray<Dphdp3Field>;
  readonly summary: ReadonlyArray<TaxSummaryLine>;
  readonly warnings: ReadonlyArray<TaxExportWarning>;
  /** DPFDP7: how the Tax Profile fed the return. */
  readonly taxProfile?: TaxExportProfileUse;
}

export type EpoBuilder = (ctx: EpoContext) => EpoResult;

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
