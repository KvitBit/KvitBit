/**
 * DPHDP3, the VAT return (Přiznání k DPH). Every row is rounded half away from zero to whole CZK
 * before the totals (ř.46, ř.62-65) add the rounded rows; zero rows stay out of the file and a
 * record (`Veta*`) whose rows are all zero is left out.
 */
import type { TaxRegime } from "@kvitbit/domain/contract";
import * as EffectArray from "effect/Array";
import * as BigDecimal from "effect/BigDecimal";
import { sumAll, ZERO } from "../../../engines/decimal";
import { type EpoPurchase, type EpoSale, total } from "./ledger";
import { amountLine, type EpoBuilder, type EpoContext } from "./model";
import type { Origin } from "./party";
import { periodAttrs } from "./period";
import {
  claimedAmounts,
  claimsInput,
  claimsSelfAssessed,
  hasSelfAssessed,
  taxpayerRecord,
  unknownOrigins,
} from "./vatRows";
import { epoDate, integerText, nonZero, roundWhole, veta, type XmlElement } from "./xml";

/** A form row: its attribute and its whole-CZK value. */
type Row = readonly [name: string, value: BigDecimal.BigDecimal];

const row = (name: string, value: BigDecimal.BigDecimal): Row => [name, roundWhole(value)];

const amountOf = (r: Row) => r[1];

const record = (name: string, rows: ReadonlyArray<Row>): ReadonlyArray<XmlElement> =>
  EffectArray.every(rows, (r) => BigDecimal.isZero(amountOf(r)))
    ? []
    : [
        veta(
          name,
          EffectArray.map(rows, ([attr, value]) => [attr, nonZero(value, integerText)]),
        ),
      ];

const PLATCE: Readonly<Record<TaxRegime, string>> = {
  vat_payer: "P",
  identified_person: "I",
  non_vat_payer: "N",
};

/** Self-assessed purchases by the Veta1 rows they land on. */
type Channel = "eu_goods" | "eu_services" | "domestic" | "third_country";

/** Null for a supplier of unknown state: it lands on no row and blocks the export. */
const channelOf = (p: EpoPurchase): Channel | null => {
  const { origin } = p.supplier;
  if (origin === "unknown") return null;
  if (origin !== "eu") return origin;
  return p.goods ? "eu_goods" : "eu_services";
};

/** Base and tax attributes at 21 % and 12 %: ř.3/4, ř.5/6, ř.10/11 (§92a), ř.12/13. */
const CHANNEL_ROWS: ReadonlyArray<readonly [Channel, string, string, string, string]> = [
  ["eu_goods", "p_zb23", "dan_pzb23", "p_zb5", "dan_pzb5"],
  ["eu_services", "p_sl23_e", "dan_psl23_e", "p_sl5_e", "dan_psl5_e"],
  ["domestic", "rez_pren23", "dan_rpren23", "rez_pren5", "dan_rpren5"],
  ["third_country", "p_sl23_z", "dan_psl23_z", "p_sl5_z", "dan_psl5_z"],
];

/** A base row and its tax row. */
type Pair = readonly [base: Row, tax: Row];

const channelPairs = (
  purchases: ReadonlyArray<EpoPurchase>,
  [channel, base23, tax23, base5, tax5]: (typeof CHANNEL_ROWS)[number],
): ReadonlyArray<Pair> => {
  const hits = EffectArray.filter(purchases, (p) => channelOf(p) === channel);
  return [
    [
      row(
        base23,
        total(hits, (p) => p.selfAssessedStandard.base),
      ),
      row(
        tax23,
        total(hits, (p) => p.selfAssessedStandard.vat),
      ),
    ],
    [
      row(
        base5,
        total(hits, (p) => p.selfAssessedReduced.base),
      ),
      row(
        tax5,
        total(hits, (p) => p.selfAssessedReduced.vat),
      ),
    ],
  ];
};

/** Veta1 rows ř.1-13 as base/tax pairs. */
const outputPairs = (ctx: EpoContext): ReadonlyArray<Pair> => {
  const selfAssessed = EffectArray.filter(ctx.purchases, hasSelfAssessed);
  return [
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
    ...EffectArray.flatMap(CHANNEL_ROWS, (c) => channelPairs(selfAssessed, c)),
  ];
};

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
    (p) => claimsSelfAssessed(p) && channelOf(p) !== null,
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
      total(selfAssessed, (p) => claimedAmounts(p.selfAssessedStandard).base),
    ),
    row(
      "nar_zdp5",
      total(selfAssessed, (p) => claimedAmounts(p.selfAssessedReduced).base),
    ),
  ];
  const sum = sumAll(EffectArray.map(deductions, amountOf));
  return { rows: [...bases, ...deductions, row("odp_sum_nar", sum)], sum };
};

const positive = (value: BigDecimal.BigDecimal) => (BigDecimal.isPositive(value) ? value : ZERO);

/** Veta6: ř.62 output tax, ř.63 deductions, ř.64 tax payable, ř.65 excess deduction. */
const totalsOf = (outputTax: BigDecimal.BigDecimal, deduction: BigDecimal.BigDecimal) => ({
  outputTax,
  deduction,
  payable: positive(BigDecimal.subtract(outputTax, deduction)),
  excess: positive(BigDecimal.subtract(deduction, outputTax)),
});

type Totals = ReturnType<typeof totalsOf>;

const header = (ctx: EpoContext, trans: boolean): ReadonlyArray<XmlElement> => [
  veta("VetaD", [
    ["dokument", "DP3"],
    ["k_uladis", "DPH"],
    ["dapdph_forma", ctx.query.filingType],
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

export const dphdp3: EpoBuilder = (ctx) => {
  const output = outputPairs(ctx);
  const taxRows = EffectArray.map(output, ([, tax]) => tax);
  const deduction = deductionRows(ctx.purchases);
  const totals = totalsOf(sumAll(EffectArray.map(taxRows, amountOf)), deduction.sum);
  const body = [
    ...record("Veta1", EffectArray.flatten(output)),
    ...record("Veta2", exemptRows(ctx.sales)),
    ...record("Veta4", deduction.rows),
    ...record("Veta6", totalRows(totals)),
  ];
  return {
    // `trans` is N only for a return without any row ("neexistují-li údaje").
    vety: [...header(ctx, body.length > 0), ...body],
    summary: [
      amountLine("output_vat", totals.outputTax),
      amountLine("input_vat", totals.deduction),
      amountLine("vat_payable", totals.payable),
      amountLine("excess_deduction", totals.excess),
    ],
    warnings: unknownOrigins(ctx.purchases),
  };
};
