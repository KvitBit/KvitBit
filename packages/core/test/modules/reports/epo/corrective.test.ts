import { describe, expect, it as test } from "bun:test";
import type { TaxExportWireQuery } from "@kvitbit/domain/contract";
import { IsoDate } from "@kvitbit/domain/contract";
import * as EffectArray from "effect/Array";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";
import * as EffectString from "effect/String";
import { buildTaxExport, resolveTaxQuery } from "../../../../src/modules/reports/epo";
import { NO_CORRECTION, reasonLines } from "../../../../src/modules/reports/epo/correction";
import type { EpoCorrection } from "../../../../src/modules/reports/epo/model";
import { yearlyPeriod } from "../../../../src/modules/reports/epo/period";
import { readFiledForm } from "../../../../src/modules/reports/epo/previous";
import { bucket, d, document, expense } from "../fixtures";
import { records, single, summaryOf, vatExport } from "./vatExport";
import { xsdErrors } from "./xsd";

const DIC_ATTR = / dic="\d+"/u;
const FILED_ON_ATTR = / d_poddp="[^"]*"/u;
const VETA_D = /<VetaD [^>]*>/u;

const codes = (view: { readonly warnings: ReadonlyArray<{ readonly code: string }> }) =>
  EffectArray.map(view.warnings, (w) => w.code);

const blocking = (view: {
  readonly warnings: ReadonlyArray<{ readonly code: string; readonly severity: string }>;
}) =>
  EffectArray.map(
    EffectArray.filter(view.warnings, (w) => w.severity === "error"),
    (w) => w.code,
  );

const reasons = (q: TaxExportWireQuery): ReadonlyArray<string> => {
  const exit = resolveTaxQuery(q).pipe(Effect.exit, Effect.runSync);
  if (Exit.isSuccess(exit)) return [];
  const error = exit.cause.pipe(Cause.findErrorOption, Option.getOrUndefined);
  return error === undefined
    ? ["defect"]
    : EffectArray.map(
        error.issues,
        (i) =>
          `${EffectArray.join(EffectArray.map(i.path, String), ".")}:${i.params?.["reason"] ?? ""}`,
      );
};

const DISCOVERED = IsoDate.make("2026-12-01");

describe("corrective filing requests", () => {
  const dp3: TaxExportWireQuery = { form: "DPHDP3", year: 2026, month: 11, office: "451" };

  test("accept the fields each form and filing type uses", () => {
    expect(
      reasons({
        ...dp3,
        filingType: "D",
        discoveredOn: DISCOVERED,
        reason: "x",
        previousFilings: [],
      }),
    ).toEqual([]);
    expect(
      reasons({
        ...dp3,
        form: "DPHKH1",
        filingType: "N",
        callReference: "12345678/26/2001-00012-123456",
      }),
    ).toEqual([]);
    expect(reasons({ ...dp3, form: "DPHSHV", filingType: "N", previousFilings: ["<x/>"] })).toEqual(
      [],
    );
    expect(
      reasons({
        form: "DPFDP7",
        year: 2025,
        office: "451",
        filingType: "E",
        discoveredOn: DISCOVERED,
        lastKnownTax: 0,
        lastKnownLoss: 10,
      }),
    ).toEqual([]);
  });

  test("reject fields the form or filing type does not use", () => {
    expect(reasons({ ...dp3, discoveredOn: DISCOVERED })).toEqual(["discoveredOn:not_applicable"]);
    expect(
      reasons({
        ...dp3,
        filingType: "D",
        lastKnownTax: 1,
        callReference: "1/26/2001-00012-123456",
      }),
    ).toEqual(["callReference:not_applicable", "lastKnownTax:not_applicable"]);
    expect(reasons({ ...dp3, form: "DPHSHV", filingType: "N", discoveredOn: DISCOVERED })).toEqual([
      "discoveredOn:not_applicable",
    ]);
    expect(reasons({ ...dp3, form: "DPHKH1", filingType: "E", previousFilings: ["a"] })).toEqual([
      "previousFilings:not_applicable",
    ]);
  });

  test("reject malformed values", () => {
    const kh = { ...dp3, form: "DPHKH1" as const, filingType: "N" as const };
    expect(reasons({ ...kh, callReference: "123/26/2001" })).toEqual([
      "callReference:call_reference_format",
    ]);
    expect(reasons({ ...dp3, filingType: "D", reason: EffectString.repeat(4001)("x") })).toEqual([
      "reason:too_long",
    ]);
    expect(reasons({ ...dp3, filingType: "D", reason: EffectString.repeat(1000)("a\n") })).toEqual([
      "reason:too_long",
    ]);
    expect(
      reasons({ ...dp3, filingType: "D", previousFilings: EffectArray.makeBy(13, () => "<x/>") }),
    ).toEqual(["previousFilings:too_long"]);
    expect(
      reasons({
        ...dp3,
        filingType: "D",
        previousFilings: [EffectString.repeat(512 * 1024 + 1)("x")],
      }),
    ).toEqual(["previousFilings:too_long"]);
    const dpfo = {
      form: "DPFDP7" as const,
      year: 2025,
      office: "451" as const,
      filingType: "D" as const,
    };
    expect(reasons({ ...dpfo, lastKnownLoss: -1 })).toEqual(["lastKnownLoss:out_of_range"]);
    expect(reasons({ ...dpfo, lastKnownTax: 100_000_000_000_000 })).toEqual([
      "lastKnownTax:out_of_range",
    ]);
  });
});

