/** Builds a VAT-form export the way the service does: `epoContext` over fixture rows. */
import type {
  Dphdp3FilingType,
  Dphdp3TaxExportView,
  Dphkh1FilingType,
  Dphkh1TaxExportView,
  DphshvFilingType,
  DphshvTaxExportView,
  TaxExportView,
  TaxFilingType,
  TaxRegime,
  TaxSubjectType,
} from "@kvitbit/domain/contract";
import {
  Dphdp3FilingType as Dphdp3FilingTypeSchema,
  Dphkh1FilingType as Dphkh1FilingTypeSchema,
  DphshvFilingType as DphshvFilingTypeSchema,
  IsoDate,
} from "@kvitbit/domain/contract";
import * as EffectArray from "effect/Array";
import * as Option from "effect/Option";
import * as EffectRecord from "effect/Record";
import * as Schema from "effect/Schema";
import {
  buildTaxExport,
  type EpoQuery,
  epoContext,
  type TaxExportData,
} from "../../../../src/modules/reports/epo";
import {
  dphdp3CorrectionOf,
  dphkh1CorrectionOf,
  dphshvCorrectionOf,
  NO_CORRECTION,
} from "../../../../src/modules/reports/epo/correction";
import type { EpoCorrection } from "../../../../src/modules/reports/epo/model";
import { vatPeriodOf } from "../../../../src/modules/reports/epo/period";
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

type VatTaxForm = "DPHDP3" | "DPHKH1" | "DPHSHV";

export interface VatExportOptions<F extends VatTaxForm = VatTaxForm> {
  readonly form: F;
  /** A quarter instead of November 2026. */
  readonly quarter?: number;
  readonly regime?: TaxRegime;
  readonly subjectType?: TaxSubjectType;
  readonly filingType?: F extends "DPHDP3"
    ? Dphdp3FilingType
    : F extends "DPHKH1"
      ? Dphkh1FilingType
      : F extends "DPHSHV"
        ? DphshvFilingType
        : TaxFilingType;
  readonly correction?: Partial<EpoCorrection>;
  readonly taxpayer?: ReportTaxpayer;
  readonly documents?: ReadonlyArray<ReportDocument>;
  readonly expenses?: ReadonlyArray<ReportExpense>;
}

const isDphdp3FilingType = Schema.is(Dphdp3FilingTypeSchema);
const isDphkh1FilingType = Schema.is(Dphkh1FilingTypeSchema);
const isDphshvFilingType = Schema.is(DphshvFilingTypeSchema);

const vatQueryOf = (options: VatExportOptions): EpoQuery => {
  const period =
    options.quarter === undefined
      ? vatPeriodOf({ year: 2026, month: 11 })
      : vatPeriodOf({ year: 2026, quarter: options.quarter });
  const common = {
    period,
    office: "451" as const,
    workplace: undefined,
    subjectType: options.subjectType ?? ("F" as const),
  };
  const corr = { ...NO_CORRECTION, ...options.correction };
  switch (options.form) {
    case "DPHDP3":
      return {
        form: "DPHDP3",
        ...common,
        filingType:
          options.filingType !== undefined && isDphdp3FilingType(options.filingType)
            ? options.filingType
            : "B",
        correction: dphdp3CorrectionOf(corr),
      };
    case "DPHKH1":
      return {
        form: "DPHKH1",
        ...common,
        filingType:
          options.filingType !== undefined && isDphkh1FilingType(options.filingType)
            ? options.filingType
            : "B",
        correction: dphkh1CorrectionOf(corr),
      };
    case "DPHSHV":
      return {
        form: "DPHSHV",
        ...common,
        filingType:
          options.filingType !== undefined && isDphshvFilingType(options.filingType)
            ? options.filingType
            : "R",
        correction: dphshvCorrectionOf(corr),
      };
  }
};

export interface VatExportResult<V extends TaxExportView> {
  readonly view: V;
  readonly xml: string;
  readonly errors: ReadonlyArray<string>;
}

export function vatExport(
  options: VatExportOptions<"DPHDP3">,
): VatExportResult<Dphdp3TaxExportView>;
export function vatExport(
  options: VatExportOptions<"DPHKH1">,
): VatExportResult<Dphkh1TaxExportView>;
export function vatExport(
  options: VatExportOptions<"DPHSHV">,
): VatExportResult<DphshvTaxExportView>;
export function vatExport(options: VatExportOptions): VatExportResult<TaxExportView>;
export function vatExport(options: VatExportOptions): VatExportResult<TaxExportView> {
  const query = vatQueryOf(options);
  const data: TaxExportData = {
    taxpayer: options.taxpayer ?? TAXPAYER,
    regimes: [{ effectiveFrom: IsoDate.make("2020-01-01"), regime: options.regime ?? "vat_payer" }],
    documents: options.documents ?? [],
    expenses: options.expenses ?? [],
    incompleteExpenses: 0,
    filedOn: IsoDate.make("2026-12-08"),
    taxProfile: null,
  };
  const result = buildTaxExport({ ...epoContext(query, data), includePurchaseDetails: true });
  return { ...result, errors: xsdErrors(result.xml, options.form) };
}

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
