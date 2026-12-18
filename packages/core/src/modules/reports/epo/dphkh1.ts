/**
 * DPHKH1, the control statement (Kontrolní hlášení). Amounts keep two decimals and carry the
 * full VAT on each document, not the deductible share. Sales and purchases over 10,000 CZK incl.
 * VAT with a Czech DIČ are itemised (A4, B2); the rest is aggregated (A5, B3).
 */
import type { TaxExportWarning } from "@kvitbit/domain/contract";
import * as EffectArray from "effect/Array";
import * as BigDecimal from "effect/BigDecimal";
import * as Order from "effect/Order";
import { czk } from "../compute";
import { triggerAttrs } from "./correction";
import {
  type EpoAmounts,
  type EpoParty,
  type EpoPurchase,
  type EpoSale,
  type EpoSupplier,
  total,
} from "./ledger";
import { amountLine, countLine, type Dphkh1Query, type EpoBuilder, type EpoContext } from "./model";
import { clip, czechDicNumber } from "./party";
import { periodAttrs } from "./period";
import {
  assessedAmounts,
  claimedAmounts,
  claimsInput,
  hasAmounts,
  hasOutput,
  hasSelfAssessed,
  purchaseIdentity,
  taxpayerRecord,
  unknownOrigins,
} from "./vatRows";
import { amount2, epoDate, nonZero, veta, type XmlAttr, type XmlElement } from "./xml";

/** §101c: documents above this CZK gross (incl. VAT) are itemised. */
const LIMIT = BigDecimal.fromBigInt(10_000n);

const overLimit = (row: { readonly limitGross: BigDecimal.BigDecimal }) =>
  BigDecimal.isGreaterThan(row.limitGross, LIMIT);

type Party = EpoParty | EpoSupplier;

const dicOf = (party: Party) => czechDicNumber(party.vatId);

interface Dated {
  readonly taxPoint: string;
  readonly label: string;
}

/** Records in tax-point order, then by document number. */
const byTaxPoint: Order.Order<Dated> = Order.combine(
  Order.mapInput(Order.String, (r: Dated) => r.taxPoint),
  Order.mapInput(Order.String, (r: Dated) => r.label),
);

/** `c_evid_dd` is at most 60 characters. */
const evidence = (label: string) => clip(label, 60) ?? label;

interface Lines {
  readonly standard: EpoAmounts;
  readonly reduced: EpoAmounts;
}

/** `zakl_dane1`/`dan1` (21 %) and `zakl_dane2`/`dan2` (12 %). */
const amountAttrs = (l: Lines): ReadonlyArray<XmlAttr> => [
  ["zakl_dane1", nonZero(l.standard.base, amount2)],
  ["dan1", nonZero(l.standard.vat, amount2)],
  ["zakl_dane2", nonZero(l.reduced.base, amount2)],
  ["dan2", nonZero(l.reduced.vat, amount2)],
];

/** B2/B3 amounts: what is claimed, in proportion under §75. */
const claimedLines = (p: EpoPurchase): Lines => ({
  standard: claimedAmounts(p.standard),
  reduced: claimedAmounts(p.reduced),
});

const selfAssessedLines = (p: EpoPurchase): Lines => ({
  standard: p.selfAssessedStandard,
  reduced: p.selfAssessedReduced,
});

const sumLines = (rows: ReadonlyArray<Lines>): Lines => ({
  standard: {
    base: total(rows, (r) => r.standard.base),
    vat: total(rows, (r) => r.standard.vat),
  },
  reduced: { base: total(rows, (r) => r.reduced.base), vat: total(rows, (r) => r.reduced.vat) },
});

const baseOf = (l: Lines) => BigDecimal.sum(l.standard.base, l.reduced.base);

/** A5 / B3: one aggregate record, left out when empty. */
const aggregate = (name: string, sum: Lines): ReadonlyArray<XmlElement> =>
  hasAmounts(sum.standard) || hasAmounts(sum.reduced) ? [veta(name, amountAttrs(sum))] : [];

