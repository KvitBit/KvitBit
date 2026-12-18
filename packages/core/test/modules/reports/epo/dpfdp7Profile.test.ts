import { describe, expect, it as test } from "bun:test";
import type {
  Dpfdp7FilingType,
  IncomeExpenseMode,
  TaxChildYear,
  TaxProfile,
  TaxProfileYear,
} from "@kvitbit/domain/contract";
import { IsoDate } from "@kvitbit/domain/contract";
import * as EffectArray from "effect/Array";
import * as Option from "effect/Option";
import * as EffectRecord from "effect/Record";
import { buildTaxExport, withProfileDefaults } from "../../../../src/modules/reports/epo";
import { NO_CORRECTION } from "../../../../src/modules/reports/epo/correction";
import type { Dpfdp7Query, EpoCorrection } from "../../../../src/modules/reports/epo/model";
import { yearlyPeriod } from "../../../../src/modules/reports/epo/period";
import type { ReportTaxpayer } from "../../../../src/modules/reports/source";
import { d, s } from "../fixtures";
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
  email: null,
  phone: null,
};

const query = (
  mode: IncomeExpenseMode,
  correction: Partial<EpoCorrection> = {},
  filingType: Dpfdp7FilingType = "B",
  year = 2025,
): Dpfdp7Query => ({
  form: "DPFDP7",
  period: yearlyPeriod(year),
  office: "451",
  workplace: "2001",
  subjectType: "F",
  filingType,
  expenseMode: mode,
  correction: { ...NO_CORRECTION, ...correction },
});

interface Run {
  readonly revenue: string;
  readonly year?: number;
  readonly mode?: IncomeExpenseMode;
  readonly profile: TaxProfile | null;
  readonly correction?: Partial<EpoCorrection>;
  readonly filingType?: Dpfdp7FilingType;
}

const dpfo = (run: Run) =>
  buildTaxExport({
    query: query(run.mode ?? "flat_60", run.correction, run.filingType, run.year),
    taxpayer: TAXPAYER,
    regime: "non_vat_payer",
    filedOn: IsoDate.make("2026-03-02"),
    sales: [],
    purchases: [],
    income: { revenue: d(run.revenue), expenses: d("0"), incompleteExpenses: 0 },
    taxProfile: run.profile,
  });

const record = (xml: string, name: string) => EffectRecord.fromEntries(vety(xml, name)[0] ?? []);
const records = (xml: string, name: string) =>
  EffectArray.map(vety(xml, name), (attrs) => EffectRecord.fromEntries(attrs));

const summaryOf = (result: ReturnType<typeof dpfo>) =>
  EffectRecord.fromEntries(
    EffectArray.map(
      result.view.summary,
      (line) => [line.key, line.amount === undefined ? line.count : s(line.amount)] as const,
    ),
  );

const codes = (result: ReturnType<typeof dpfo>) =>
  EffectArray.map(result.view.warnings, (w) => w.code);

const withYear = (year: TaxProfileYear, profile: TaxProfile = {}): TaxProfile => ({
  ...profile,
  years: { "2025": year },
});

const CHILD = (id: string, birthDate: string) => ({
  id,
  firstName: `Dítě ${id}`,
  lastName: "Nováková",
  birthDate: IsoDate.make(birthDate),
});

/** Spouse with ZTP/P for part of the year, three children, invalidity, deductions, advances. */
const FAMILY: TaxProfile = {
  firstName: "Jan",
  lastName: "Novák",
  title: "Ing.",
  birthNumber: "8001011234",
  officeCode: "461",
  workplaceCode: "3001",
  defaultExpenseMode: "flat_40",
  czNace: "620100",
  spouse: { firstName: "Eva", lastName: "Nováková", birthDate: IsoDate.make("1985-04-02") },
  children: [
    CHILD("a", "2015-06-01"),
    { ...CHILD("b", "2018-09-15"), birthDate: undefined, birthNumber: "1809150123" },
    CHILD("c", "2025-08-03"),
  ],
  years: {
    "2025": {
      activityMonths: 12,
      spouseMonths: 12,
      spouseZtppMonths: 4,
      disability: "degree_3",
      disabilityMonths: 12,
      ztppMonths: 12,
      children: {
        a: { order: 1, months: 12 },
        b: { order: 2, months: 12, ztppMonths: 6 },
        c: { order: 3, months: 5 },
      },
      deductions: {
        giftsCzk: 5_000,
        mortgageInterestCzk: 60_000,
        mortgageMonths: 12,
        pensionCzk: 30_000,
        lifeInsuranceCzk: 24_000,
      },
      advances: { taxAdvancesCzk: 10_000 },
    },
  },
};

