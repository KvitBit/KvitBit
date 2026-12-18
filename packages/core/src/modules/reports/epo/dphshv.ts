/**
 * DPHSHV, Souhrnné hlášení VIES: one `VetaR` per buyer VAT ID and supply code. Code `0` is an
 * exempt intra-EU supply of goods (§64), code `3` an EU service under reverse charge (§9(1)).
 * `pln_hodnota` is the group's CZK base rounded up to whole CZK ("zaokrouhlí na celé koruny
 * nahoru"); Credit Notes count negatively.
 */
import type { TaxExportWarning } from "@kvitbit/domain/contract";
import * as EffectArray from "effect/Array";
import * as BigDecimal from "effect/BigDecimal";
import * as EffectRecord from "effect/Record";
import { sumAll, ZERO } from "../../../engines/decimal";
import { isCorrective } from "./correction";
import { changedRows } from "./dphshvFollowUp";
import type { EpoSale } from "./ledger";
import { amountLine, countLine, type DphshvQuery, type EpoBuilder, type EpoContext } from "./model";
import { EU_VAT_PREFIXES, type VatId, vatTaxpayerAttrs } from "./party";
import { periodAttrs } from "./period";
import { type ListEntry, type ListedRow, listVety, rowKey, sortRows } from "./shRows";
import { epoDate, roundWholeUp, veta, type XmlElement } from "./xml";

type SupplyCode = "0" | "3";

interface Supply {
  readonly country: string;
  readonly number: string;
  readonly code: SupplyCode;
  readonly amount: BigDecimal.BigDecimal;
}

interface ShRow extends ListedRow {
  readonly code: SupplyCode;
}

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
  const groups = EffectArray.groupBy(supplies, rowKey);
  return sortRows(EffectArray.map(EffectRecord.values(groups), toRow));
};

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

const codeTotal = (rows: ReadonlyArray<ListedRow>, code: SupplyCode) =>
  EffectArray.reduce(
    EffectArray.filter(rows, (row) => row.code === code),
    ZERO,
    (sum, row) => BigDecimal.sum(sum, row.value),
  );

const vetaD = (ctx: EpoContext<DphshvQuery>): XmlElement =>
  veta("VetaD", [
    ["dokument", "SHV"],
    ["k_uladis", "DPH"],
    ["shvies_forma", ctx.query.filingType],
    ...periodAttrs(ctx.query.period),
    ["d_poddp", epoDate(ctx.filedOn)],
  ]);

const vetaP = (ctx: EpoContext<DphshvQuery>): XmlElement =>
  veta(
    "VetaP",
    vatTaxpayerAttrs(ctx.taxpayer, {
      office: ctx.query.office,
      workplace: ctx.query.workplace,
      subjectType: ctx.query.subjectType,
      contact: false,
    }),
  );

const listSummary = (entries: ReadonlyArray<ListEntry>) => {
  const rows = EffectArray.map(
    EffectArray.filter(entries, (e) => !e.storno),
    (e) => e.row,
  );
  return [
    countLine("sh_rows", rows.length),
    amountLine("sh_goods", codeTotal(rows, "0")),
    amountLine("sh_services", codeTotal(rows, "3")),
  ];
};

/** Souhrnné (R) lists the period; následné (N) only its changes (`dphshvFollowUp`). */
export const dphshv: EpoBuilder<"DPHSHV"> = (ctx) => {
  const rows = shRows(ctx.sales);
  const followUp = isCorrective(ctx) ? changedRows(ctx, rows) : null;
  const entries = followUp?.entries ?? EffectArray.map(rows, (row) => ({ row, storno: false }));
  const stornoCount = EffectArray.filter(entries, (e) => e.storno).length;
  return {
    form: "DPHSHV",
    vety: [vetaD(ctx), vetaP(ctx), ...listVety(entries)],
    summary: [
      ...listSummary(entries),
      ...(followUp === null ? [] : [countLine("sh_storno_rows", stornoCount)]),
    ],
    warnings: [...EffectArray.flatMap(ctx.sales, missingVatId), ...(followUp?.warnings ?? [])],
  };
};
