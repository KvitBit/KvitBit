/**
 * DPHSHV, Souhrnné hlášení VIES: one `VetaR` per buyer VAT ID and supply code. Code `0` is an
 * exempt intra-EU supply of goods (§64), code `3` an EU service under reverse charge (§9(1)).
 * `pln_hodnota` is the group's CZK base rounded up to whole CZK ("zaokrouhlí na celé koruny
 * nahoru"); Credit Notes count negatively.
 */
import type { TaxExportWarning } from "@kvitbit/domain/contract";
import * as EffectArray from "effect/Array";
import * as BigDecimal from "effect/BigDecimal";
import * as Order from "effect/Order";
import * as EffectRecord from "effect/Record";
import { sumAll, ZERO } from "../../../engines/decimal";
import type { EpoSale } from "./ledger";
import { amountLine, countLine, type EpoBuilder, type EpoContext } from "./model";
import { EU_VAT_PREFIXES, type VatId, vatTaxpayerAttrs } from "./party";
import { periodAttrs } from "./period";
import { epoDate, integerText, roundWholeUp, veta, type XmlElement } from "./xml";

type SupplyCode = "0" | "3";

interface Supply {
  readonly country: string;
  readonly number: string;
  readonly code: SupplyCode;
  readonly amount: BigDecimal.BigDecimal;
}

interface ShRow {
  readonly country: string;
  readonly number: string;
  readonly code: SupplyCode;
  readonly count: number;
  readonly value: BigDecimal.BigDecimal;
}

// `c_rad` has two digits, so rows run 1-99 on each `por_c_stran` page.
const ROWS_PER_PAGE = 99;

// VIES takes another member state's VAT ID (`c_vat` at most 12 characters); `XI` (Northern
// Ireland) covers goods only.
const acceptsVatId = (vatId: VatId | null, code: SupplyCode): vatId is VatId =>
  vatId !== null &&
  vatId.country !== "CZ" &&
  EU_VAT_PREFIXES.has(vatId.country) &&
  vatId.number.length <= 12 &&
  !(code === "3" && vatId.country === "XI");

/**
 * What the sale reports: goods (code 0) whenever it has an intra-EU goods line, since §64 is
 * decided by the buyer's EU VAT ID (also `XI`, a GB address); a service (code 3) only to a buyer
 * seated in another member state (§9(1)), the test DPHDP3 ř.21 uses too.
 */
const candidatesOf = (sale: EpoSale): ReadonlyArray<readonly [SupplyCode, BigDecimal.BigDecimal]> =>
  EffectArray.filter(
    [
      ["0", sale.euGoods],
      ["3", sale.buyer.origin === "eu" ? sale.reverseCharge : ZERO],
    ] as const,
    ([, amount]) => !BigDecimal.isZero(amount),
  );

const suppliesOf = (sale: EpoSale): ReadonlyArray<Supply> => {
  const { vatId } = sale.buyer;
  return EffectArray.flatMap(candidatesOf(sale), ([code, amount]) =>
    acceptsVatId(vatId, code)
      ? [{ country: vatId.country, number: vatId.number, code, amount }]
      : [],
  );
};

const byRow: Order.Order<ShRow> = Order.combine(
  Order.combine(
    Order.mapInput(Order.String, (row: ShRow) => row.country),
    Order.mapInput(Order.String, (row: ShRow) => row.number),
  ),
  Order.mapInput(Order.String, (row: ShRow) => row.code),
);

const toRow = (group: EffectArray.NonEmptyReadonlyArray<Supply>): ShRow => {
  const [first] = group;
  return {
    country: first.country,
    number: first.number,
    code: first.code,
    // Credit Notes count as documents of the group, like the Invoices they correct.
    count: group.length,
    // Up toward +∞ also for a negative group: -400.70 → -400.
    value: roundWholeUp(sumAll(EffectArray.map(group, (s) => s.amount))),
  };
};

/** Rows grouped by (state, VAT number, code), sorted the same way. */
const shRows = (sales: ReadonlyArray<EpoSale>): ReadonlyArray<ShRow> => {
  const supplies = EffectArray.flatMap(sales, suppliesOf);
  const groups = EffectArray.groupBy(
    supplies,
    (s) => `${s.country}\u0000${s.number}\u0000${s.code}`,
  );
  return EffectArray.sort(EffectArray.map(EffectRecord.values(groups), toRow), byRow);
};

const vetaR = (row: ShRow, index: number): XmlElement =>
  veta("VetaR", [
    ["por_c_stran", String(Math.floor(index / ROWS_PER_PAGE) + 1)],
    ["c_rad", String((index % ROWS_PER_PAGE) + 1)],
    ["k_stat", row.country],
    ["c_vat", row.number],
    ["k_pln_eu", row.code],
    ["pln_pocet", String(row.count)],
    ["pln_hodnota", integerText(row.value)],
  ]);

/** Blocks: the return still reports the supply (ř.20/21), so the list may not leave it out. */
const missingVatId = (sale: EpoSale): ReadonlyArray<TaxExportWarning> =>
  EffectArray.some(candidatesOf(sale), ([code]) => !acceptsVatId(sale.buyer.vatId, code))
    ? [
        {
          code: sale.buyer.vatId === null ? "missing_eu_vat_id" : "invalid_eu_vat_id",
          severity: "error",
          subject: sale.label,
        },
      ]
    : [];

const codeTotal = (rows: ReadonlyArray<ShRow>, code: SupplyCode) =>
  EffectArray.reduce(
    EffectArray.filter(rows, (row) => row.code === code),
    ZERO,
    (sum, row) => BigDecimal.sum(sum, row.value),
  );

const vetaD = (ctx: EpoContext): XmlElement =>
  veta("VetaD", [
    ["dokument", "SHV"],
    ["k_uladis", "DPH"],
    ["shvies_forma", ctx.query.filingType],
    ...periodAttrs(ctx.query.period),
    ["d_poddp", epoDate(ctx.filedOn)],
  ]);

const vetaP = (ctx: EpoContext): XmlElement =>
  veta(
    "VetaP",
    vatTaxpayerAttrs(ctx.taxpayer, {
      office: ctx.query.office,
      workplace: ctx.query.workplace,
      subjectType: ctx.query.subjectType,
      contact: false,
    }),
  );

export const dphshv: EpoBuilder = (ctx) => {
  const rows = shRows(ctx.sales);
  return {
    vety: [vetaD(ctx), vetaP(ctx), ...EffectArray.map(rows, vetaR)],
    summary: [
      countLine("sh_rows", rows.length),
      amountLine("sh_goods", codeTotal(rows, "0")),
      amountLine("sh_services", codeTotal(rows, "3")),
    ],
    warnings: EffectArray.flatMap(ctx.sales, missingVatId),
  };
};
