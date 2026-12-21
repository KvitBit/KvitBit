import { describe, expect, test } from "bun:test";
import type { TaxExportWireQuery } from "@kvitbit/domain/contract";
import { IsoDate } from "@kvitbit/domain/contract";
import * as EffectArray from "effect/Array";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";
import * as EffectString from "effect/String";
import {
  buildTaxExport,
  commonWarnings,
  epoContext,
  parseTaxExportQuery,
  resolveTaxQuery,
  type TaxExportData,
  taxExportFilename,
} from "../../../../src/modules/reports/epo";
import { document, expense } from "../fixtures";

const base: TaxExportWireQuery = { form: "DPHDP3", year: 2026, month: 11, office: "451" };

const resolve = (q: TaxExportWireQuery) => resolveTaxQuery(q).pipe(Effect.exit, Effect.runSync);
const reasons = (q: TaxExportWireQuery): ReadonlyArray<string> => {
  const exit = resolve(q);
  if (Exit.isSuccess(exit)) return [];
  const error = exit.cause.pipe(Cause.findErrorOption, Option.getOrUndefined);
  return error === undefined
    ? ["defect"]
    : EffectArray.map(error.issues, (i) => i.params?.["reason"] ?? "");
};

const TAXPAYER = {
  name: "Jan Novák",
  legalForm: null,
  ico: "12345678",
  dic: "CZ8012311234",
  street: "Dlouhá 12",
  city: "Praha",
  postalCode: "11000",
  country: "CZ",
  email: null,
  phone: null,
};

const data = (overrides: Partial<TaxExportData> = {}): TaxExportData => ({
  taxpayer: TAXPAYER,
  regimes: [{ effectiveFrom: IsoDate.make("2020-01-01"), regime: "vat_payer" }],
  documents: [document(1)],
  expenses: [expense(1)],
  incompleteExpenses: 0,
  filedOn: IsoDate.make("2026-12-08"),
  taxProfile: null,
  ...overrides,
});

const queryOf = (q: TaxExportWireQuery) => resolve(q).pipe(Exit.getSuccess, Option.getOrUndefined);

describe("tax export query", () => {
  test("defaults: řádné (B, R for SH), subject F, flat-rate 60 %", () => {
    expect(queryOf(base)).toMatchObject({
      filingType: "B",
      subjectType: "F",
      workplace: undefined,
      period: {
        kind: "month",
        year: 2026,
        month: 11,
        quarter: null,
        from: "2026-11-01",
        to: "2026-11-30",
      },
    });
    expect(queryOf({ form: "DPFDP7", year: 2025, office: "451" })).toMatchObject({
      filingType: "B",
      subjectType: "F",
      expenseMode: "flat_60",
    });
    expect(queryOf({ ...base, form: "DPHSHV" })?.filingType).toBe("R");
  });

  test("quarters and years resolve to calendar ranges", () => {
    const q3 = queryOf({ ...base, form: "DPHKH1", month: undefined, quarter: 3 });
    expect(q3?.period).toEqual({
      kind: "quarter",
      year: 2026,
      month: null,
      quarter: 3,
      from: IsoDate.make("2026-07-01"),
      to: IsoDate.make("2026-09-30"),
    });
    const year = queryOf({ ...base, form: "DPFDP7", year: 2025, month: undefined });
    expect(year?.period.from).toBe(IsoDate.make("2025-01-01"));
    expect(year?.period.to).toBe(IsoDate.make("2025-12-31"));
    const feb = queryOf({ ...base, year: 2028, month: 2 });
    expect(feb?.period.to).toBe(IsoDate.make("2028-02-29"));
  });

  test("bad periods and options are Invalid, one issue per field", () => {
    expect(reasons({ ...base, quarter: 1 })).toEqual(["month_or_quarter"]);
    expect(reasons({ ...base, month: undefined })).toEqual(["month_or_quarter"]);
    expect(reasons({ ...base, form: "DPFDP7" })).toEqual(["yearly_form"]);
    expect(reasons({ ...base, month: 13 })).toEqual(["out_of_range"]);
    expect(reasons({ ...base, month: undefined, quarter: 5 })).toEqual(["out_of_range"]);
    expect(reasons({ ...base, year: 1999 })).toEqual(["out_of_range"]);
    expect(reasons({ ...base, workplace: "3001" })).toEqual(["office_mismatch"]);
    expect(reasons({ ...base, workplace: "123" })).toEqual(["four_digits"]);
    expect(reasons({ ...base, filingType: "R" })).toEqual(["not_supported"]);
    expect(reasons({ ...base, form: "DPHSHV", filingType: "D" })).toEqual(["not_supported"]);
    expect(reasons({ ...base, form: "DPHKH1", filingType: "D" })).toEqual(["not_supported"]);
    expect(reasons({ ...base, form: "DPHKH1", filingType: "O" })).toEqual([]);
    const quarterly: TaxExportWireQuery = { ...base, form: "DPHKH1", month: undefined, quarter: 2 };
    expect(reasons({ ...quarterly, subjectType: "P" })).toEqual(["monthly_for_legal_person"]);
    expect(reasons({ ...quarterly, subjectType: "F" })).toEqual([]);
  });

  test("file names carry the form and the period", () => {
    const name = (q: TaxExportWireQuery) => {
      const resolved = queryOf(q);
      return resolved === undefined ? undefined : taxExportFilename(resolved);
    };
    expect(name(base)).toBe("DPHDP3-2026-11.xml");
    expect(name({ ...base, form: "DPHKH1", month: undefined, quarter: 3 })).toBe(
      "DPHKH1-2026-Q3.xml",
    );
    expect(name({ ...base, form: "DPFDP7", year: 2025, month: undefined })).toBe("DPFDP7-2025.xml");
  });

  test("parseTaxExportQuery narrows wire bags to discriminated TaxExportQuery and rejects cross-form fields", () => {
    const parse = (q: TaxExportWireQuery) =>
      parseTaxExportQuery(q).pipe(Effect.exit, Effect.runSync);

    const dp3 = parse({ form: "DPHDP3", year: 2026, month: 11, office: "451", filingType: "B" });
    expect(Exit.isSuccess(dp3) && dp3.value).toEqual({
      form: "DPHDP3",
      year: 2026,
      month: 11,
      office: "451",
      filingType: "B",
    });

    const kh = parse({
      form: "DPHKH1",
      year: 2026,
      quarter: 3,
      office: "451",
      filingType: "N",
      callReference: "1/26/2001-00012-123456",
    });
    expect(Exit.isSuccess(kh) && kh.value).toEqual({
      form: "DPHKH1",
      year: 2026,
      quarter: 3,
      office: "451",
      filingType: "N",
      callReference: "1/26/2001-00012-123456",
    });

    const sh = parse({
      form: "DPHSHV",
      year: 2026,
      month: 11,
      office: "451",
      filingType: "N",
      previousFilings: ["<x/>"],
    });
    expect(Exit.isSuccess(sh) && sh.value).toEqual({
      form: "DPHSHV",
      year: 2026,
      month: 11,
      office: "451",
      filingType: "N",
      previousFilings: ["<x/>"],
    });

    const dpfo = parse({
      form: "DPFDP7",
      year: 2025,
      office: "451",
      subjectType: "F",
      expenseMode: "actual",
    });
    expect(Exit.isSuccess(dpfo) && dpfo.value).toEqual({
      form: "DPFDP7",
      year: 2025,
      office: "451",
      subjectType: "F",
      expenseMode: "actual",
    });

    const invalid = parse({ form: "DPFDP7", year: 2025, month: 1, office: "451" });
    expect(Exit.isFailure(invalid)).toBe(true);
  });
});

