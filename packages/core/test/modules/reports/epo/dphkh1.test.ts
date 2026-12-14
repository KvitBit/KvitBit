import { describe, expect, it as test } from "bun:test";
import { IsoDate } from "@kvitbit/domain/contract";
import * as EffectArray from "effect/Array";
import * as EffectString from "effect/String";
import { bucket, docId, document, expense, expenseId, s } from "../fixtures";
import { records, summaryOf, TAXPAYER, vatExport } from "./vatExport";
import { parseXml, vety } from "./xsd";

const kh = (options: Omit<Parameters<typeof vatExport>[0], "form">) =>
  vatExport({ form: "DPHKH1", ...options });

const B2C = { dic: null, ico: null, country: "CZ" };
const supplierWith = (dic: string | null, country: string | null = null) => ({
  contactId: null,
  name: "Dodavatel",
  dic,
  country,
});
/** 10,000 CZK incl. VAT exactly. */
const AT_LIMIT = bucket("standard", "21", "8264.46", "1735.54");

describe("DPHKH1 control statement", () => {
  test("clips the evidence number to 60 characters in A4", () => {
    const prefix = EffectString.repeat(6)("1234567890");
    const result = kh({
      documents: [
        document(1, {
          number: prefix + "extra",
          buckets: [bucket("standard", "21", "10000", "2100")],
        }),
      ],
    });
    expect(result.errors).toEqual([]);
    expect(records(result.xml)("VetaA4")[0]?.["c_evid_dd"]).toBe(prefix);
  });

  test("itemises a B2B sale over 10,000 CZK in A4 and aggregates the rest in A5", () => {
    const result = kh({
      documents: [
        document(1, { buckets: [bucket("standard", "21", "10000", "2100")] }),
        document(2),
        document(3, { counterparty: B2C, buckets: [bucket("reduced", "12", "500", "60")] }),
        document(4, { buckets: [AT_LIMIT] }),
      ],
    });
    expect(result.errors).toEqual([]);
    const { xml } = result;
    expect(parseXml(xml).children[0]?.attrs.get("verzePis")).toBe("03.01.17");
    expect(records(xml)("VetaD")).toEqual([
      {
        dokument: "KH1",
        k_uladis: "DPH",
        khdph_forma: "B",
        rok: "2026",
        mesic: "11",
        d_poddp: "08.12.2026",
      },
    ]);
    expect(vety(xml, "VetaP")[0]?.get("email")).toBe("jan@example.cz");
    expect(records(xml)("VetaA4")).toEqual([
      {
        dic_odb: "12345678",
        c_evid_dd: "2026-0001",
        dppd: "05.11.2026",
        kod_rezim_pl: "0",
        zdph_44: "N",
        zakl_dane1: "10000.00",
        dan1: "2100.00",
      },
    ]);
    expect(records(xml)("VetaA5")).toEqual([
      {
        zakl_dane1: "9264.46",
        dan1: "1945.54",
        zakl_dane2: "500.00",
        dan2: "60.00",
      },
    ]);
    expect(records(xml)("VetaC")).toEqual([{ obrat23: "19264.46", obrat5: "500.00" }]);
    expect(summaryOf(result.view)).toEqual({
      kh_a1_rows: 0,
      kh_a2_rows: 0,
      kh_a4_rows: 1,
      kh_a5_base: "9764.46",
      kh_b1_rows: 0,
      kh_b2_rows: 0,
      kh_b3_base: "0",
    });
    expect(result.view.warnings).toEqual([]);
  });

  test("a credit note is judged by the absolute value of the correction itself", () => {
    const { xml, errors } = kh({
      documents: [
        document(2, {
          kind: "credit_note",
          corrects: { id: docId(1), number: "2026-0001" },
          buckets: [bucket("standard", "21", "-1000", "-210")],
        }),
        document(3, {
          kind: "credit_note",
          corrects: { id: docId(1), number: "2026-0001" },
          buckets: [bucket("standard", "21", "-10000", "-2100")],
        }),
      ],
    });
    expect(errors).toEqual([]);
    expect(records(xml)("VetaA4")).toMatchObject([
      { c_evid_dd: "2026-0003", zakl_dane1: "-10000.00", dan1: "-2100.00" },
    ]);
    expect(records(xml)("VetaA5")).toMatchObject([{ zakl_dane1: "-1000.00", dan1: "-210.00" }]);
  });

  test("warns about a domestic buyer over the limit without a DIČ and aggregates it", () => {
    const { xml, view, errors } = kh({
      documents: [
        document(1, { counterparty: B2C, buckets: [bucket("standard", "21", "20000", "4200")] }),
      ],
    });
    expect(errors).toEqual([]);
    expect(vety(xml, "VetaA4")).toEqual([]);
    expect(records(xml)("VetaA5")).toEqual([{ zakl_dane1: "20000.00", dan1: "4200.00" }]);
    expect(
      EffectArray.map(view.warnings, (w) => [
        w.code,
        w.severity,
        w.subject,
        w.amount && s(w.amount),
      ]),
    ).toEqual([["missing_counterparty_dic", "warning", "2026-0001", "24200"]]);
  });

  test("reports domestic reverse charge issued in A1", () => {
    const { xml, view, errors } = kh({
      documents: [
        document(1, { buckets: [bucket("reverse_charge", "0", "50000", "0")] }),
        document(2, {
          counterparty: B2C,
          buckets: [bucket("reverse_charge", "0", "100", "0")],
        }),
      ],
    });
    expect(errors).toEqual([]);
    expect(records(xml)("VetaA1")).toEqual([
      {
        dic_odb: "12345678",
        c_evid_dd: "2026-0001",
        duzp: "05.11.2026",
        kod_pred_pl: "4",
        zakl_dane1: "50000.00",
      },
    ]);
    expect(vety(xml, "VetaC")[0]?.get("pln_rez_pren")).toBe("50000.00");
    expect(EffectArray.map(view.warnings, (w) => [w.code, w.severity, w.subject])).toEqual([
      ["missing_counterparty_dic", "error", "2026-0002"],
      ["reverse_charge_code_assumed", "warning", undefined],
    ]);
  });

  test("reports EU services received in A2 and domestic reverse charge received in B1", () => {
    const { xml, view, errors } = kh({
      expenses: [
        expense(1, {
          supplier: supplierWith("DE 123 456 789"),
          buckets: [bucket("reverse_charge", "0", "1000", "0")],
          selfAssessed: [bucket("reverse_charge", "21", "1000", "210")],
        }),
        expense(2, {
          supplier: supplierWith("CZ87654321"),
          buckets: [bucket("reverse_charge", "0", "40000", "0")],
          selfAssessed: [bucket("reverse_charge", "21", "40000", "8400")],
        }),
        expense(3, {
          // A saved Austrian Contact without a VAT ID.
          supplier: supplierWith(null, "AT"),
          supplierDocumentNumber: null,
          buckets: [bucket("reverse_charge", "0", "200", "0")],
          selfAssessed: [bucket("reverse_charge", "12", "200", "24")],
        }),
      ],
    });
    expect(errors).toEqual([]);
    expect(records(xml)("VetaA2")).toEqual([
      // No supplier number: c_evid_dd (optional in A2) stays out rather than an internal id.
      { dppd: "08.11.2026", zakl_dane2: "200.00", dan2: "24.00" },
      {
        vatid_dod: "123456789",
        k_stat: "DE",
        c_evid_dd: "FA-1",
        dppd: "08.11.2026",
        zakl_dane1: "1000.00",
        dan1: "210.00",
      },
    ]);
    expect(records(xml)("VetaB1")).toEqual([
      {
        dic_dod: "87654321",
        c_evid_dd: "FA-2",
        duzp: "08.11.2026",
        kod_pred_pl: "4",
        zakl_dane1: "40000.00",
        dan1: "8400.00",
      },
    ]);
    expect(records(xml)("VetaC")).toEqual([{ rez_pren23: "40000.00", celk_zd_a2: "1200.00" }]);
    expect(EffectArray.map(view.warnings, (w) => [w.code, w.subject])).toEqual([
      ["missing_supplier_document_number", expenseId(3)],
      ["reverse_charge_code_assumed", undefined],
    ]);
  });

  test("blocks a self-assessed Expense of unknown origin and B1/B2 rows without the supplier's number", () => {
    const { view, xml, errors } = kh({
      expenses: [
        expense(1, {
          supplier: supplierWith(null),
          buckets: [bucket("reverse_charge", "0", "100", "0")],
          selfAssessed: [bucket("reverse_charge", "21", "100", "21")],
        }),
        expense(2, {
          supplier: supplierWith("CZ87654321"),
          supplierDocumentNumber: null,
          buckets: [bucket("reverse_charge", "0", "40000", "0")],
          selfAssessed: [bucket("reverse_charge", "21", "40000", "8400")],
        }),
        expense(3, {
          supplier: supplierWith("CZ87654321"),
          supplierDocumentNumber: null,
          buckets: [bucket("standard", "21", "20000", "4200")],
        }),
      ],
    });
    expect(errors).toEqual([]);
    // The unknown supplier lands in neither A2 nor B1.
    expect(records(xml)("VetaA2")).toEqual([]);
    expect(EffectArray.map(view.warnings, (w) => [w.code, w.severity, w.subject])).toEqual([
      ["missing_supplier_document_number", "error", expenseId(2)],
      ["missing_supplier_document_number", "error", expenseId(3)],
      ["unknown_supplier_origin", "error", "FA-1"],
      ["reverse_charge_code_assumed", "warning", undefined],
    ]);
    expect(view.blocked).toBe(true);
  });

  test("names only an EU supplier's VAT ID in A2", () => {
    const { xml, errors } = kh({
      expenses: [
        expense(1, {
          supplier: supplierWith("US123456"),
          buckets: [bucket("reverse_charge", "0", "300", "0")],
          selfAssessed: [bucket("reverse_charge", "21", "300", "63")],
        }),
      ],
    });
    expect(errors).toEqual([]);
    expect(records(xml)("VetaA2")).toEqual([
      { c_evid_dd: "FA-1", dppd: "08.11.2026", zakl_dane1: "300.00", dan1: "63.00" },
    ]);
  });

  test("itemises claimed purchases over the limit in B2 and aggregates the rest in B3", () => {
    const result = kh({
      expenses: [
        expense(1, {
          buckets: [bucket("standard", "21", "20000", "4200")],
          deductiblePercent: 50,
        }),
        expense(2, { buckets: [bucket("standard", "21", "30000", "6300")] }),
        expense(3),
        expense(4, { buckets: [AT_LIMIT, bucket("reduced", "12", "0", "0")] }),
        expense(5, {
          supplier: supplierWith(null),
          buckets: [bucket("reduced", "12", "15000", "1800")],
        }),
      ],
    });
    expect(result.errors).toEqual([]);
    const { xml } = result;
    expect(records(xml)("VetaB2")).toEqual([
      {
        dic_dod: "87654321",
        c_evid_dd: "FA-1",
        dppd: "08.11.2026",
        pomer: "A",
        zdph_44: "N",
        zakl_dane1: "10000.00",
        dan1: "2100.00",
      },
      {
        dic_dod: "87654321",
        c_evid_dd: "FA-2",
        dppd: "08.11.2026",
        pomer: "N",
        zdph_44: "N",
        zakl_dane1: "30000.00",
        dan1: "6300.00",
      },
    ]);
    expect(records(xml)("VetaB3")).toEqual([
      { zakl_dane1: "8664.46", dan1: "1819.54", zakl_dane2: "15000.00", dan2: "1800.00" },
    ]);
    expect(records(xml)("VetaC")).toMatchObject([{ pln23: "48664.46", pln5: "15000.00" }]);
    expect(summaryOf(result.view)).toMatchObject({ kh_b2_rows: 2, kh_b3_base: "23664.46" });
    expect(EffectArray.map(result.view.warnings, (w) => [w.code, w.severity, w.subject])).toEqual([
      ["missing_counterparty_dic", "error", "FA-5"],
    ]);
  });

  test("leaves out input VAT that is not claimed", () => {
    const { xml, errors } = kh({ expenses: [expense(1, { deductiblePercent: 0 })] });
    expect(errors).toEqual([]);
    expect(vety(xml, "VetaB3")).toEqual([]);
    expect(vety(xml, "VetaC")).toEqual([]);
  });

  test("orders itemised rows by tax point, then number", () => {
    const large = [bucket("standard", "21", "10000", "2100")];
    const { xml, errors } = kh({
      documents: [
        document(3, { buckets: large, taxPoint: IsoDate.make("2026-11-20") }),
        document(2, { buckets: large, taxPoint: IsoDate.make("2026-11-02") }),
        document(1, { buckets: large, taxPoint: IsoDate.make("2026-11-20") }),
      ],
    });
    expect(errors).toEqual([]);
    expect(EffectArray.map(vety(xml, "VetaA4"), (r) => r.get("c_evid_dd"))).toEqual([
      "2026-0002",
      "2026-0001",
      "2026-0003",
    ]);
  });

  test("special characters survive escaping", () => {
    const name = `Novák & Syn "Dřevo" <s.r.o.>`;
    const number = `FA/2026 & "1"`;
    const { xml, errors } = kh({
      subjectType: "P",
      taxpayer: { ...TAXPAYER, name },
      documents: [document(1, { number, buckets: [bucket("standard", "21", "10000", "2100")] })],
    });
    expect(errors).toEqual([]);
    expect(xml).toContain("Novák &amp; Syn &quot;Dřevo&quot; &lt;s.r.o.&gt;");
    expect(vety(xml, "VetaP")[0]?.get("zkrobchjm")).toBe(name);
    expect(vety(xml, "VetaA4")[0]?.get("c_evid_dd")).toBe(number);
  });

  test("a quarterly statement names the quarter; an empty one has no sections", () => {
    const { xml, errors } = kh({ quarter: 4 });
    expect(errors).toEqual([]);
    expect(vety(xml, "VetaD")[0]?.get("ctvrt")).toBe("4");
    expect(vety(xml, "VetaD")[0]?.has("mesic")).toBe(false);
    expect(vety(xml, "VetaC")).toEqual([]);
  });
  test("section C reconciles with the VAT return for the same period", () => {
    const options = {
      documents: [
        document(1, { buckets: [bucket("standard", "21", "10000.40", "2100.08")] }),
        document(2, { counterparty: B2C, buckets: [bucket("reduced", "12", "500", "60")] }),
        document(3, { buckets: [bucket("reverse_charge", "0", "7000", "0")] }),
      ],
      expenses: [
        expense(1, { buckets: [bucket("standard", "21", "20000", "4200")] }),
        expense(2),
        expense(3, {
          supplier: supplierWith("CZ87654321"),
          buckets: [bucket("reverse_charge", "0", "40000", "0")],
          selfAssessed: [bucket("reverse_charge", "21", "40000", "8400")],
        }),
      ],
    };
    const control = kh(options);
    expect(control.errors).toEqual([]);
    const ret = vatExport({ form: "DPHDP3", ...options });
    expect(ret.errors).toEqual([]);
    const c = vety(control.xml, "VetaC")[0];
    const whole = (v: string | undefined) => String(Math.round(Number(v)));
    expect([
      c?.get("obrat23"),
      c?.get("pln23"),
      c?.get("rez_pren23"),
      c?.get("pln_rez_pren"),
    ]).toEqual(["10000.40", "20400.00", "40000.00", "7000.00"]);
    expect(whole(c?.get("obrat23"))).toBe(whole(vety(ret.xml, "Veta1")[0]?.get("obrat23")));
    expect(whole(c?.get("obrat5"))).toBe(whole(vety(ret.xml, "Veta1")[0]?.get("obrat5")));
    expect(whole(c?.get("pln23"))).toBe(whole(vety(ret.xml, "Veta4")[0]?.get("pln23")));
    expect(whole(c?.get("rez_pren23"))).toBe(whole(vety(ret.xml, "Veta1")[0]?.get("rez_pren23")));
    expect(whole(c?.get("pln_rez_pren"))).toBe(
      whole(vety(ret.xml, "Veta2")[0]?.get("pln_rez_pren")),
    );
  });
});