/** §92a domestic reverse-charge supply subject codes (`kod_pred_pl`). */
type Section92aCode =
  | "1"
  | "1a"
  | "2"
  | "3"
  | "4"
  | "5"
  | "6"
  | "11"
  | "12"
  | "13"
  | "14"
  | "15"
  | "16"
  | "17"
  | "18"
  | "19"
  | "20"
  | "21";

interface Section92aSubject {
  readonly code: Section92aCode;
  readonly assumed: boolean;
}

/** Until document/expense lines carry a §92a code, A1/B1 default to code 4 (construction work). */
const DEFAULT_SECTION_92A: Section92aSubject = { code: "4", assumed: true };

const a1 = (s: EpoSale, dic: string, section92a: Section92aSubject) =>
  veta("VetaA1", [
    ["dic_odb", dic],
    ["c_evid_dd", evidence(s.label)],
    ["duzp", epoDate(s.taxPoint)],
    ["kod_pred_pl", section92a.code],
    ["zakl_dane1", amount2(s.reverseCharge)],
  ]);

/** The supplier's VAT ID only for an EU supplier; no internal id stands in for its number. */
const a2 = (p: EpoPurchase) => {
  const euId = p.supplier.origin === "eu" ? p.supplier.vatId : null;
  return veta("VetaA2", [
    ["vatid_dod", clip(euId?.number, 12)],
    ["k_stat", euId?.country],
    ["c_evid_dd", clip(p.supplierDocumentNumber, 60)],
    ["dppd", epoDate(p.taxPoint)],
    ...amountAttrs(selfAssessedLines(p)),
  ]);
};

const a4 = (s: EpoSale, dic: string) =>
  veta("VetaA4", [
    ["dic_odb", dic],
    ["c_evid_dd", evidence(s.label)],
    ["dppd", epoDate(s.taxPoint)],
    ["kod_rezim_pl", "0"],
    ["zdph_44", "N"],
    ...amountAttrs(s),
  ]);

const b1 = (p: EpoPurchase, dic: string, section92a: Section92aSubject) =>
  veta("VetaB1", [
    ["dic_dod", dic],
    ["c_evid_dd", evidence(p.label)],
    ["duzp", epoDate(p.taxPoint)],
    ["kod_pred_pl", section92a.code],
    ...amountAttrs(selfAssessedLines(p)),
  ]);

const b2 = (p: EpoPurchase, dic: string) =>
  veta("VetaB2", [
    ["dic_dod", dic],
    ["c_evid_dd", evidence(p.label)],
    ["dppd", epoDate(p.taxPoint)],
    ["pomer", p.proportional ? "A" : "N"],
    ["zdph_44", "N"],
    ...amountAttrs(claimedLines(p)),
  ]);

const missingDic = (
  row: { readonly label: string; readonly limitGross: BigDecimal.BigDecimal },
  severity: TaxExportWarning["severity"],
): TaxExportWarning => ({
  code: "missing_counterparty_dic",
  severity,
  subject: row.label,
  amount: czk(row.limitGross),
});

interface WithDic<A> {
  readonly row: A;
  readonly dic: string;
}

interface Section92aRow<A> extends WithDic<A> {
  readonly section92a: Section92aSubject;
}

const withDefaultSection92a = <A>(
  items: ReadonlyArray<WithDic<A>>,
): ReadonlyArray<Section92aRow<A>> =>
  EffectArray.map(items, (item) => ({ ...item, section92a: DEFAULT_SECTION_92A }));

/** Rows whose counterparty has a Czech DIČ (`kept`), and the rest (`missing`). */
const splitByDic = <A>(rows: ReadonlyArray<A>, party: (row: A) => Party) => ({
  kept: EffectArray.flatMap(rows, (row): ReadonlyArray<WithDic<A>> => {
    const dic = dicOf(party(row));
    return dic === null ? [] : [{ row, dic }];
  }),
  missing: EffectArray.filter(rows, (row) => dicOf(party(row)) === null),
});

const rowsOf = <A>(items: ReadonlyArray<WithDic<A>>): ReadonlyArray<A> =>
  EffectArray.map(items, (w) => w.row);

