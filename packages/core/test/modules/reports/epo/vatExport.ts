/** Builds a VAT-form export the way the service does: `epoContext` over fixture rows. */
import type { TaxExportView, TaxForm, TaxRegime, TaxSubjectType } from "@kvitbit/domain/contract";
import { IsoDate } from "@kvitbit/domain/contract";
import * as EffectArray from "effect/Array";
import * as Option from "effect/Option";
import * as EffectRecord from "effect/Record";
import {
  buildTaxExport,
  type EpoQuery,
  epoContext,
  type TaxExportData,
} from "../../../../src/modules/reports/epo";
import { periodOf } from "../../../../src/modules/reports/epo/period";
import type {
  ReportDocument,
  ReportExpense,
  ReportTaxpayer,
} from "../../../../src/modules/reports/source";
import { s } from "../fixtures";
import { vety, xsdErrors } from "./xsd";

export const TAXPAYER: ReportTaxpayer = {
  name: "Ing. Jan Novák",
  legalForm: null,
  ico: "12345679",
  dic: "CZ7501011234",
  street: "Dlouhá 12/3a",
  city: "Praha",
  postalCode: "110 00",
  country: "CZ",
  email: "jan@example.cz",
  phone: "+420 777 123 456",
};

export interface VatExportOptions {
  readonly form: TaxForm;
  /** A quarter instead of November 2026. */
  readonly quarter?: number;
  readonly regime?: TaxRegime;
  readonly subjectType?: TaxSubjectType;
  readonly taxpayer?: ReportTaxpayer;
  readonly documents?: ReadonlyArray<ReportDocument>;
  readonly expenses?: ReadonlyArray<ReportExpense>;
}

export const vatExport = (options: VatExportOptions) => {
  const period =
    options.quarter === undefined
      ? periodOf({ year: 2026, month: 11 })
      : periodOf({ year: 2026, quarter: options.quarter });
  const query: EpoQuery = {
    form: options.form,
    period,
    office: "451",
    workplace: undefined,
    subjectType: options.subjectType ?? "F",
    filingType: "B",
    expenseMode: "flat_60",
  };
  const data: TaxExportData = {
    taxpayer: options.taxpayer ?? TAXPAYER,
    regimes: [{ effectiveFrom: IsoDate.make("2020-01-01"), regime: options.regime ?? "vat_payer" }],
    documents: options.documents ?? [],
    expenses: options.expenses ?? [],
    incompleteExpenses: 0,
    filedOn: IsoDate.make("2026-12-08"),
  };
  const result = buildTaxExport(epoContext(query, data));
  return { ...result, errors: xsdErrors(result.xml, options.form) };
};

/** Every `name` record's attributes. */
export const records = (xml: string) => (name: string) =>
  EffectArray.map(vety(xml, name), (attrs) => EffectRecord.fromEntries(attrs));

/** The single `name` record's attributes; empty when the record is absent. */
export const single = (xml: string) => (name: string) =>
  Option.getOrElse(EffectArray.head(records(xml)(name)), () => ({}));

/** Summary lines by key: CZK amounts as text, counts as numbers. */
export const summaryOf = (view: TaxExportView) =>
  EffectRecord.fromEntries(
    EffectArray.map(view.summary, (l) => [l.key, l.amount === undefined ? l.count : s(l.amount)]),
  );
