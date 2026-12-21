import { describe, expect, it as test } from "bun:test";
import type { IncomeExpenseMode } from "@kvitbit/domain/contract";
import { IsoDate } from "@kvitbit/domain/contract";
import * as EffectArray from "effect/Array";
import * as Option from "effect/Option";
import * as EffectRecord from "effect/Record";
import * as EffectString from "effect/String";
import { buildTaxExport, type EpoContext, epoContext } from "../../../../src/modules/reports/epo";
import { NO_CORRECTION } from "../../../../src/modules/reports/epo/correction";
import { yearlyPeriod } from "../../../../src/modules/reports/epo/period";
import type { ReportTaxpayer } from "../../../../src/modules/reports/source";
import { bucket, d, document, expense, s } from "../fixtures";
import { vety, xsdErrors } from "./xsd";

const TAXPAYER: ReportTaxpayer = {
  name: "Jan Novák",
  legalForm: null,
  ico: "12345678",
  dic: "CZ8001011234",
  street: "Dlouhá 12",
  city: "Praha",
  postalCode: "110 00",
  country: "CZ",
  email: "jan@example.cz",
  phone: "+420 777 123 456",
};

const query = (year: number, expenseMode: IncomeExpenseMode): EpoContext["query"] => ({
  form: "DPFDP7",
  period: yearlyPeriod(year),
  office: "451",
  workplace: "2001",
  subjectType: "F",
  filingType: "B",
  expenseMode,
  correction: NO_CORRECTION,
});

interface Income {
  readonly year?: number;
  readonly mode: IncomeExpenseMode;
  readonly revenue: string;
  readonly expenses?: string;
  readonly incomplete?: number;
}

const dpfo = (income: Income) =>
  buildTaxExport({
    query: query(income.year ?? 2025, income.mode),
    taxpayer: TAXPAYER,
    regime: "non_vat_payer",
    filedOn: IsoDate.make("2026-03-02"),
    sales: [],
    purchases: [],
    income: {
      revenue: d(income.revenue),
      expenses: d(income.expenses ?? "0"),
      incompleteExpenses: income.incomplete ?? 0,
    },
    taxProfile: null,
  });

const record = (xml: string, name: string) => EffectRecord.fromEntries(vety(xml, name)[0] ?? []);

const summaryOf = (result: ReturnType<typeof dpfo>) =>
  EffectRecord.fromEntries(
    EffectArray.map(
      result.view.summary,
      (line) => [line.key, line.amount === undefined ? line.count : s(line.amount)] as const,
    ),
  );

const codes = (result: ReturnType<typeof dpfo>) =>
  EffectArray.map(result.view.warnings, (w) => w.code);

