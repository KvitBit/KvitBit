/**
 * DPHDP3, the VAT return (Přiznání k DPH). Every row is rounded half away from zero to whole CZK
 * before the totals (ř.46, ř.62-65) add the rounded rows; zero rows stay out of the file and a
 * record (`Veta*`) whose rows are all zero is left out.
 */
import type { TaxRegime } from "@kvitbit/domain/contract";
import * as EffectArray from "effect/Array";
import * as BigDecimal from "effect/BigDecimal";
import { sumAll, ZERO } from "../../../engines/decimal";
import { isCorrective, triggerAttrs } from "./correction";
import { differenceReturn } from "./dphdp3Difference";
import { CHANNEL_ROWS, previewRows } from "./dphdp3Preview";
import { amountOf, type Pair, type ReturnRows, type Row, record, row } from "./dphdp3Rows";
import { type Assessment, type EpoPurchase, type EpoSale, total } from "./ledger";
import { amountLine, type EpoBuilder, type EpoContext } from "./model";
import type { Origin } from "./party";
import { periodAttrs } from "./period";
import {
  assessedAmounts,
  claimedAmounts,
  claimsInput,
  claimsSelfAssessed,
  hasAmounts,
  purchaseIdentity,
  taxpayerRecord,
  unknownOrigins,
} from "./vatRows";
import { epoDate, veta, type XmlElement } from "./xml";

const PLATCE: Readonly<Record<TaxRegime, string>> = {
  vat_payer: "P",
  identified_person: "I",
  non_vat_payer: "N",
};

/** Self-assessed purchases by the Veta1 rows they land on. */
type Channel = (typeof CHANNEL_ROWS)[number][0];

/** Null for a supplier of unknown state: it lands on no row and blocks the export. */
const channelOf = (p: EpoPurchase, line: Assessment): Channel | null => {
  const { origin } = p.supplier;
  if (origin === "unknown") return null;
  if (origin !== "eu") return origin;
  if (line.goods) return "eu_goods";
  return p.supplier.vatId?.country === "XI" ? "third_country" : "eu_services";
};

const purchaseContribution = (
  p: EpoPurchase,
  channel: Channel,
  reduced: boolean,
  rowNumber: number,
) => {
  const hits = EffectArray.filter(
    p.assessments,
    (line) => line.reduced === reduced && channelOf(p, line) === channel,
  );
  if (hits.length === 0) return [];
  const amounts = {
    base: total(hits, (line) => line.base),
    vat: total(hits, (line) => line.vat),
  };
  return hasAmounts(amounts)
    ? [{ ...purchaseIdentity(p), row: rowNumber, ...assessedAmounts(amounts) }]
    : [];
};

const purchaseRows = (purchases: ReadonlyArray<EpoPurchase>) => {
  const assessed = EffectArray.filter(purchases, (p) => p.assessments.length > 0);
  return EffectArray.flatMap(CHANNEL_ROWS, ([channel, firstRow]) => [
    ...EffectArray.flatMap(assessed, (p) => purchaseContribution(p, channel, false, firstRow)),
    ...EffectArray.flatMap(assessed, (p) => purchaseContribution(p, channel, true, firstRow + 1)),
  ]);
};

const channelPairs = (
  purchases: ReadonlyArray<EpoPurchase>,
  [channel, , base23, tax23, base5, tax5]: (typeof CHANNEL_ROWS)[number],
): ReadonlyArray<Pair> => {
  const hits = EffectArray.flatMap(purchases, (p) =>
    EffectArray.filter(p.assessments, (line) => channelOf(p, line) === channel),
  );
  const standard = EffectArray.filter(hits, (line) => !line.reduced);
  const reduced = EffectArray.filter(hits, (line) => line.reduced);
  return [
    [
      row(
        base23,
        total(standard, (line) => line.base),
      ),
      row(
        tax23,
        total(standard, (line) => line.vat),
      ),
    ],
    [
      row(
        base5,
        total(reduced, (line) => line.base),
      ),
      row(
        tax5,
        total(reduced, (line) => line.vat),
      ),
    ],
  ];
};

/** Veta1 rows ř.1-13 as base/tax pairs. */
const outputPairs = (ctx: EpoContext): ReadonlyArray<Pair> => [
  [
    row(
      "obrat23",
      total(ctx.sales, (s) => s.standard.base),
    ),
    row(
      "dan23",
      total(ctx.sales, (s) => s.standard.vat),
    ),
  ],
  [
    row(
      "obrat5",
      total(ctx.sales, (s) => s.reduced.base),
    ),
    row(
      "dan5",
      total(ctx.sales, (s) => s.reduced.vat),
    ),
  ],
  ...EffectArray.flatMap(CHANNEL_ROWS, (c) => channelPairs(ctx.purchases, c)),
];

const reverseChargeTo = (sales: ReadonlyArray<EpoSale>, origin: Origin) =>
  total(
    EffectArray.filter(sales, (s) => s.buyer.origin === origin),
    (s) => s.reverseCharge,
  );