describe("reason lines", () => {
  test("wrap words into lines of at most 72 characters and keep paragraphs", () => {
    const words = EffectArray.join(
      EffectArray.makeBy(30, (i) => `slovo${i}`),
      " ",
    );
    const lines = reasonLines(`${words}\n\nDruhý odstavec.`);
    expect(EffectArray.every(lines, (l) => l.length <= 72)).toBe(true);
    expect(EffectArray.join(lines.slice(0, -1), " ")).toBe(words);
    expect(lines.at(-1)).toBe("Druhý odstavec.");
  });

  test("split a word longer than a line", () => {
    expect(reasonLines(EffectString.repeat(150)("y"))).toEqual([
      EffectString.repeat(72)("y"),
      EffectString.repeat(72)("y"),
      EffectString.repeat(6)("y"),
    ]);
    expect(reasonLines(undefined)).toEqual([]);
  });
});

describe("reading an earlier EPO file", () => {
  test("decodes each entity once, skips comments and stops at the form's end", () => {
    const filed = readFiledForm(
      `<?xml version="1.0"?><!-- <DPHSHV><VetaR k_stat="XX"/></DPHSHV> --><Pisemnost><DPHDP3 verzePis="x"><VetaD a='1' b="&amp;lt;&#269;&#x10D;"/><VetaP c="d" /></DPHDP3><VetaZ/></Pisemnost>`,
    );
    expect(Option.isSome(filed)).toBe(true);
    const value = Option.getOrThrow(filed);
    expect(value.form).toBe("DPHDP3");
    expect(EffectArray.map(value.vety, (v) => v.name)).toEqual(["VetaD", "VetaP"]);
    expect(value.vety[0]?.attrs.get("a")).toBe("1");
    expect(value.vety[0]?.attrs.get("b")).toBe("&lt;čč");
  });

  test("finds no form in other text", () => {
    expect(readFiledForm("<Pisemnost><Other/></Pisemnost>").pipe(Option.isNone)).toBe(true);
    expect(readFiledForm("not xml").pipe(Option.isNone)).toBe(true);
  });
});

const correction = (c: Partial<EpoCorrection>): Partial<EpoCorrection> => c;