describe("DPFDP7", () => {
  test("writes every record for a flat-rate year in XSD order", () => {
    const result = dpfo({ mode: "flat_60", revenue: "1000000.40" });
    const { xml } = result;
    expect(xsdErrors(xml, "DPFDP7")).toEqual([]);
    expect(record(xml, "VetaD")).toEqual({
      dokument: "DP7",
      k_uladis: "DPF",
      dap_typ: "B",
      rok: "2025",
      audit: "N",
      pln_moc: "N",
      c_ufo_cil: "451",
      da_slezap: "60000.00",
      da_celod13: "60000",
      kc_op15_1a: "30840",
      uhrn_slevy35ba: "30840",
      da_slevy35ba: "29160",
      da_slevy35c: "29160",
      kc_dan_celk: "29160",
      kc_dan_po_db: "29160",
    });
    expect(record(xml, "VetaP")).toMatchObject({
      c_pracufo: "2001",
      dic: "8001011234",
      jmeno: "Jan",
      prijmeni: "Novák",
      k_stat: "CZ",
    });
    expect(record(xml, "VetaO")).toEqual({
      kc_zd7: "400000",
      kc_uhrn: "400000",
      kc_zakldan23: "400000",
      kc_zakldan: "400000",
    });
    expect(record(xml, "VetaS")).toEqual({
      kc_zdsniz: "400000",
      kc_zdzaokr: "400000",
      da_dan16: "60000.00",
    });
    expect(record(xml, "VetaB")).toEqual({ priloha1: "1" });
    expect(record(xml, "VetaT")).toEqual({
      vyd7proc: "A",
      pr_sazba: "60",
      pr_prij7: "1000000",
      pr_vyd7: "600000",
      celk_pr_prij7: "1000000",
      celk_pr_vyd7: "600000",
      kc_prij7: "1000000",
      kc_vyd7: "600000",
      kc_hosp_rozd: "400000",
      kc_zd7p: "400000",
    });
    expect(summaryOf(result)).toEqual({
      income: "1000000",
      expenses: "600000",
      tax_base: "400000",
      tax_base_rounded: "400000",
      tax: "60000",
      tax_after_credits: "29160",
    });
    expect(result.view.warnings).toEqual([
      { code: "dpfo_accrual_basis", severity: "warning" },
      { code: "dpfo_complete_in_epo", severity: "info" },
    ]);
  });

  test.each([
    // mode, revenue, kc_prij7, kc_vyd7, capped
    ["flat_80", "1234567.89", "1234568", "987654", false],
    ["flat_80", "2500000", "2500000", "1600000", true],
    ["flat_60", "2100000", "2100000", "1200000", true],
    ["flat_40", "1999999.99", "2000000", "800000", false],
    ["flat_40", "2000003", "2000003", "800000", true],
    ["flat_30", "1000001", "1000001", "300000", false],
    ["flat_30", "2500000", "2500000", "600000", true],
  ] as const)("%s of %s claims the rate up to its cap", (mode, revenue, prij, vyd, capped) => {
    const result = dpfo({ mode, revenue });
    expect(xsdErrors(result.xml, "DPFDP7")).toEqual([]);
    expect(record(result.xml, "VetaT")).toMatchObject({
      vyd7proc: "A",
      pr_sazba: EffectString.slice(5)(mode),
      kc_prij7: prij,
      kc_vyd7: vyd,
    });
    expect(record(result.xml, "VetaT")).not.toHaveProperty("uc_soust");
    const cap = EffectArray.findFirst(
      result.view.warnings,
      (w) => w.code === "flat_rate_cap_applied",
    ).pipe(
      Option.flatMapNullishOr((w) => w.amount),
      Option.map(s),
      Option.getOrUndefined,
    );
    expect(cap).toBe(capped ? vyd : undefined);
  });

  test("rounds flat-rate expenses down to whole CZK", () => {
    // 80 % of 1,234,568 is 987,654.40.
    const result = dpfo({ mode: "flat_80", revenue: "1234567.89" });
    expect(record(result.xml, "VetaT")).toMatchObject({ kc_vyd7: "987654", kc_zd7p: "246914" });
    expect(record(result.xml, "VetaS")).toMatchObject({ kc_zdzaokr: "246900" });
  });

  test("taxes the base above 36× the average wage at 23 % and rounds the tax up", () => {
    // 2025: 1,676,052 × 15 % = 251,407.80; (3,800,000 − 1,676,052) × 23 % = 488,508.04.
    const y2025 = dpfo({ mode: "flat_60", revenue: "5000000" });
    expect(xsdErrors(y2025.xml, "DPFDP7")).toEqual([]);
    expect(record(y2025.xml, "VetaS")).toMatchObject({
      kc_zdzaokr: "3800000",
      da_dan16: "739915.84",
    });
    expect(record(y2025.xml, "VetaD")).toMatchObject({
      da_slezap: "739915.84",
      da_celod13: "739916",
      kc_dan_celk: "709076",
    });
    // 2024: 1,582,812 × 15 % = 237,421.80; (2,200,000 − 1,582,812) × 23 % = 141,953.24.
    const y2024 = dpfo({ year: 2024, mode: "flat_40", revenue: "3000000" });
    expect(xsdErrors(y2024.xml, "DPFDP7")).toEqual([]);
    expect(record(y2024.xml, "VetaD")).toMatchObject({
      rok: "2024",
      da_celod13: "379376",
      kc_dan_celk: "348536",
    });
    expect(codes(y2024)).not.toContain("dpfo_year_unsupported");
  });

  test("actual expenses come from daňová evidence and warn about incomplete Expenses", () => {
    const result = dpfo({
      mode: "actual",
      revenue: "500000",
      expenses: "123456.78",
      incomplete: 2,
    });
    expect(xsdErrors(result.xml, "DPFDP7")).toEqual([]);
    expect(record(result.xml, "VetaT")).toEqual({
      uc_soust: "1",
      vyd7proc: "N",
      kc_prij7: "500000",
      kc_vyd7: "123457",
      kc_hosp_rozd: "376543",
      kc_zd7p: "376543",
    });
    expect(record(result.xml, "VetaS")).toMatchObject({
      kc_zdzaokr: "376500",
      da_dan16: "56475.00",
    });
    expect(result.view.warnings).toContainEqual({
      code: "incomplete_expenses",
      severity: "warning",
      count: 2,
    });
    expect(codes(dpfo({ mode: "flat_60", revenue: "1", incomplete: 2 }))).not.toContain(
      "incomplete_expenses",
    );
  });

  test("the basic credit never takes the tax below zero", () => {
    const result = dpfo({ mode: "actual", revenue: "150000", expenses: "20000" });
    expect(record(result.xml, "VetaD")).toMatchObject({
      da_celod13: "19500",
      kc_op15_1a: "30840",
      da_slevy35ba: "0",
      kc_dan_celk: "0",
    });
  });

  test("a loss year has no tax and reports the loss", () => {
    const result = dpfo({ mode: "actual", revenue: "100000", expenses: "180000.40" });
    expect(xsdErrors(result.xml, "DPFDP7")).toEqual([]);
    expect(record(result.xml, "VetaT")).toMatchObject({ kc_zd7p: "-80000" });
    expect(record(result.xml, "VetaO")).toEqual({
      kc_zd7: "-80000",
      kc_uhrn: "-80000",
      kc_zakldan23: "0",
      kc_zakldan: "0",
    });
    expect(record(result.xml, "VetaS")).toEqual({
      kc_zdsniz: "0",
      kc_zdzaokr: "0",
      da_dan16: "0.00",
    });
    expect(record(result.xml, "VetaD")).toMatchObject({
      da_celod13: "0",
      kc_dztrata: "80000",
      kc_dan_celk: "0",
    });
    expect(summaryOf(result)).toMatchObject({ tax_base: "0", tax: "0", tax_after_credits: "0" });
  });

  test("blocks 2026 (outside the structure version) and uses the latest constants", () => {
    const result = dpfo({ year: 2026, mode: "flat_60", revenue: "5000000" });
    expect(result.view.warnings).toContainEqual({
      code: "dpfo_year_unsupported",
      severity: "error",
    });
    expect(result.view.blocked).toBe(true);
    expect(record(result.xml, "VetaD")).toMatchObject({ rok: "2026", da_celod13: "739916" });
  });

  test("reads the year's income from issued documents and complete Expenses", () => {
    const documents = [
      document(1, {
        issuedOn: IsoDate.make("2025-03-10"),
        taxPoint: IsoDate.make("2025-03-10"),
        buckets: [bucket("outside_scope", "0", "60000", "0")],
      }),
      document(2, {
        issuedOn: IsoDate.make("2025-11-30"),
        taxPoint: IsoDate.make("2025-11-30"),
        buckets: [bucket("outside_scope", "0", "40000.50", "0")],
      }),
      // Another year.
      document(3, {
        issuedOn: IsoDate.make("2024-12-31"),
        taxPoint: IsoDate.make("2024-12-31"),
        buckets: [bucket("outside_scope", "0", "99999", "0")],
      }),
    ];
    const expenses = [
      expense(1, {
        issuedOn: IsoDate.make("2025-05-05"),
        taxPoint: IsoDate.make("2025-05-05"),
        buckets: [bucket("outside_scope", "0", "30000", "0")],
      }),
    ];
    const ctx = epoContext(query(2025, "actual"), {
      taxpayer: TAXPAYER,
      regimes: [{ effectiveFrom: IsoDate.make("2020-01-01"), regime: "non_vat_payer" }],
      documents,
      expenses,
      incompleteExpenses: 0,
      filedOn: IsoDate.make("2026-03-02"),
      taxProfile: null,
    });
    const { xml, view } = buildTaxExport(ctx);
    expect(xsdErrors(xml, "DPFDP7")).toEqual([]);
    expect(record(xml, "VetaT")).toMatchObject({
      kc_prij7: "100001",
      kc_vyd7: "30000",
      kc_zd7p: "70001",
    });
    expect(view.blocked).toBe(false);
  });
});