describe("context and shared warnings", () => {
  const ctxOf = (q: TaxExportWireQuery, d: TaxExportData) => {
    const resolved = queryOf(q);
    if (resolved === undefined) throw new Error("invalid query");
    return epoContext(resolved, d);
  };

  test("VAT forms classify the period's rows; DPFDP7 takes the Profit report's totals", () => {
    const vat = ctxOf(base, data());
    expect([vat.sales.length, vat.purchases.length, vat.regime]).toEqual([1, 1, "vat_payer"]);
    const dpfo = ctxOf({ ...base, form: "DPFDP7", month: undefined }, data());
    expect([dpfo.sales.length, dpfo.purchases.length]).toEqual([0, 0]);
    expect(dpfo.income.revenue.pipe((v) => v.value > 0n)).toBe(true);
  });

  test("a missing taxpayer DIČ blocks the file", () => {
    const ctx = ctxOf(base, data({ taxpayer: null }));
    expect(commonWarnings(ctx)).toContainEqual({ code: "missing_taxpayer_dic", severity: "error" });
    expect(buildTaxExport(ctx).view.blocked).toBe(true);
  });

  test("the regime must file the form; an empty VAT period is noted", () => {
    const identified = data({
      regimes: [{ effectiveFrom: IsoDate.make("2020-01-01"), regime: "identified_person" }],
    });
    const codes = (q: TaxExportWireQuery, d: TaxExportData) =>
      EffectArray.map(commonWarnings(ctxOf(q, d)), (w) => w.code);
    expect(codes({ ...base, form: "DPHKH1" }, identified)).toEqual(["not_vat_payer"]);
    expect(codes(base, identified)).toEqual([]);
    expect(codes(base, data({ documents: [], expenses: [] }))).toEqual(["no_activity"]);
    expect(codes({ ...base, form: "DPFDP7", month: undefined }, data({ documents: [] }))).toEqual(
      [],
    );
  });

  test("the view mirrors the period and is not blocked without errors", () => {
    const { view, xml } = buildTaxExport(ctxOf(base, data()));
    expect(view).toMatchObject({
      form: "DPHDP3",
      filename: "DPHDP3-2026-11.xml",
      period: { year: 2026, month: 11, quarter: null },
      blocked: false,
    });
    expect(EffectString.startsWith('<?xml version="1.0" encoding="UTF-8"?>\n<Pisemnost')(xml)).toBe(
      true,
    );
  });
});
