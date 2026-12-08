import { describe, expect, it as test } from "bun:test";
import type { TaxFilingType } from "@kvitbit/domain/contract";
import { IsoDate } from "@kvitbit/domain/contract";
import * as EffectArray from "effect/Array";
import * as EffectRecord from "effect/Record";
import { buildTaxExport, epoContext } from "../../../../src/modules/reports/epo";
import { NO_CORRECTION } from "../../../../src/modules/reports/epo/correction";
import { periodOf } from "../../../../src/modules/reports/epo/period";
import type { ReportDocument, ReportTaxpayer } from "../../../../src/modules/reports/source";
import { bucket, document, s } from "../fixtures";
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

interface Period {
  readonly month?: number;
  readonly quarter?: number;
}

const shExport = (
  documents: ReadonlyArray<ReportDocument>,
  period: Period = { month: 11 },
  filingType: TaxFilingType = "R",
) =>
  buildTaxExport(
    epoContext(
      {
        form: "DPHSHV",
        period: periodOf({ year: 2026, ...period }),
        office: "451",
        workplace: undefined,
        subjectType: "F",
        filingType,
        expenseMode: "flat_60",
        correction: NO_CORRECTION,
      },
      {
        taxpayer: TAXPAYER,
        regimes: [{ effectiveFrom: IsoDate.make("2020-01-01"), regime: "vat_payer" }],
        documents,
        expenses: [],
        incompleteExpenses: 0,
        filedOn: IsoDate.make("2026-12-08"),
        taxProfile: null,
      },
    ),
  );

const goods = (n: number, dic: string | null, country: string, base: string) =>
  document(n, {
    counterparty: { dic, ico: null, country },
    buckets: [bucket("exempt_intra_eu_goods", "0", base, "0")],
  });

const services = (n: number, dic: string | null, country: string, base: string) =>
  document(n, {
    counterparty: { dic, ico: null, country },
    buckets: [bucket("reverse_charge", "0", base, "0")],
  });

const rowsOf = (xml: string) =>
  EffectArray.map(vety(xml, "VetaR"), (row) => EffectRecord.fromEntries(row));

const summaryOf = (view: ReturnType<typeof shExport>["view"]) =>
  EffectRecord.fromEntries(
    EffectArray.map(
      view.summary,
      (line) => [line.key, line.amount === undefined ? line.count : s(line.amount)] as const,
    ),
  );

