/**
 * DPHSHV následné (N): only the rows that change. The earlier list is the souhrnné (R) filing
 * replayed with every následné one in filing order (storno rows remove their key, other rows
 * set it). Following the pokyny k vyplnění SH (oddíl B): a key gone from the period gets a
 * storno row (`k_storno` A, repeating the earlier row; the tax office cancels the row with the
 * same state, VAT number and code), a new key a full row, and a changed count or value a storno
 * of the earlier row followed by the corrected one.
 */
import type { TaxExportWarning } from "@kvitbit/domain/contract";
import * as EffectArray from "effect/Array";
import * as BigDecimal from "effect/BigDecimal";
import * as Fn from "effect/Function";
import * as Order from "effect/Order";
import * as EffectString from "effect/String";
import { type PreviousFiling, previousSet } from "./correction";
import type { DphshvQuery, EpoContext } from "./model";
import { type FiledVeta, filedAmount, vetyNamed } from "./previous";
import { type ListEntry, type ListedRow, rowKey, sortEntries } from "./shRows";

/** The supply codes Kvitbit computes; rows with codes 1 and 2 are left to the taxpayer. */
const COMPUTED_CODES = ["0", "3"];

// Filed by hand, a VAT number may carry spaces, dots or lower case; Kvitbit writes it bare.
const SEPARATORS = /[\s.,-]/gu;

const bare = (text: string | undefined) =>
  EffectString.toUpperCase(EffectString.replaceAll(SEPARATORS, "")(text ?? ""));

const listedRow = (v: FiledVeta): ListedRow => ({
  country: bare(v.attrs.get("k_stat")),
  number: bare(v.attrs.get("c_vat")),
  code: v.attrs.get("k_pln_eu") ?? "",
  count: Number(v.attrs.get("pln_pocet") ?? "0"),
  value: filedAmount(v.attrs.get("pln_hodnota")),
});

const isStorno = (v: FiledVeta) => v.attrs.get("k_storno") === "A";

const apply = (known: ReadonlyMap<string, ListedRow>, filing: PreviousFiling) => {
  const next = new Map(known);
  const rows = vetyNamed(filing.filed, "VetaR");
  for (const v of EffectArray.filter(rows, isStorno)) next.delete(rowKey(listedRow(v)));
  for (const v of EffectArray.filter(rows, (r) => !isStorno(r))) {
    const row = listedRow(v);
    next.set(rowKey(row), row);
  }
  return next;
};

const byFiledOn = Order.mapInput(Order.Number, (f: PreviousFiling) => f.filedOn);

/** Filings of one day, or an undated one among several, leave the order to the request. */
const ambiguousOrder = (filings: ReadonlyArray<PreviousFiling>) =>
  EffectArray.some(
    filings,
    (f, i) =>
      (i > 0 && filings[i - 1]?.filedOn === f.filedOn) || (filings.length > 1 && f.filedOn === 0),
  );

const sameRow = (a: ListedRow, b: ListedRow) =>
  a.count === b.count && BigDecimal.equals(a.value, b.value);

const entries = (
  current: ReadonlyArray<ListedRow>,
  known: ReadonlyMap<string, ListedRow>,
): ReadonlyArray<ListEntry> => {
  const now = new Map(EffectArray.map(current, (row) => [rowKey(row), row] as const));
  const corrections = EffectArray.flatMap(current, (row): ReadonlyArray<ListEntry> => {
    const before = known.get(rowKey(row));
    if (before === undefined) return [{ row, storno: false }];
    if (sameRow(before, row)) return [];
    return [
      { row: before, storno: true },
      { row, storno: false },
    ];
  });
  const gone = EffectArray.filter(
    [...known.values()],
    (row) => COMPUTED_CODES.includes(row.code) && !now.has(rowKey(row)),
  );
  return sortEntries([...corrections, ...EffectArray.map(gone, (row) => ({ row, storno: true }))]);
};

const changes = (ctx: EpoContext<DphshvQuery>, current: ReadonlyArray<ListedRow>) => {
  const set = previousSet(ctx, {
    typeAttr: "shvies_forma",
    baselineTypes: ["R"],
    amounts: [["VetaR", ["pln_pocet", "pln_hodnota"]]],
  });
  // Stable sort: filings of one day keep the order the request gives them.
  const deltas = EffectArray.sort(set.deltas, byFiledOn);
  const start =
    set.baseline === null ? new Map<string, ListedRow>() : apply(new Map(), set.baseline);
  const known = EffectArray.reduce(deltas, start, apply);
  const list = entries(current, known);
  const warnings: Array<TaxExportWarning> = [...set.warnings];
  if (ambiguousOrder(deltas)) warnings.push({ code: "previous_filing_order", severity: "warning" });
  if (EffectArray.some([...known.values()], (row) => !COMPUTED_CODES.includes(row.code))) {
    warnings.push({ code: "previous_filing_manual_rows", severity: "warning" });
  }
  if (set.complete && list.length === 0) warnings.push({ code: "no_changes", severity: "error" });
  return { entries: list, warnings };
};

export const changedRows: {
  (current: ReadonlyArray<ListedRow>): (ctx: EpoContext<DphshvQuery>) => ReturnType<typeof changes>;
  (ctx: EpoContext<DphshvQuery>, current: ReadonlyArray<ListedRow>): ReturnType<typeof changes>;
} = Fn.dual(2, changes);
