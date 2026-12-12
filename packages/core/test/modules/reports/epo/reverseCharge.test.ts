import { expect, test } from "bun:test";
import { computeFigures, type ExpenseRow } from "../../../../src/modules/expenses/model";
import { vatSummary } from "../../../../src/modules/reports/compute";
import { bucket, d, expense, s } from "../fixtures";
import { single, summaryOf, vatExport } from "./vatExport";

const storedExpense = (
  purchase: ReturnType<typeof expense>,
  total: string,
  vatLines: ExpenseRow["vatLines"],
) => {
  const figures = computeFigures(
    {
      ...purchase,
      supplier: null,
      status: "complete",
      paid: d("0"),
      payments: 0,
      revision: 1,
      taxableSupplyOn: null,
      dueOn: null,
      total: d(total),
      note: null,
      figures: null,
      removedAt: null,
      createdAt: purchase.issuedOn,
      updatedAt: purchase.issuedOn,
      vatLines,
    },
    null,
  );
  return { ...purchase, ...figures };
};

test("November US subscription reconciles the stored Expense with the VAT summary and both forms", () => {
  const purchase = expense(1, {
    supplier: { contactId: null, name: "Subscription", dic: null, country: "US" },
    deductiblePercent: 50,
  });
  const expenses = [
    storedExpense(purchase, "380", [
      { treatment: "reverse_charge", base: d("380"), vat: d("0"), selfAssessed: null },
    ]),
  ];
  const dp = vatExport({ form: "DPHDP3", expenses });
  const kh = vatExport({ form: "DPHKH1", expenses });
  const { totals } = vatSummary(
    [],
    expenses,
    [{ effectiveFrom: purchase.taxPoint, regime: "vat_payer" }],
    dp.view.period,
  );
  expect([s(totals.output), s(totals.input), s(totals.payable)]).toEqual(["79.8", "39.9", "39.9"]);
  expect([...dp.errors, ...kh.errors, ...dp.view.warnings, ...kh.view.warnings]).toEqual([]);
  expect(single(dp.xml)("Veta1")).toEqual({ p_sl23_z: "380", dan_psl23_z: "80" });
  expect(single(dp.xml)("Veta4")).toEqual({ nar_zdp23: "190", od_zdp23: "40", odp_sum_nar: "40" });
  expect(single(dp.xml)("Veta6")).toEqual({ dan_zocelk: "80", odp_zocelk: "40", dano_da: "40" });
  expect(summaryOf(dp.view)).toEqual({
    output_vat: "80",
    input_vat: "40",
    vat_payable: "40",
    excess_deduction: "0",
  });
  expect(single(kh.xml)("VetaA2")).toEqual({
    c_evid_dd: "FA-1",
    dppd: "08.11.2026",
    zakl_dane1: "380.00",
    dan1: "79.80",
  });
  expect(single(kh.xml)("VetaC")).toEqual({ celk_zd_a2: "380.00" });
  expect(summaryOf(kh.view)).toMatchObject({
    kh_a2_rows: 1,
    kh_b1_rows: 0,
    kh_b2_rows: 0,
    kh_b3_base: "0",
  });
});

test("EU services and goods on one document have separate return rows and one A.2 record", () => {
  const expenses = [
    expense(1, {
      supplier: { contactId: null, name: "Cloud", dic: "DE123456789", country: "DE" },
      deductiblePercent: 50,
      buckets: [
        bucket("reverse_charge", "0", "300", "0"),
        bucket("exempt_intra_eu_goods", "0", "100", "0"),
      ],
      selfAssessed: [
        bucket("reverse_charge", "21", "100", "21"),
        bucket("reverse_charge", "12", "200", "24"),
        bucket("exempt_intra_eu_goods", "21", "100", "21"),
      ],
    }),
  ];
  const dp = vatExport({ form: "DPHDP3", expenses });
  const kh = vatExport({ form: "DPHKH1", expenses });
  expect(single(dp.xml)("Veta1")).toEqual({
    p_sl23_e: "100",
    dan_psl23_e: "21",
    p_sl5_e: "200",
    dan_psl5_e: "24",
    p_zb23: "100",
    dan_pzb23: "21",
  });
  expect(single(dp.xml)("Veta4")).toEqual({
    nar_zdp23: "100",
    od_zdp23: "21",
    nar_zdp5: "100",
    od_zdp5: "12",
    odp_sum_nar: "33",
  });
  expect(summaryOf(kh.view)).toMatchObject({ kh_a2_rows: 1 });
  expect(single(kh.xml)("VetaA2")).toMatchObject({
    k_stat: "DE",
    vatid_dod: "123456789",
    zakl_dane1: "200.00",
    dan1: "42.00",
    zakl_dane2: "200.00",
    dan2: "24.00",
  });
});

test("the partial base uses the saved percentage even when the deduction rounds up", () => {
  const expenses = [
    expense(1, {
      supplier: { contactId: null, name: "Cloud", dic: null, country: "US" },
      deductiblePercent: 50,
      buckets: [bucket("reverse_charge", "0", "100.98", "0")],
      selfAssessed: [bucket("reverse_charge", "21", "100.98", "21.21")],
    }),
  ];
  const dp = vatExport({ form: "DPHDP3", expenses });
  expect(single(dp.xml)("Veta4")).toEqual({ nar_zdp23: "50", od_zdp23: "11", odp_sum_nar: "11" });
});

test("offsetting EU services and goods remain separate before row rounding", () => {
  const supplier = { contactId: null, name: "Supplier", dic: "DE123456789", country: "DE" };
  const expenses = [
    storedExpense(expense(1, { supplier }), "50", [
      { treatment: "reverse_charge", base: d("102"), vat: d("0"), selfAssessed: null },
      { treatment: "exempt_intra_eu_goods", base: d("-102"), vat: d("0"), selfAssessed: null },
      { treatment: "outside_scope", base: d("50"), vat: d("0"), selfAssessed: null },
    ]),
    storedExpense(expense(2, { supplier }), "2", [
      { treatment: "reverse_charge", base: d("2"), vat: d("0"), selfAssessed: null },
    ]),
  ];
  const dp = vatExport({ form: "DPHDP3", expenses });
  expect(dp.errors).toEqual([]);
  expect(single(dp.xml)("Veta1")).toEqual({
    p_zb23: "-102",
    dan_pzb23: "-21",
    p_sl23_e: "104",
    dan_psl23_e: "22",
  });
  expect(summaryOf(dp.view)).toMatchObject({ output_vat: "1" });
});

test("Northern Ireland's XI prefix applies to goods only", () => {
  const supplier = { contactId: null, name: "Supplier", dic: "XI123456789", country: "GB" };
  const expenses = [
    storedExpense(expense(1, { supplier }), "600", [
      { treatment: "reverse_charge", base: d("100"), vat: d("0"), selfAssessed: null },
      { treatment: "reverse_charge", base: d("200"), vat: d("0"), selfAssessed: "reduced" },
      { treatment: "exempt_intra_eu_goods", base: d("300"), vat: d("0"), selfAssessed: null },
    ]),
  ];
  const dp = vatExport({ form: "DPHDP3", expenses });
  expect(dp.errors).toEqual([]);
  expect(single(dp.xml)("Veta1")).toEqual({
    p_zb23: "300",
    dan_pzb23: "63",
    p_sl23_z: "100",
    dan_psl23_z: "21",
    p_sl5_z: "200",
    dan_psl5_z: "24",
  });
});