describe("DPHSHV", () => {
  test("groups supplies by buyer VAT ID and code and rounds each group up", () => {
    const { view, xml } = shExport([
      goods(1, "DE123456789", "DE", "1000.01"),
      goods(2, "DE 123 456 789", "DE", "500"),
      services(3, "DE123456789", "DE", "200.20"),
      document(4, {
        counterparty: { dic: "ATU12345678", ico: null, country: "AT" },
        buckets: [
          bucket("exempt_intra_eu_goods", "0", "300", "0"),
          bucket("reverse_charge", "0", "99.10", "0"),
        ],
      }),
      // Domestic and non-EU sales are not in the EC sales list.
      document(5),
      services(6, null, "US", "4000"),
    ]);
    expect(xsdErrors(xml, "DPHSHV")).toEqual([]);
    expect(rowsOf(xml)).toEqual([
      {
        por_c_stran: "1",
        c_rad: "1",
        k_stat: "AT",
        c_vat: "U12345678",
        k_pln_eu: "0",
        pln_pocet: "1",
        pln_hodnota: "300",
      },
      {
        por_c_stran: "1",
        c_rad: "2",
        k_stat: "AT",
        c_vat: "U12345678",
        k_pln_eu: "3",
        pln_pocet: "1",
        pln_hodnota: "100",
      },
      {
        por_c_stran: "1",
        c_rad: "3",
        k_stat: "DE",
        c_vat: "123456789",
        k_pln_eu: "0",
        pln_pocet: "2",
        pln_hodnota: "1501",
      },
      {
        por_c_stran: "1",
        c_rad: "4",
        k_stat: "DE",
        c_vat: "123456789",
        k_pln_eu: "3",
        pln_pocet: "1",
        pln_hodnota: "201",
      },
    ]);
    expect(summaryOf(view)).toEqual({ sh_rows: 4, sh_goods: "1801", sh_services: "301" });
    expect(view.warnings).toEqual([]);
    expect(view.blocked).toBe(false);
  });

  test("writes VetaD and the taxpayer's VetaP without contact fields", () => {
    const { xml } = shExport([goods(1, "DE123456789", "DE", "10")]);
    expect(EffectRecord.fromEntries(vety(xml, "VetaD")[0] ?? [])).toEqual({
      dokument: "SHV",
      k_uladis: "DPH",
      shvies_forma: "R",
      rok: "2026",
      mesic: "11",
      d_poddp: "08.12.2026",
    });
    const taxpayer = vety(xml, "VetaP")[0];
    expect(taxpayer?.get("c_ufo")).toBe("451");
    expect(taxpayer?.get("dic")).toBe("8001011234");
    expect(taxpayer?.get("typ_ds")).toBe("F");
    expect(taxpayer?.has("email")).toBe(false);
    expect(taxpayer?.has("c_telef")).toBe(false);
  });

  test("files a quarter and a follow-up (následné) statement", () => {
    const sale = goods(1, "DE123456789", "DE", "10");
    const quarterly = shExport([{ ...sale, taxPoint: IsoDate.make("2026-08-14") }], {
      quarter: 3,
    });
    const followUp = shExport([sale], { month: 11 }, "N");
    expect(xsdErrors(quarterly.xml, "DPHSHV")).toEqual([]);
    expect(xsdErrors(followUp.xml, "DPHSHV")).toEqual([]);
    const quarterD = vety(quarterly.xml, "VetaD")[0];
    expect(quarterD?.get("ctvrt")).toBe("3");
    expect(quarterD?.has("mesic")).toBe(false);
    expect(rowsOf(quarterly.xml)).toHaveLength(1);
    expect(vety(followUp.xml, "VetaD")[0]?.get("shvies_forma")).toBe("N");
    expect(vety(followUp.xml, "VetaR")[0]?.has("k_storno")).toBe(false);
  });

  test("Credit Notes reduce their buyer's group and can turn it negative", () => {
    const creditNote = (n: number, base: string) =>
      document(n, {
        kind: "credit_note",
        counterparty: { dic: "FR12345678901", ico: null, country: "FR" },
        buckets: [bucket("exempt_intra_eu_goods", "0", base, "0")],
      });
    const reduced = shExport([goods(1, "FR12345678901", "FR", "1000"), creditNote(2, "-250.50")]);
    expect(rowsOf(reduced.xml)[0]).toMatchObject({ pln_pocet: "2", pln_hodnota: "750" });
    const negative = shExport([creditNote(3, "-400.70")]);
    expect(xsdErrors(negative.xml, "DPHSHV")).toEqual([]);
    // Rounded up, toward +∞: -400.70 → -400.
    expect(rowsOf(negative.xml)[0]).toMatchObject({ pln_pocet: "1", pln_hodnota: "-400" });
    expect(summaryOf(negative.view)).toMatchObject({ sh_goods: "-400" });
  });

  test("codes Greece as EL, with or without the prefix on the VAT ID", () => {
    const { xml } = shExport([
      services(1, "EL123456789", "GR", "100"),
      services(2, "123456789", "GR", "100"),
    ]);
    expect(xsdErrors(xml, "DPHSHV")).toEqual([]);
    expect(rowsOf(xml)).toEqual([
      expect.objectContaining({ k_stat: "EL", c_vat: "123456789", pln_pocet: "2" }),
    ]);
  });

  test("blocks an EU supply whose buyer has no VAT ID, leaving it out of the rows", () => {
    const { view, xml } = shExport([
      goods(1, null, "SK", "100"),
      services(2, "SK2020123456", "SK", "50"),
    ]);
    expect(xsdErrors(xml, "DPHSHV")).toEqual([]);
    expect(rowsOf(xml)).toEqual([expect.objectContaining({ k_stat: "SK", k_pln_eu: "3" })]);
    expect(view.warnings).toEqual([
      { code: "missing_eu_vat_id", severity: "error", subject: "2026-0001" },
    ]);
  });

  test("leaves out VAT IDs VIES cannot take: Czech, too long, or XI for services", () => {
    const { view, xml } = shExport([
      goods(1, "CZ12345678", "DE", "100"),
      goods(2, "DE1234567890123", "DE", "100"),
      goods(3, "XI123456789", "IE", "100"),
      services(4, "XI123456789", "IE", "100"),
    ]);
    expect(xsdErrors(xml, "DPHSHV")).toEqual([]);
    expect(rowsOf(xml)).toEqual([
      expect.objectContaining({ k_stat: "XI", c_vat: "123456789", k_pln_eu: "0" }),
    ]);
    expect(EffectArray.map(view.warnings, (w) => [w.code, w.subject])).toEqual([
      ["invalid_eu_vat_id", "2026-0001"],
      ["invalid_eu_vat_id", "2026-0002"],
      ["invalid_eu_vat_id", "2026-0004"],
    ]);
  });

  test("goods follow the buyer's VAT ID (XI from a GB address); services the buyer's seat", () => {
    const { view, xml } = shExport([
      goods(1, "XI123456789", "GB", "100"),
      // A GB buyer's service is not an EU service (§9(1)): DPHDP3 ř.26, not the list.
      services(2, "XI123456789", "GB", "100"),
      goods(3, "US123456", "US", "100"),
    ]);
    expect(xsdErrors(xml, "DPHSHV")).toEqual([]);
    expect(rowsOf(xml)).toEqual([
      expect.objectContaining({ k_stat: "XI", c_vat: "123456789", k_pln_eu: "0" }),
    ]);
    expect(EffectArray.map(view.warnings, (w) => [w.code, w.severity, w.subject])).toEqual([
      ["invalid_eu_vat_id", "error", "2026-0003"],
    ]);
    expect(view.blocked).toBe(true);
  });

  test("continues on a new page after 99 rows", () => {
    const sales = EffectArray.makeBy(100, (i) =>
      goods(i + 1, `DE${String(100000000 + i)}`, "DE", "1"),
    );
    const { view, xml } = shExport(sales);
    expect(xsdErrors(xml, "DPHSHV")).toEqual([]);
    const rows = rowsOf(xml);
    expect(rows[98]).toMatchObject({ por_c_stran: "1", c_rad: "99" });
    expect(rows[99]).toMatchObject({ por_c_stran: "2", c_rad: "1", c_vat: "100000099" });
    expect(summaryOf(view)).toMatchObject({ sh_rows: 100, sh_goods: "100" });
  });

  test("an empty period still renders a valid file", () => {
    const { view, xml } = shExport([]);
    expect(xsdErrors(xml, "DPHSHV")).toEqual([]);
    expect(rowsOf(xml)).toEqual([]);
    expect(EffectArray.map(view.warnings, (w) => w.code)).toEqual(["no_activity"]);
  });
});
