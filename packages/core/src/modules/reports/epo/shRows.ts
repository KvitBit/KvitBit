/** DPHSHV `VetaR` rows: one per buyer VAT ID and supply code, numbered across pages. */
import * as EffectArray from "effect/Array";
import type * as BigDecimal from "effect/BigDecimal";
import * as Order from "effect/Order";
import { integerText, veta, type XmlElement } from "./xml";

export interface ListedRow {
  readonly country: string;
  readonly number: string;
  readonly code: string;
  readonly count: number;
  readonly value: BigDecimal.BigDecimal;
}

/** A row of the list; a storno row cancels the earlier row with the same key (DPHSHV N only). */
export interface ListEntry {
  readonly row: ListedRow;
  readonly storno: boolean;
}

// `c_rad` has two digits, so rows run 1-99 on each `por_c_stran` page.
const ROWS_PER_PAGE = 99;

/** The key the tax office matches rows by: state, VAT number and supply code. */
export const rowKey = (row: Pick<ListedRow, "country" | "number" | "code">): string =>
  `${row.country}\u0000${row.number}\u0000${row.code}`;

const byRow: Order.Order<ListedRow> = Order.combine(
  Order.combine(
    Order.mapInput(Order.String, (row: ListedRow) => row.country),
    Order.mapInput(Order.String, (row: ListedRow) => row.number),
  ),
  Order.mapInput(Order.String, (row: ListedRow) => row.code),
);

/** A storno row repeats every value of the row it cancels (pokyny k SH, oddíl B). */
const listVeta = (entry: ListEntry, index: number): XmlElement =>
  veta("VetaR", [
    ["por_c_stran", String(Math.floor(index / ROWS_PER_PAGE) + 1)],
    ["c_rad", String((index % ROWS_PER_PAGE) + 1)],
    ["k_storno", entry.storno ? "A" : undefined],
    ["k_stat", entry.row.country],
    ["c_vat", entry.row.number],
    ["k_pln_eu", entry.row.code],
    ["pln_pocet", String(entry.row.count)],
    ["pln_hodnota", integerText(entry.row.value)],
  ]);

export const sortRows = <A extends ListedRow>(rows: ReadonlyArray<A>): ReadonlyArray<A> =>
  EffectArray.sort(rows, byRow);

/** By key; a storno row precedes the row that replaces it. */
const byEntry: Order.Order<ListEntry> = Order.combine(
  Order.mapInput(byRow, (e: ListEntry) => e.row),
  Order.mapInput(Order.Boolean, (e: ListEntry) => !e.storno),
);

export const sortEntries = (entries: ReadonlyArray<ListEntry>): ReadonlyArray<ListEntry> =>
  EffectArray.sort(entries, byEntry);

/** The list's `VetaR` records, numbered in the given order. */
export const listVety = (entries: ReadonlyArray<ListEntry>): ReadonlyArray<XmlElement> =>
  EffectArray.map(entries, listVeta);