describe("DPHDP3 dodatečné", () => {
  const filedB = vatExport({
    form: "DPHDP3",
    documents: [document(1)],
    expenses: [expense(1)],
  }).xml;
  const now = [document(1), document(2, { buckets: [bucket("reduced", "12", "500", "60")] })];

  test("reports the differences against the last known return", () => {
    const { xml, view, errors } = vatExport({
      form: "DPHDP3",
      filingType: "D",
      documents: now,
      expenses: [expense(1)],
      correction: correction({ discoveredOn: DISCOVERED, previousFilings: [filedB] }),
    });
    expect(errors).toEqual([]);
    expect(single(xml)("VetaD")).toMatchObject({
      dapdph_forma: "D",
      d_zjist: "01.12.2026",
      trans: "A",
    });
    expect(single(xml)("Veta1")).toEqual({ obrat5: "500", dan5: "60" });
    expect(records(xml)("Veta4")).toEqual([]);
    expect(single(xml)("Veta6")).toEqual({ dan_zocelk: "60", dano: "60" });
    expect(summaryOf(view)).toEqual({ output_vat: "60", input_vat: "0", vat_difference: "60" });
    expect(codes(view)).toEqual(["previous_filing_assessed"]);
    expect(view.blocked).toBe(false);
  });

  test("adds earlier dodatečné returns to the baseline and writes negative differences", () => {
    const filedD = vatExport({
      form: "DPHDP3",
      filingType: "D",
      documents: now,
      expenses: [expense(1)],
      correction: correction({ discoveredOn: DISCOVERED, previousFilings: [filedB] }),
    }).xml;
    const { xml, view, errors } = vatExport({
      form: "DPHDP3",
      filingType: "E",
      documents: [document(1)],
      expenses: [],
      correction: correction({
        discoveredOn: DISCOVERED,
        previousFilings: [filedD, filedB],
        reason: "Chybně uplatněný odpočet.",
      }),
    });
    expect(errors).toEqual([]);
    expect(single(xml)("Veta1")).toEqual({ obrat5: "-500", dan5: "-60" });
    expect(single(xml)("Veta4")).toEqual({
      pln23: "-400",
      odp_tuz23_nar: "-84",
      odp_sum_nar: "-84",
    });
    expect(single(xml)("Veta6")).toEqual({ dan_zocelk: "-60", odp_zocelk: "-84", dano: "24" });
    expect(EffectArray.map(view.dphdp3Rows ?? [], (f) => [f.row, f.valueCzk])).toEqual([
      [2, "-500"],
      [2, "-60"],
      [40, "-400"],
      [40, "-84"],
      [46, "-84"],
      [62, "-60"],
      [63, "-84"],
      [66, "24"],
    ]);
    expect(records(xml)("VetaR")).toEqual([
      { kod_sekce: "D", poradi: "1", t_prilohy: "Chybně uplatněný odpočet." },
    ]);
    expect(view.blocked).toBe(false);
  });

  test("asks for reasons when the tax goes down", () => {
    const { view } = vatExport({
      form: "DPHDP3",
      filingType: "D",
      documents: [document(1)],
      expenses: [expense(1), expense(2)],
      correction: correction({ discoveredOn: DISCOVERED, previousFilings: [filedB] }),
    });
    expect(codes(view)).toContain("supplementary_reason_missing");
    expect(view.blocked).toBe(false);
  });

  test("blocks without the earlier filings, a trigger date or any change", () => {
    const none = vatExport({ form: "DPHDP3", filingType: "D", documents: now });
    expect(blocking(none.view)).toEqual(["discovery_date_required", "previous_filing_required"]);
    expect(codes(none.view)).not.toContain("no_activity");
    const same = vatExport({
      form: "DPHDP3",
      filingType: "D",
      documents: [document(1)],
      expenses: [expense(1)],
      correction: correction({
        discoveredOn: IsoDate.make("2026-12-09"),
        previousFilings: [filedB],
      }),
    });
    expect(blocking(same.view)).toEqual(["discovery_date_invalid", "no_changes"]);
    expect(same.view.dphdp3Purchases).toBeUndefined();
    expect(same.view.dphdp3Rows).toEqual([
      { row: 66, record: "Veta6", column: "total", attribute: "dano", valueCzk: "0" },
    ]);
  });

  test("blocks earlier filings that are unreadable, foreign or not one baseline", () => {
    const october = vatExport({ form: "DPHDP3", documents: [document(1)], quarter: 4 }).xml;
    const other = vatExport({
      form: "DPHDP3",
      taxpayer: {
        name: "Jiný",
        legalForm: null,
        ico: null,
        dic: "CZ12345678",
        street: null,
        city: null,
        postalCode: null,
        country: "CZ",
        email: null,
        phone: null,
      },
    }).xml;
    const kh = vatExport({ form: "DPHKH1" }).xml;
    const { view } = vatExport({
      form: "DPHDP3",
      filingType: "D",
      documents: now,
      correction: correction({
        discoveredOn: DISCOVERED,
        previousFilings: ["<nothing/>", october, other, kh, filedB, filedB],
      }),
    });
    expect(
      EffectArray.map(
        EffectArray.filter(view.warnings, (w) => w.severity === "error"),
        (w) => `${w.code}${w.subject === undefined ? "" : `#${w.subject}`}`,
      ),
    ).toEqual([
      "previous_filing_invalid#1",
      "previous_filing_mismatch#2",
      "previous_filing_mismatch#3",
      "previous_filing_mismatch#4",
      "previous_filing_duplicate#6",
      "previous_filing_baseline",
    ]);
    expect(codes(view)).not.toContain("no_changes");
  });

  test("refuses an earlier return without the taxpayer's DIČ and dates before the period", () => {
    const anonymous = EffectString.replace(DIC_ATTR, "")(filedB);
    const emptyQuarter = EffectString.replace('mesic="11"', 'mesic="11" ctvrt=""')(filedB);
    const { view } = vatExport({
      form: "DPHDP3",
      filingType: "D",
      documents: now,
      expenses: [expense(1)],
      correction: correction({
        discoveredOn: IsoDate.make("2026-10-31"),
        previousFilings: [anonymous, emptyQuarter],
      }),
    });
    expect(
      EffectArray.map(
        EffectArray.filter(view.warnings, (w) => w.severity === "error"),
        (w) => `${w.code}${w.subject === undefined ? "" : `#${w.subject}`}`,
      ),
    ).toEqual(["discovery_date_invalid", "previous_filing_mismatch#1"]);
  });

  test("warns that rows typed in EPO count as unchanged", () => {
    const edited = EffectString.replace(
      "<Veta6 ",
      '<Veta5 koef_p20_nov="50"/>\n    <Veta6 dan_vrac="10" ',
    )(filedB);
    const { view } = vatExport({
      form: "DPHDP3",
      filingType: "D",
      documents: now,
      expenses: [expense(1)],
      correction: correction({ discoveredOn: DISCOVERED, previousFilings: [edited] }),
    });
    expect(codes(view)).toContain("previous_filing_manual_rows");
  });
});

