import { describe, expect, it as test } from "bun:test";
import * as EffectArray from "effect/Array";
import { bucket, docId, document, expense } from "../fixtures";
import { single, summaryOf, type VatExportOptions, vatExport } from "./vatExport";
import { vety } from "./xsd";

const dp3 = (options: Omit<VatExportOptions<"DPHDP3">, "form">) =>
  vatExport({ form: "DPHDP3", ...options });

/** The record's attributes, or an empty map when the record is absent. */
const record = (xml: string, name: string): ReadonlyMap<string, string> =>
  vety(xml, name)[0] ?? new Map();

const euSupplier = (dic: string) => ({
  contactId: null,
  name: "Supplier GmbH",
  dic,
  country: null,
});

describe("DPHDP3 VAT return", () => {
  test("reports 21 % and 12 % output against domestic input", () => {
    const { xml, view, errors } = dp3({
      documents: [document(1), document(2, { buckets: [bucket("reduced", "12", "500", "60")] })],
      expenses: [expense(1)],
    });
    expect(errors).toEqual([]);
    const d1 = record(xml, "VetaD");
    expect(d1.get("dokument")).toBe("DP3");
    expect(d1.get("k_uladis")).toBe("DPH");
    expect(d1.get("dapdph_forma")).toBe("B");
    expect(d1.get("typ_platce")).toBe("P");
    expect(d1.get("rok")).toBe("2026");
    expect(d1.get("mesic")).toBe("11");
    expect(d1.has("ctvrt")).toBe(false);
    expect(d1.get("d_poddp")).toBe("08.12.2026");
    expect(d1.get("trans")).toBe("A");
    expect(record(xml, "VetaP").get("dic")).toBe("7501011234");
    expect(single(xml)("Veta1")).toEqual({
      obrat23: "1000",
      dan23: "210",
      obrat5: "500",
      dan5: "60",
    });
    expect(vety(xml, "Veta2")).toEqual([]);
    expect(single(xml)("Veta4")).toEqual({
      pln23: "400",
      odp_tuz23_nar: "84",
      odp_sum_nar: "84",
    });
    expect(single(xml)("Veta6")).toEqual({
      dan_zocelk: "270",
      odp_zocelk: "84",
      dano_da: "186",
    });
    expect(summaryOf(view)).toEqual({
      output_vat: "270",
      input_vat: "84",
      vat_payable: "186",
      excess_deduction: "0",
    });
    expect(view.warnings).toEqual([]);
  });

  test("a credit note reduces output", () => {
    const { xml, errors } = dp3({
      documents: [
        document(1, { buckets: [bucket("standard", "21", "10000", "2100")] }),
        document(2, {
          kind: "credit_note",
          corrects: { id: docId(1), number: "2026-0001" },
          buckets: [bucket("standard", "21", "-2000", "-420")],
        }),
      ],
    });
    expect(errors).toEqual([]);
    expect(record(xml, "Veta1").get("obrat23")).toBe("8000");
    expect(record(xml, "Veta1").get("dan23")).toBe("1680");
    expect(record(xml, "Veta6").get("dano_da")).toBe("1680");
  });

  test("a final invoice reports only what its advances did not tax", () => {
    const { xml, errors } = dp3({
      documents: [
        document(3, {
          finalInvoice: true,
          buckets: [bucket("standard", "21", "10000", "2100")],
          advanceDeductions: [bucket("standard", "21", "4000", "840")],
        }),
      ],
    });
    expect(errors).toEqual([]);
    expect(record(xml, "Veta1").get("obrat23")).toBe("6000");
    expect(record(xml, "Veta1").get("dan23")).toBe("1260");
  });

  test("self-assessed purchases land on ř.3, 5, 10 and 12 by supplier and kind", () => {
    const { xml, view, errors } = dp3({
      expenses: [
        expense(1, {
          supplier: euSupplier("CZ87654321"),
          buckets: [bucket("reverse_charge", "0", "50000", "0")],
          selfAssessed: [bucket("reverse_charge", "21", "50000", "10500")],
        }),
        expense(2, {
          supplier: euSupplier("DE123456789"),
          buckets: [bucket("reverse_charge", "0", "1000", "0")],
          selfAssessed: [bucket("reverse_charge", "21", "1000", "210")],
        }),
        expense(3, {
          supplier: euSupplier("DE999999999"),
          buckets: [bucket("exempt_intra_eu_goods", "0", "2000", "0")],
          selfAssessed: [bucket("exempt_intra_eu_goods", "21", "2000", "420")],
        }),
        expense(4, {
          supplier: euSupplier("US123456"),
          buckets: [bucket("reverse_charge", "0", "300", "0")],
          selfAssessed: [bucket("reverse_charge", "12", "300", "36")],
        }),
      ],
    });
    expect(errors).toEqual([]);
    expect(single(xml)("Veta1")).toEqual({
      p_zb23: "2000",
      dan_pzb23: "420",
      p_sl23_e: "1000",
      dan_psl23_e: "210",
      rez_pren23: "50000",
      dan_rpren23: "10500",
      p_sl5_z: "300",
      dan_psl5_z: "36",
    });
    expect(single(xml)("Veta4")).toEqual({
      nar_zdp23: "53000",
      nar_zdp5: "300",
      od_zdp23: "11130",
      od_zdp5: "36",
      odp_sum_nar: "11166",
    });
    expect(view.dphdp3Rows).toContainEqual({
      row: 5,
      record: "Veta1",
      column: "tax",
      attribute: "dan_psl23_e",
      valueCzk: "210",
    });
    // Self-assessed tax is due and deducted in the same return.
    expect(single(xml)("Veta6")).toEqual({
      dan_zocelk: "11166",
      odp_zocelk: "11166",
    });
  });

  test("a self-assessed Expense of unknown origin lands on no row and blocks", () => {
    const { xml, view, errors } = dp3({
      expenses: [
        expense(1, {
          supplier: null,
          buckets: [bucket("reverse_charge", "0", "1000", "0")],
          selfAssessed: [bucket("reverse_charge", "21", "1000", "210")],
        }),
      ],
    });
    expect(errors).toEqual([]);
    expect(single(xml)("Veta1")).toEqual({});
    expect(single(xml)("Veta4")).toEqual({});
    expect(view.warnings).toEqual([
      { code: "unknown_supplier_origin", severity: "error", subject: "FA-1" },
    ]);
    expect(view.blocked).toBe(true);
  });

  test("supplies without Czech output tax go to Veta2 by buyer", () => {
    const eu = { dic: "DE123456789", ico: null, country: "DE" };
    const { xml, errors } = dp3({
      documents: [
        document(1, {
          counterparty: eu,
          buckets: [bucket("exempt_intra_eu_goods", "0", "30000", "0")],
        }),
        document(2, { counterparty: eu, buckets: [bucket("reverse_charge", "0", "20000", "0")] }),
        document(3, { buckets: [bucket("reverse_charge", "0", "7000", "0")] }),
        document(4, {
          counterparty: { dic: null, ico: null, country: "US" },
          buckets: [bucket("outside_scope", "0", "4000", "0")],
        }),
        document(5, {
          counterparty: { dic: null, ico: null, country: "CH" },
          buckets: [bucket("reverse_charge", "0", "1000", "0")],
        }),
        // Outside the scope at home is no supply taxed abroad: not on ř.26.
        document(6, { buckets: [bucket("outside_scope", "0", "999", "0")] }),
      ],
    });
    expect(errors).toEqual([]);
    expect(single(xml)("Veta2")).toEqual({
      dod_zb: "30000",
      pln_sluzby: "20000",
      pln_rez_pren: "7000",
      pln_ost: "5000",
    });
    expect(vety(xml, "Veta1")).toEqual([]);
    expect(vety(xml, "Veta6")).toEqual([]);
    expect(record(xml, "VetaD").get("trans")).toBe("A");
  });

  test("claims the deductible share of partly private input", () => {
    const { xml, errors } = dp3({
      expenses: [
        expense(1, { buckets: [bucket("standard", "21", "1000", "210")], deductiblePercent: 50 }),
      ],
    });
    expect(errors).toEqual([]);
    // §75: the proportional base goes with the deductible share.
    expect(single(xml)("Veta4")).toEqual({
      pln23: "500",
      odp_tuz23_nar: "105",
      odp_sum_nar: "105",
    });
  });

  test("an identified person reports self-assessed tax without a deduction", () => {
    const { xml, view, errors } = dp3({
      regime: "identified_person",
      expenses: [
        expense(1, {
          supplier: euSupplier("DE123456789"),
          buckets: [bucket("reverse_charge", "0", "1000", "0")],
          selfAssessed: [bucket("reverse_charge", "21", "1000", "210")],
        }),
      ],
    });
    expect(errors).toEqual([]);
    expect(record(xml, "VetaD").get("typ_platce")).toBe("I");
    expect(vety(xml, "Veta4")).toEqual([]);
    expect(single(xml)("Veta6")).toEqual({
      dan_zocelk: "210",
      dano_da: "210",
    });
    expect(view.warnings).toEqual([]);
  });

  test("an excess deduction goes to ř.65", () => {
    const { xml, view, errors } = dp3({
      documents: [document(1)],
      expenses: [expense(1, { buckets: [bucket("standard", "21", "5000", "1050")] })],
    });
    expect(errors).toEqual([]);
    expect(single(xml)("Veta6")).toEqual({
      dan_zocelk: "210",
      odp_zocelk: "1050",
      dano_no: "840",
    });
    expect(summaryOf(view)).toMatchObject({ vat_payable: "0", excess_deduction: "840" });
  });

  test("a quarterly return names the quarter", () => {
    const { xml, errors } = dp3({ quarter: 4, documents: [document(1)] });
    expect(errors).toEqual([]);
    const header = record(xml, "VetaD");
    expect(header.get("ctvrt")).toBe("4");
    expect(header.has("mesic")).toBe(false);
    expect(record(xml, "Veta1").get("obrat23")).toBe("1000");
  });

  test("rounds each row half away from zero before adding the totals", () => {
    const { xml, view, errors } = dp3({
      documents: [
        document(1, { buckets: [bucket("standard", "21", "2.38", "0.50")] }),
        document(2, { buckets: [bucket("reduced", "12", "4.17", "0.50")] }),
      ],
    });
    expect(errors).toEqual([]);
    expect(single(xml)("Veta1")).toEqual({
      obrat23: "2",
      dan23: "1",
      obrat5: "4",
      dan5: "1",
    });
    expect(EffectArray.map(view.dphdp3Rows ?? [], (f) => [f.row, f.valueCzk])).toEqual([
      [1, "2"],
      [1, "1"],
      [2, "4"],
      [2, "1"],
      [62, "2"],
      [64, "2"],
    ]);
    // 0.50 + 0.50 is 1.00 unrounded; the rounded rows add to 2.
    expect(record(xml, "Veta6").get("dan_zocelk")).toBe("2");
  });

  test("an empty period still conforms", () => {
    const { xml, view, errors } = dp3({});
    expect(errors).toEqual([]);
    expect(vety(xml, "Veta1")).toEqual([]);
    expect(vety(xml, "Veta6")).toEqual([]);
    expect(view.dphdp3Rows).toEqual([]);
    expect(record(xml, "VetaD").get("trans")).toBe("N");
    expect(EffectArray.map(view.warnings, (w) => w.code)).toEqual(["no_activity"]);
  });
});