const domesticOnly = <A>(rows: ReadonlyArray<A>, party: (row: A) => Party) =>
  EffectArray.filter(rows, (row) => party(row).origin === "domestic");

const buyer = (s: EpoSale) => s.buyer;
const supplier = (p: EpoPurchase) => p.supplier;

/** Itemised when over the limit with a Czech DIČ; the rest is aggregated. */
const itemisedOrNot = (row: { readonly limitGross: BigDecimal.BigDecimal }, party: Party) =>
  overLimit(row) && dicOf(party) !== null;

/** A1 (§92a issued), A4 and A5 with their DIČ warnings. */
const salesPlan = (sales: ReadonlyArray<EpoSale>) => {
  const reverseCharge = EffectArray.filter(
    sales,
    (s) => !BigDecimal.isZero(s.reverseCharge) && s.buyer.origin === "domestic",
  );
  const a1Rows = splitByDic(reverseCharge, buyer);
  const taxed = EffectArray.filter(sales, hasOutput);
  const large = splitByDic(EffectArray.filter(taxed, overLimit), buyer);
  return {
    a1: withDefaultSection92a(a1Rows.kept),
    a4: large.kept,
    a5: EffectArray.filter(taxed, (s) => !itemisedOrNot(s, s.buyer)),
    warnings: [
      ...EffectArray.map(a1Rows.missing, (s) => missingDic(s, "error")),
      ...EffectArray.map(domesticOnly(large.missing, buyer), (s) => missingDic(s, "warning")),
    ],
  };
};

/**
 * B1 and B2 need the supplier's own number (metodika 2024: no internal number stands in);
 * A2 may leave `c_evid_dd` blank.
 */
const missingNumber =
  (severity: TaxExportWarning["severity"]) =>
  (p: EpoPurchase): ReadonlyArray<TaxExportWarning> =>
    p.supplierDocumentNumber === null
      ? [{ code: "missing_supplier_document_number", severity, subject: p.label }]
      : [];

const fromAbroad = (p: EpoPurchase) =>
  p.supplier.origin === "eu" || p.supplier.origin === "third_country";

/** A2 (received from abroad), B1 (§92a received), B2 and B3 with their warnings. */
const purchasesPlan = (purchases: ReadonlyArray<EpoPurchase>) => {
  const selfAssessed = EffectArray.filter(purchases, hasSelfAssessed);
  const a2Rows = EffectArray.filter(selfAssessed, fromAbroad);
  const b1Rows = splitByDic(domesticOnly(selfAssessed, supplier), supplier);
  const claimed = EffectArray.filter(purchases, claimsInput);
  const large = splitByDic(EffectArray.filter(claimed, overLimit), supplier);
  return {
    a2: a2Rows,
    b1: withDefaultSection92a(b1Rows.kept),
    b2: large.kept,
    b3: EffectArray.filter(claimed, (p) => !itemisedOrNot(p, p.supplier)),
    warnings: [
      ...EffectArray.flatMap(a2Rows, missingNumber("warning")),
      ...EffectArray.flatMap(
        [...rowsOf(b1Rows.kept), ...rowsOf(large.kept)],
        missingNumber("error"),
      ),
      ...unknownOrigins(selfAssessed),
      ...EffectArray.map(b1Rows.missing, (p) => missingDic(p, "error")),
      // B3 holds only documents up to the limit: a larger claim needs the supplier's DIČ.
      ...EffectArray.map(large.missing, (p) => missingDic(p, "error")),
    ],
  };
};

type SalesPlan = ReturnType<typeof salesPlan>;
type PurchasesPlan = ReturnType<typeof purchasesPlan>;