describe("DPHKH1 následné", () => {
  test("restates the whole period with the discovery date", () => {
    const regular = vatExport({ form: "DPHKH1", documents: [document(1)], expenses: [expense(1)] });
    const { xml, view, errors } = vatExport({
      form: "DPHKH1",
      filingType: "N",
      documents: [document(1)],
      expenses: [expense(1)],
      correction: correction({ discoveredOn: DISCOVERED }),
    });
    expect(errors).toEqual([]);
    expect(single(xml)("VetaD")).toMatchObject({ khdph_forma: "N", d_zjist: "01.12.2026" });
    expect(EffectString.replace(VETA_D, "")(xml)).toBe(
      EffectString.replace(VETA_D, "")(regular.xml),
    );
    expect(view.blocked).toBe(false);
  });

  test("takes the call reference instead of the date, never both or neither", () => {
    const call = vatExport({
      form: "DPHKH1",
      filingType: "E",
      correction: correction({ callReference: "12345678/26/2001-00012-123456" }),
    });
    expect(call.errors).toEqual([]);
    expect(single(call.xml)("VetaD")).toMatchObject({
      c_jed_vyzvy: "12345678/26/2001-00012-123456",
    });
    expect(call.view.blocked).toBe(false);
    const neither = vatExport({ form: "DPHKH1", filingType: "N" });
    expect(blocking(neither.view)).toEqual(["kh_trigger_required"]);
    const both = vatExport({
      form: "DPHKH1",
      filingType: "N",
      correction: correction({ discoveredOn: DISCOVERED, callReference: "1/26/2001-00012-123456" }),
    });
    expect(blocking(both.view)).toEqual(["kh_trigger_required"]);
  });
});

const goods = (n: number, dic: string, base: string) =>
  document(n, {
    counterparty: { dic, ico: null, country: EffectString.slice(0, 2)(dic) },
    buckets: [bucket("exempt_intra_eu_goods", "0", base, "0")],
  });

const services = (n: number, dic: string, base: string) =>
  document(n, {
    counterparty: { dic, ico: null, country: EffectString.slice(0, 2)(dic) },
    buckets: [bucket("reverse_charge", "0", base, "0")],
  });

const rowsOf = (xml: string) => records(xml)("VetaR");