describe("DPFDP7 with a Tax Profile", () => {
  test("without a profile the return is unchanged and says so", () => {
    const result = dpfo({ revenue: "1000000", profile: null });
    expect(result.view.taxProfile).toEqual({ applied: false });
    expect(record(result.xml, "VetaD")["kc_zbyvpred"]).toBeUndefined();
    expect(records(result.xml, "VetaA")).toEqual([]);
    expect(codes(result)).toContain("dpfo_complete_in_epo");
    expect(codes(result)).not.toContain("dpfo_profile_applied");
  });

  test("family, invalidity, deductions, child bonus and advances fill every record", () => {
    const result = dpfo({ revenue: "1000000", profile: FAMILY });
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
      da_slezap: "43050.00",
      da_celod13: "43050",
      kc_op15_1a: "30840",
      // 8 months × 2,070 and 4 ZTP/P months × 4,140
      kc_op15_1c: "16560",
      m_vyzmanzl: "8",
      kc_manztpp: "16560",
      m_manz: "4",
      manz_jmeno: "Eva",
      manz_prijmeni: "Nováková",
      manz_d_nar: "02.04.1985",
      kc_op15_1e1: "5040",
      m_invduch: "12",
      kc_op15_1e2: "16140",
      m_ztpp: "12",
      uhrn_slevy35ba: "85140",
      da_slevy35ba: "0",
      da_slevy35c: "0",
      kc_dan_celk: "0",
      kc_dan_po_db: "0",
      m_deti: "12",
      m_deti2: "6",
      m_detiztpp2: "6",
      m_deti3: "5",
      // 12 × 1,267 + 6 × 1,860 + 6 × 3,720 + 5 × 2,320
      kc_dazvyhod: "60284",
      kc_danbonus: "60284",
      kc_db_po_odpd: "60284",
      kc_zalpred: "10000",
      kc_zbyvpred: "-70284",
    });
    expect(record(xml, "VetaP")).toMatchObject({
      jmeno: "Jan",
      prijmeni: "Novák",
      titul: "Ing.",
      rod_c: "8001011234",
    });
    expect(record(xml, "VetaS")).toEqual({
      kc_op15_8: "5000",
      kc_op28_5: "60000",
      m_uroky: "12",
      // 30,000 + 24,000 over the 48,000 cap: the second row is cut
      kc_op15_12: "30000",
      kc_op15_13: "18000",
      kc_odcelk: "113000",
      kc_zdsniz: "287000",
      kc_zdzaokr: "287000",
      da_dan16: "43050.00",
    });
    expect(records(xml, "VetaA")).toEqual([
      {
        vyzdite_prijmeni: "Nováková",
        vyzdite_jmeno: "Dítě a",
        vyzdite_d_nar: "01.06.2015",
        vyzdite_pocmes: "12",
      },
      {
        vyzdite_prijmeni: "Nováková",
        vyzdite_jmeno: "Dítě b",
        vyzdite_r_cislo: "1809150123",
        vyzdite_pocmes2: "6",
        vyzdite_ztpp2: "6",
      },
      {
        vyzdite_prijmeni: "Nováková",
        vyzdite_jmeno: "Dítě c",
        vyzdite_d_nar: "03.08.2025",
        vyzdite_pocmes3: "5",
      },
    ]);
    expect(record(xml, "VetaT")).toMatchObject({ c_nace: "620100", m_podnik: "12" });
    expect(summaryOf(result)).toMatchObject({
      tax: "43050",
      tax_after_credits: "0",
      deductions: "113000",
      tax_credits: "85140",
      child_benefit: "60284",
      tax_bonus: "60284",
      advances_paid: "10000",
      tax_balance: "-70284",
    });
    expect(result.view.warnings).toContainEqual({
      code: "dpfo_attachment_required",
      severity: "info",
      subject: "PP_DAR, PP_POTUVER, PP_POTPENZ, PP_POTZIVP, PP_POTDAZV",
    });
    expect(codes(result)).toEqual(
      expect.arrayContaining(["dpfo_profile_applied", "savings_deduction_capped"]),
    );
    expect(result.view.taxProfile).toEqual({
      applied: true,
      officeCode: "461",
      workplaceCode: "3001",
      expenseMode: "flat_40",
    });
  });

  test("the child benefit first lowers the tax; advances leave the balance to pay", () => {
    const profile = withYear(
      { children: { a: { order: 1, months: 12 } }, advances: { taxAdvancesCzk: 50_000 } },
      { children: [CHILD("a", "2015-06-01")] },
    );
    const { xml, view } = dpfo({ revenue: "2000000", profile });
    expect(xsdErrors(xml, "DPFDP7")).toEqual([]);
    expect(record(xml, "VetaD")).toMatchObject({
      da_celod13: "120000",
      da_slevy35ba: "89160",
      kc_dazvyhod: "15204",
      kc_slevy35c: "15204",
      da_slevy35c: "73956",
      kc_dan_celk: "73956",
      kc_dan_po_db: "73956",
      kc_zalpred: "50000",
      kc_zbyvpred: "23956",
    });
    expect(record(xml, "VetaD")["kc_danbonus"]).toBeUndefined();
    expect(view.warnings).toContainEqual({
      code: "dpfo_attachment_required",
      severity: "info",
      subject: "PP_POTDAZV",
    });
  });

  test("revenue under 6× the minimum wage withholds the bonus", () => {
    const profile = withYear(
      { children: { a: { order: 1, months: 12 } } },
      { children: [CHILD("a", "2015-06-01")] },
    );
    const result = dpfo({ revenue: "100000", profile });
    expect(xsdErrors(result.xml, "DPFDP7")).toEqual([]);
    const vetaD = record(result.xml, "VetaD");
    expect(vetaD["kc_dazvyhod"]).toBe("15204");
    expect(vetaD["kc_danbonus"]).toBeUndefined();
    expect(vetaD["kc_db_po_odpd"]).toBeUndefined();
    expect(vetaD["kc_zbyvpred"]).toBe("0");
    expect(codes(result)).toContain("tax_bonus_income_test");
  });

  test("gifts need 2 % of the base or 1,000 CZK and stop at 30 %", () => {
    const low = dpfo({ revenue: "1000000", profile: withYear({ deductions: { giftsCzk: 900 } }) });
    expect(record(low.xml, "VetaS")["kc_op15_8"]).toBeUndefined();
    expect(codes(low)).toContain("gift_deduction_below_minimum");
    const high = dpfo({
      revenue: "1000000",
      profile: withYear({ deductions: { giftsCzk: 200_000 } }),
    });
    expect(record(high.xml, "VetaS")).toMatchObject({ kc_op15_8: "120000", kc_zdsniz: "280000" });
    const cap = EffectArray.findFirst(
      high.view.warnings,
      (w) => w.code === "gift_deduction_capped",
    );
    expect(Option.map(cap, (w) => (w.amount === undefined ? undefined : s(w.amount)))).toEqual(
      Option.some("120000"),
    );
  });

  test("housing loan interest is capped per month, higher for housing before 2021", () => {
    const capped = (pre2021: boolean) =>
      record(
        dpfo({
          revenue: "1000000",
          profile: withYear({
            deductions: {
              mortgageInterestCzk: 200_000,
              mortgageMonths: 6,
              mortgagePre2021: pre2021,
            },
          }),
        }).xml,
        "VetaS",
      );
    expect(capped(false)).toMatchObject({ kc_op28_5: "75000", m_uroky: "6" });
    expect(capped(true)).toMatchObject({ kc_op28_5: "150000", m_uroky: "6" });
  });

  test("a profile without the year's months warns that no credits were claimed", () => {
    const profile: TaxProfile = { spouse: FAMILY.spouse, years: { "2024": {} } };
    const result = dpfo({ revenue: "1000000", profile });
    expect(codes(result)).toContain("dpfo_profile_year_missing");
    expect(record(result.xml, "VetaD")["kc_op15_1c"]).toBeUndefined();
  });

  test("a dodatečné return with a bonus reports the bonus as a negative tax", () => {
    const result = dpfo({
      revenue: "1000000",
      profile: FAMILY,
      filingType: "D",
      correction: {
        discoveredOn: IsoDate.make("2026-05-04"),
        lastKnownTax: 0,
        reason: "Doplnění daňového zvýhodnění na děti.",
      },
    });
    expect(codes(result)).not.toContain("dpfo_profile_year_missing");
    expect(xsdErrors(result.xml, "DPFDP7")).toEqual([]);
    expect(record(result.xml, "VetaD")).toMatchObject({
      dap_typ: "D",
      kc_pzdp: "0",
      kc_zjidp: "-60284",
      kc_rozdil_dp: "-60284",
      kc_db_po_odpd: "60284",
    });
    expect(summaryOf(result)).toMatchObject({ tax_difference: "-60284" });
  });

  test("an omitted workplace or expense mode falls back to the profile's defaults", () => {
    const resolved = query("flat_60");
    const request = { form: "DPFDP7", year: 2025, office: "461" } as const;
    expect(withProfileDefaults({ request, query: resolved, profile: FAMILY })).toMatchObject({
      workplace: "3001",
      expenseMode: "flat_40",
    });
    expect(
      withProfileDefaults({
        request: { ...request, office: "451", workplace: "2001", expenseMode: "actual" },
        query: { ...resolved, expenseMode: "actual" },
        profile: FAMILY,
      }),
    ).toMatchObject({ workplace: "2001", expenseMode: "actual" });
    for (const override of [{ workplace: "" }, { office: "451" as const }]) {
      expect(
        withProfileDefaults({
          request: { ...request, ...override },
          query: resolved,
          profile: FAMILY,
        }).workplace,
      ).toBeUndefined();
    }
    expect(withProfileDefaults({ request, query: resolved, profile: null })).toBe(resolved);
  });

  test("a dependent child with 0 months is listed with 0 and claims nothing; an aged-out one is not listed", () => {
    const profile: TaxProfile = {
      children: [CHILD("a", "2015-06-01"), CHILD("b", "2018-09-15"), CHILD("c", "2005-08-03")],
      years: { "2025": { children: { a: { order: 1, months: 12 }, b: { order: 2, months: 0 } } } },
    };
    const result = dpfo({ revenue: "1000000", profile });
    const { xml } = result;
    expect(xsdErrors(xml, "DPFDP7")).toEqual([]);
    expect(records(xml, "VetaA")).toEqual([
      {
        vyzdite_prijmeni: "Nováková",
        vyzdite_jmeno: "Dítě a",
        vyzdite_d_nar: "01.06.2015",
        vyzdite_pocmes: "12",
      },
      {
        vyzdite_prijmeni: "Nováková",
        vyzdite_jmeno: "Dítě b",
        vyzdite_d_nar: "15.09.2018",
        vyzdite_pocmes2: "0",
      },
    ]);
    const vetaD = record(xml, "VetaD");
    expect(vetaD).toMatchObject({ m_deti: "12", kc_dazvyhod: "15204" });
    expect(vetaD["m_deti2"]).toBeUndefined();
    expect(vetaD["m_detiztpp2"]).toBeUndefined();
    const onlyUnclaimed = dpfo({
      revenue: "1000000",
      profile: {
        children: [CHILD("b", "2018-09-15")],
        years: { "2025": { children: { b: { order: 2, months: 0 } } } },
      },
    });
    expect(records(onlyUnclaimed.xml, "VetaA")).toHaveLength(1);
    expect(codes(onlyUnclaimed)).not.toContain("dpfo_attachment_required");
  });

  test("a child's order belongs to its year, so another year keeps the order it had", () => {
    const profile: TaxProfile = {
      children: [CHILD("a", "2015-06-01")],
      years: {
        "2024": { children: { a: { order: 1, months: 12 } } },
        "2025": { children: { a: { order: 2, months: 12 } } },
      },
    };
    const y2024 = dpfo({ revenue: "1000000", profile, year: 2024 });
    const y2025 = dpfo({ revenue: "1000000", profile });
    expect(records(y2024.xml, "VetaA")[0]).toMatchObject({ vyzdite_pocmes: "12" });
    expect(records(y2025.xml, "VetaA")[0]).toMatchObject({ vyzdite_pocmes2: "12" });
    expect(record(y2024.xml, "VetaD")).toMatchObject({ m_deti: "12", kc_dazvyhod: "15204" });
    expect(record(y2025.xml, "VetaD")).toMatchObject({ m_deti2: "12", kc_dazvyhod: "22320" });
  });

  test("a rodné číslo is sent in place of the birth date when both are known", () => {
    const profile: TaxProfile = {
      spouse: {
        firstName: "Eva",
        lastName: "Nováková",
        birthDate: IsoDate.make("1985-04-02"),
        birthNumber: "8554021234",
      },
      children: [{ ...CHILD("a", "2015-06-01"), birthNumber: "1506011234" }],
      years: { "2025": { spouseMonths: 12, children: { a: { order: 1, months: 12 } } } },
    };
    const { xml } = dpfo({ revenue: "1000000", profile });
    expect(xsdErrors(xml, "DPFDP7")).toEqual([]);
    const vetaD = record(xml, "VetaD");
    expect(vetaD).toMatchObject({ manz_r_cislo: "8554021234" });
    expect(vetaD["manz_d_nar"]).toBeUndefined();
    expect(records(xml, "VetaA")[0]).toMatchObject({ vyzdite_r_cislo: "1506011234" });
    expect(records(xml, "VetaA")[0]?.["vyzdite_d_nar"]).toBeUndefined();
  });

  test("invalidity belongs to its year: another year without it claims nothing", () => {
    const profile: TaxProfile = {
      years: {
        "2024": { disability: "degree_1_2", disabilityMonths: 6 },
        "2025": { disability: "none" },
      },
    };
    const y2024 = dpfo({ revenue: "1000000", profile, year: 2024 });
    expect(record(y2024.xml, "VetaD")).toMatchObject({ kc_op15_1d: "1260", m_cinvduch: "6" });
    const y2025 = dpfo({ revenue: "1000000", profile });
    expect(record(y2025.xml, "VetaD")["kc_op15_1d"]).toBeUndefined();
    expect(record(y2025.xml, "VetaD")["m_cinvduch"]).toBeUndefined();
  });

  test("an id that names an Object member is a child like any other", () => {
    // Typed apart: a literal under a `constructor` key takes Object's own member as its type.
    const entry: TaxChildYear = { order: 1, months: 12 };
    const profile: TaxProfile = {
      children: [CHILD("constructor", "2015-06-01"), CHILD("toString", "2018-09-15")],
      years: { "2025": { children: { constructor: entry } } },
    };
    const { xml } = dpfo({ revenue: "1000000", profile });
    expect(xsdErrors(xml, "DPFDP7")).toEqual([]);
    expect(records(xml, "VetaA")).toEqual([
      {
        vyzdite_prijmeni: "Nováková",
        vyzdite_jmeno: "Dítě constructor",
        vyzdite_d_nar: "01.06.2015",
        vyzdite_pocmes: "12",
      },
    ]);
  });
});