/** VetaC: the control totals of sections A and B. */
const controlRecord = (sales: SalesPlan, purchases: PurchasesPlan): ReadonlyArray<XmlElement> => {
  const output = sumLines([...rowsOf(sales.a4), ...sales.a5]);
  const input = sumLines(EffectArray.map([...rowsOf(purchases.b2), ...purchases.b3], claimedLines));
  const domesticReverse = sumLines(EffectArray.map(rowsOf(purchases.b1), selfAssessedLines));
  const rows: ReadonlyArray<readonly [string, BigDecimal.BigDecimal]> = [
    ["obrat23", output.standard.base],
    ["obrat5", output.reduced.base],
    ["pln23", input.standard.base],
    ["pln5", input.reduced.base],
    ["pln_rez_pren", total(rowsOf(sales.a1), (s) => s.reverseCharge)],
    ["rez_pren23", domesticReverse.standard.base],
    ["rez_pren5", domesticReverse.reduced.base],
    ["celk_zd_a2", total(purchases.a2, (p) => baseOf(selfAssessedLines(p)))],
  ];
  return EffectArray.every(rows, ([, value]) => BigDecimal.isZero(value))
    ? []
    : [
        veta(
          "VetaC",
          EffectArray.map(rows, ([name, value]) => [name, nonZero(value, amount2)]),
        ),
      ];
};

const header = (ctx: EpoContext<Dphkh1Query>): XmlElement =>
  veta("VetaD", [
    ["dokument", "KH1"],
    ["k_uladis", "DPH"],
    ["khdph_forma", ctx.query.filingType],
    ...periodAttrs(ctx.query.period),
    ["d_poddp", epoDate(ctx.filedOn)],
    ...triggerAttrs(ctx),
  ]);

const records = (sales: SalesPlan, purchases: PurchasesPlan): ReadonlyArray<XmlElement> => [
  ...EffectArray.map(sales.a1, (w) => a1(w.row, w.dic, w.section92a)),
  ...EffectArray.map(purchases.a2, a2),
  ...EffectArray.map(sales.a4, (w) => a4(w.row, w.dic)),
  ...aggregate("VetaA5", sumLines(sales.a5)),
  ...EffectArray.map(purchases.b1, (w) => b1(w.row, w.dic, w.section92a)),
  ...EffectArray.map(purchases.b2, (w) => b2(w.row, w.dic)),
  ...aggregate("VetaB3", sumLines(EffectArray.map(purchases.b3, claimedLines))),
  ...controlRecord(sales, purchases),
];

const summaryOf = (sales: SalesPlan, purchases: PurchasesPlan) => [
  countLine("kh_a1_rows", sales.a1.length),
  countLine("kh_a2_rows", purchases.a2.length),
  countLine("kh_a4_rows", sales.a4.length),
  amountLine("kh_a5_base", baseOf(sumLines(sales.a5))),
  countLine("kh_b1_rows", purchases.b1.length),
  countLine("kh_b2_rows", purchases.b2.length),
  amountLine("kh_b3_base", baseOf(sumLines(EffectArray.map(purchases.b3, claimedLines)))),
];

/** One reminder when any A1/B1 record carries an assumed §92a subject code. */
const codeAssumed = (
  sales: SalesPlan,
  purchases: PurchasesPlan,
): ReadonlyArray<TaxExportWarning> =>
  EffectArray.some([...sales.a1, ...purchases.b1], (w) => w.section92a.assumed)
    ? [{ code: "reverse_charge_code_assumed", severity: "warning" }]
    : [];

export const dphkh1: EpoBuilder<"DPHKH1"> = (ctx) => {
  const sales = salesPlan(EffectArray.sort(ctx.sales, byTaxPoint));
  const purchases = purchasesPlan(EffectArray.sort(ctx.purchases, byTaxPoint));
  return {
    form: "DPHKH1",
    vety: [header(ctx), taxpayerRecord(ctx), ...records(sales, purchases)],
    ...(ctx.includePurchaseDetails === true && {
      dphkh1A2: EffectArray.map(purchases.a2, (p, index) => ({
        ...purchaseIdentity(p),
        entry: index + 1,
        standard: assessedAmounts(p.selfAssessedStandard),
        reduced: assessedAmounts(p.selfAssessedReduced),
      })),
    }),
    summary: summaryOf(sales, purchases),
    warnings: [...sales.warnings, ...purchases.warnings, ...codeAssumed(sales, purchases)],
  };
};