describe("DPHSHV následné", () => {
  const filedR = vatExport({
    form: "DPHSHV",
    documents: [
      goods(1, "DE123456789", "1000"),
      services(2, "ATU12345678", "200"),
      goods(3, "SK1234567890", "50"),
    ],
  }).xml;

  test("cancels gone rows, stornos and restates changed ones, adds new ones, skips the rest", () => {
    const { xml, view, errors } = vatExport({
      form: "DPHSHV",
      filingType: "N",
      documents: [
        goods(1, "DE123456789", "1500"),
        services(2, "ATU12345678", "200"),
        goods(4, "PL1234567890", "70"),
      ],
      correction: correction({ previousFilings: [filedR] }),
    });
    expect(errors).toEqual([]);
    expect(single(xml)("VetaD")).toMatchObject({ shvies_forma: "N" });
    const row = (c_rad: string, k_stat: string, c_vat: string, count: string, value: string) => ({
      por_c_stran: "1",
      c_rad,
      k_stat,
      c_vat,
      k_pln_eu: "0",
      pln_pocet: count,
      pln_hodnota: value,
    });
    // Pokyny k SH, oddíl B: a correction stornos the earlier row with its values, then restates it.
    expect(rowsOf(xml)).toEqual([
      { ...row("1", "DE", "123456789", "1", "1000"), k_storno: "A" },
      row("2", "DE", "123456789", "1", "1500"),
      row("3", "PL", "1234567890", "1", "70"),
      { ...row("4", "SK", "1234567890", "1", "50"), k_storno: "A" },
    ]);
    expect(summaryOf(view)).toEqual({
      sh_rows: 2,
      sh_goods: "1570",
      sh_services: "0",
      sh_storno_rows: 2,
    });
    expect(view.blocked).toBe(false);
  });

  test("cancelling all earlier rows is a change even with no current sales", () => {
    const result = vatExport({
      form: "DPHSHV",
      filingType: "N",
      documents: [],
      correction: { previousFilings: [filedR] },
    });
    expect(result.errors).toEqual([]);
    expect(rowsOf(result.xml)).toHaveLength(3);
    expect(codes(result.view)).not.toContain("no_activity");
  });

  test("distinct filing dates order successive corrections even when uploaded backwards", () => {
    const corrected = (amount: string, previousFilings: ReadonlyArray<string>) =>
      vatExport({
        form: "DPHSHV",
        filingType: "N",
        documents: [goods(1, "DE123456789", amount)],
        correction: { previousFilings },
      });
    const first = corrected("1100", [filedR]).xml;
    const second = EffectString.replace(
      "08.12.2026",
      "09.12.2026",
    )(corrected("1200", [filedR, first]).xml);
    const same = corrected("1200", [filedR, second, first]);
    expect(blocking(same.view)).toEqual(["no_changes"]);
    expect(codes(same.view)).not.toContain("previous_filing_order");
  });

  test("replays earlier následné filings in filing order", () => {
    const filedN = vatExport({
      form: "DPHSHV",
      filingType: "N",
      documents: [goods(1, "DE123456789", "1000"), services(2, "ATU12345678", "200")],
      correction: correction({ previousFilings: [filedR] }),
    }).xml;
    const same = vatExport({
      form: "DPHSHV",
      filingType: "N",
      documents: [goods(1, "DE123456789", "1000"), services(2, "ATU12345678", "200")],
      correction: correction({ previousFilings: [filedN, filedR] }),
    });
    expect(blocking(same.view)).toEqual(["no_changes"]);
    expect(codes(same.view)).not.toContain("no_activity");
    const twice = vatExport({
      form: "DPHSHV",
      filingType: "N",
      documents: [goods(1, "DE123456789", "1000")],
      correction: correction({
        previousFilings: [filedR, filedN, EffectString.replace("ATU", "AT")(filedN)],
      }),
    });
    expect(codes(twice.view)).toContain("previous_filing_order");
  });

  test("leaves rows with codes Kvitbit does not compute to the taxpayer", () => {
    const withTriangle = EffectString.replace(
      "</DPHSHV>",
      '  <VetaR k_stat="FR" c_vat="12345678901" k_pln_eu="2" pln_pocet="1" pln_hodnota="9"/>\n  </DPHSHV>',
    )(filedR);
    const { xml, view } = vatExport({
      form: "DPHSHV",
      filingType: "N",
      documents: [goods(1, "DE123456789", "1000"), services(2, "ATU12345678", "200")],
      correction: correction({ previousFilings: [withTriangle] }),
    });
    expect(EffectArray.map(rowsOf(xml), (r) => r["k_stat"])).toEqual(["SK"]);
    expect(codes(view)).toContain("previous_filing_manual_rows");
  });

  test("matches hand-typed VAT numbers and refuses unreadable amounts", () => {
    const typed = EffectString.replace('c_vat="123456789"', 'c_vat="123 456.789"')(filedR);
    const same = vatExport({
      form: "DPHSHV",
      filingType: "N",
      documents: [
        goods(1, "DE123456789", "1000"),
        services(2, "ATU12345678", "200"),
        goods(3, "SK1234567890", "50"),
      ],
      correction: correction({ previousFilings: [typed] }),
    });
    expect(blocking(same.view)).toEqual(["no_changes"]);
    const broken = EffectString.replace('pln_hodnota="1000"', 'pln_hodnota="1 000"')(filedR);
    const refused = vatExport({
      form: "DPHSHV",
      filingType: "N",
      documents: [goods(1, "DE123456789", "1000")],
      correction: correction({ previousFilings: [broken] }),
    });
    expect(blocking(refused.view)).toEqual(["previous_filing_invalid", "previous_filing_baseline"]);
  });

  test("leaves the order of undated následné filings to the request", () => {
    const undated = EffectString.replace(
      FILED_ON_ATTR,
      "",
    )(
      vatExport({
        form: "DPHSHV",
        filingType: "N",
        documents: [goods(1, "DE123456789", "900")],
        correction: correction({ previousFilings: [filedR] }),
      }).xml,
    );
    const later = EffectString.replace("900", "950")(undated);
    const { view } = vatExport({
      form: "DPHSHV",
      filingType: "N",
      documents: [goods(1, "DE123456789", "1000")],
      correction: correction({ previousFilings: [filedR, undated, later] }),
    });
    expect(codes(view)).toContain("previous_filing_order");
  });

  test("never writes storno rows into a souhrnné filing", () => {
    expect(EffectArray.some(rowsOf(filedR), (r) => "k_storno" in r)).toBe(false);
    const none = vatExport({ form: "DPHSHV", filingType: "N" });
    expect(blocking(none.view)).toEqual(["previous_filing_required"]);
  });
});

