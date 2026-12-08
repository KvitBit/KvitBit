/**
 * DPHSHV následné (N): only the rows that change. The earlier list is the souhrnné (R) filing
 * replayed with every následné one in filing order (storno rows remove their key, other rows
 * set it). A key gone from the period gets a storno row (`k_storno` A; the tax office cancels
 * the earlier row with the same state, VAT number and code); a new key or one whose count or
 * value changed gets one full row, since no VAT ID may appear twice with the same code.
 */
import type { TaxExportWarning } from "@kvitbit/domain/contract";
import * as EffectArray from "effect/Array";
import * as BigDecimal from "effect/BigDecimal";
import * as Fn from "effect/Function";
import * as Order from "effect/Order";
import { type PreviousFiling, previousSet } from "./correction";
import type { EpoContext } from "./model";
import { type FiledVeta, filedAmount, vetyNamed } from "./previous";
import { type ListEntry, type ListedRow, rowKey, sortEntries } from "./shRows";

/** The supply codes Kvitbit computes; rows with codes 1 and 2 are left to the taxpayer. */
const COMPUTED_CODES = ["0", "3"];

const listedRow = (v: FiledVeta): ListedRow => ({
  country: v.attrs.get("k_stat") ?? "",
  number: v.attrs.get("c_vat") ?? "",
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

const sameDay = (filings: ReadonlyArray<PreviousFiling>) =>
  EffectArray.some(filings, (f, i) => i > 0 && filings[i - 1]?.filedOn === f.filedOn);

const sameRow = (a: ListedRow, b: ListedRow) =>
  a.count === b.count && BigDecimal.equals(a.value, b.value);

const entries = (
  current: ReadonlyArray<ListedRow>,
  known: ReadonlyMap<string, ListedRow>,
): ReadonlyArray<ListEntry> => {
  const now = new Map(EffectArray.map(current, (row) => [rowKey(row), row] as const));
  const changed = EffectArray.filter(current, (row) => {
    const before = known.get(rowKey(row));
    return before === undefined || !sameRow(before, row);
  });
  const gone = EffectArray.filter(
    [...known.values()],
    (row) => COMPUTED_CODES.includes(row.code) && !now.has(rowKey(row)),
  );
  return sortEntries([
    ...EffectArray.map(changed, (row) => ({ row, storno: false })),
    ...EffectArray.map(gone, (row) => ({ row, storno: true })),
  ]);
};

const changes = (ctx: EpoContext, current: ReadonlyArray<ListedRow>) => {
  const set = previousSet(ctx, "shvies_forma", ["R"]);
  // Stable sort: filings of one day keep the order the request gives them.
  const deltas = EffectArray.sort(set.deltas, byFiledOn);
  const start =
    set.baseline === null ? new Map<string, ListedRow>() : apply(new Map(), set.baseline);
  const known = EffectArray.reduce(deltas, start, apply);
  const list = entries(current, known);
  const warnings: Array<TaxExportWarning> = [...set.warnings];
  if (sameDay(deltas)) warnings.push({ code: "previous_filing_order", severity: "warning" });
  if (EffectArray.some([...known.values()], (row) => !COMPUTED_CODES.includes(row.code))) {
    warnings.push({ code: "previous_filing_manual_rows", severity: "warning" });
  }
  if (set.complete && list.length === 0) warnings.push({ code: "no_changes", severity: "error" });
  return { entries: list, warnings };
};

export const changedRows: {
  (current: ReadonlyArray<ListedRow>): (ctx: EpoContext) => ReturnType<typeof changes>;
  (ctx: EpoContext, current: ReadonlyArray<ListedRow>): ReturnType<typeof changes>;
} = Fn.dual(2, changes);