/** Veta2: supplies without output tax, ř.20, 21, 25 and 26 (supplies taxed abroad). */
const exemptRows = (sales: ReadonlyArray<EpoSale>): ReadonlyArray<Row> => [
  row(
    "dod_zb",
    total(sales, (s) => s.euGoods),
  ),
  row("pln_sluzby", reverseChargeTo(sales, "eu")),
  row("pln_rez_pren", reverseChargeTo(sales, "domestic")),
  row(
    "pln_ost",
    BigDecimal.sum(
      total(
        EffectArray.filter(sales, (s) => s.buyer.origin !== "domestic"),
        (s) => s.outsideScope,
      ),
      reverseChargeTo(sales, "third_country"),
    ),
  ),
];

/** Veta4 rows ř.40/41 and ř.43/44 (deduction in full, §75 in proportion) and ř.46, their sum. */
const deductionRows = (purchases: ReadonlyArray<EpoPurchase>) => {
  const domestic = EffectArray.filter(purchases, claimsInput);
  const selfAssessed = EffectArray.filter(
    purchases,
    (p) => claimsSelfAssessed(p) && p.supplier.origin !== "unknown",
  );
  const deductions = [
    row(
      "odp_tuz23_nar",
      total(domestic, (p) => p.standard.deductible),
    ),
    row(
      "odp_tuz5_nar",
      total(domestic, (p) => p.reduced.deductible),
    ),
    row(
      "od_zdp23",
      total(selfAssessed, (p) => p.selfAssessedStandard.deductible),
    ),
    row(
      "od_zdp5",
      total(selfAssessed, (p) => p.selfAssessedReduced.deductible),
    ),
  ];
  const bases = [
    row(
      "pln23",
      total(domestic, (p) => claimedAmounts(p.standard).base),
    ),
    row(
      "pln5",
      total(domestic, (p) => claimedAmounts(p.reduced).base),
    ),
    row(
      "nar_zdp23",
      total(selfAssessed, (p) => p.selfAssessedStandard.deductibleBase),
    ),
    row(
      "nar_zdp5",
      total(selfAssessed, (p) => p.selfAssessedReduced.deductibleBase),
    ),
  ];
  return { bases, deductions };
};

const positive = (value: BigDecimal.BigDecimal) => (BigDecimal.isPositive(value) ? value : ZERO);

/** Veta6: ř.62 output tax, ř.63 deductions, ř.64 tax payable, ř.65 excess deduction. */
const totalsOf = (outputTax: BigDecimal.BigDecimal, deduction: BigDecimal.BigDecimal) => ({
  outputTax,
  deduction,
  payable: outputTax.pipe(BigDecimal.subtract(deduction), positive),
  excess: deduction.pipe(BigDecimal.subtract(outputTax), positive),
});

type Totals = ReturnType<typeof totalsOf>;

const header = (ctx: EpoContext, trans: boolean): ReadonlyArray<XmlElement> => [
  veta("VetaD", [
    ["dokument", "DP3"],
    ["k_uladis", "DPH"],
    ["dapdph_forma", ctx.query.filingType],
    ...triggerAttrs(ctx),
    ["typ_platce", PLATCE[ctx.regime]],
    ...periodAttrs(ctx.query.period),
    ["d_poddp", epoDate(ctx.filedOn)],
    ["trans", trans ? "A" : "N"],
  ]),
  taxpayerRecord(ctx),
];

const totalRows = (t: Totals): ReadonlyArray<Row> => [
  ["dan_zocelk", t.outputTax],
  ["odp_zocelk", t.deduction],
  ["dano_da", t.payable],
  ["dano_no", t.excess],
];

const returnRows = (ctx: EpoContext): ReturnRows => ({
  output: outputPairs(ctx),
  exempt: exemptRows(ctx.sales),
  ...deductionRows(ctx.purchases),
});

const regularReturn = (rows: ReturnRows) => {
  const taxRows = EffectArray.map(rows.output, ([, tax]) => tax);
  const deduction = sumAll(EffectArray.map(rows.deductions, amountOf));
  const totals = totalsOf(sumAll(EffectArray.map(taxRows, amountOf)), deduction);
  return {
    body: [
      ...record("Veta1", EffectArray.flatten(rows.output)),
      ...record("Veta2", rows.exempt),
      ...record("Veta4", [...rows.bases, ...rows.deductions, row("odp_sum_nar", deduction)]),
      ...record("Veta6", totalRows(totals)),
    ],
    summary: [
      amountLine("output_vat", totals.outputTax),
      amountLine("input_vat", totals.deduction),
      amountLine("vat_payable", totals.payable),
      amountLine("excess_deduction", totals.excess),
    ],
    warnings: [],
  };
};

/** Řádné/opravné returns report the period; dodatečné ones its changes (`dphdp3Difference`). */
export const dphdp3: EpoBuilder = (ctx) => {
  const rows = returnRows(ctx);
  const result = isCorrective(ctx) ? differenceReturn(ctx, rows) : regularReturn(rows);
  return {
    // `trans` is N only for a return without any row ("neexistují-li údaje").
    vety: [...header(ctx, result.body.length > 0), ...result.body],
    dphdp3Rows: previewRows(result.body),
    // Earlier filings have only aggregate rows, so a D/E difference has no document breakdown.
    ...(ctx.includePurchaseDetails === true &&
      !isCorrective(ctx) && {
        dphdp3Purchases: purchaseRows(ctx.purchases),
      }),
    summary: result.summary,
    warnings: [...unknownOrigins(ctx.purchases), ...result.warnings],
  };
};