const TAXPAYER = {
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

const dpfo = (revenue: string, expenses: string, c: Partial<EpoCorrection>) =>
  buildTaxExport({
    query: {
      form: "DPFDP7",
      period: yearlyPeriod(2025),
      office: "451",
      workplace: "2001",
      subjectType: "F",
      filingType: "D",
      expenseMode: "actual",
      correction: { ...NO_CORRECTION, ...c },
    },
    taxpayer: TAXPAYER,
    regime: "non_vat_payer",
    filedOn: IsoDate.make("2026-12-08"),
    sales: [],
    purchases: [],
    income: { revenue: d(revenue), expenses: d(expenses), incompleteExpenses: 0 },
    taxProfile: null,
  });

describe("DPFDP7 dodatečné", () => {
  test("adds ř.78-80 and the reasons after Příloha č. 1", () => {
    const result = dpfo("500000", "100000", {
      discoveredOn: DISCOVERED,
      lastKnownTax: 40_000,
      reason: "Opomenutý příjem.",
    });
    expect(xsdErrors(result.xml, "DPFDP7")).toEqual([]);
    const vetaD = single(result.xml)("VetaD");
    expect(vetaD).toMatchObject({
      dap_typ: "D",
      d_zjist: "01.12.2026",
      kc_pzdp: "40000",
      kc_zjidp: "29160",
      kc_rozdil_dp: "-10840",
    });
    expect("kc_pzzt" in vetaD).toBe(false);
    const at = (tag: string) => Option.getOrElse(EffectString.indexOf(tag)(result.xml), () => -1);
    expect(at("<VetaR")).toBeGreaterThan(at("<VetaT"));
    expect(summaryOf(result.view)["tax_difference"]).toBe("-10840");
    expect(codes(result.view)).toContain("dpfo_difference_provisional");
    expect(codes(result.view)).not.toContain("supplementary_reason_missing");
  });

  test("a higher tax with no loss change needs no supplementary reason", () => {
    const result = dpfo("500000", "100000", { discoveredOn: DISCOVERED, lastKnownTax: 20000 });
    expect(summaryOf(result.view)["tax_difference"]).toBe("9160");
    expect(codes(result.view)).not.toContain("supplementary_reason_missing");
  });

  test("writes ř.81-83 when a loss is involved", () => {
    const result = dpfo("100000", "150000", {
      discoveredOn: DISCOVERED,
      lastKnownTax: 0,
      lastKnownLoss: 20_000,
    });
    expect(xsdErrors(result.xml, "DPFDP7")).toEqual([]);
    expect(single(result.xml)("VetaD")).toMatchObject({
      kc_pzzt: "20000",
      kc_zjizt: "50000",
      kc_rozdil_zt: "30000",
    });
    expect(codes(result.view)).toContain("supplementary_reason_missing");
  });

  test("blocks without the last known tax or the discovery date", () => {
    const result = dpfo("500000", "100000", {});
    expect(blocking(result.view)).toEqual(["discovery_date_required", "last_known_tax_required"]);
  });
});
