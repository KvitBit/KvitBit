/** DPHDP3 rows: an attribute with its whole-CZK value, and the records (`Veta*`) built from them. */
import * as EffectArray from "effect/Array";
import * as BigDecimal from "effect/BigDecimal";
import * as Fn from "effect/Function";
import { integerText, nonZero, roundWhole, veta, type XmlElement } from "./xml";

/** A form row: its attribute and its whole-CZK value. */
export type Row = readonly [name: string, value: BigDecimal.BigDecimal];

export const row: {
  (value: BigDecimal.BigDecimal): (name: string) => Row;
  (name: string, value: BigDecimal.BigDecimal): Row;
} = Fn.dual(2, (name: string, value: BigDecimal.BigDecimal): Row => [name, roundWhole(value)]);

export const amountOf = (r: Row) => r[1];

export const record: {
  (rows: ReadonlyArray<Row>): (name: string) => ReadonlyArray<XmlElement>;
  (name: string, rows: ReadonlyArray<Row>): ReadonlyArray<XmlElement>;
} = Fn.dual(
  2,
  (name: string, rows: ReadonlyArray<Row>): ReadonlyArray<XmlElement> =>
    EffectArray.every(rows, (r) => BigDecimal.isZero(amountOf(r)))
      ? []
      : [
          veta(
            name,
            EffectArray.map(rows, ([attr, value]) => [attr, nonZero(value, integerText)]),
          ),
        ],
);

/** A base row and its tax row. */
export type Pair = readonly [base: Row, tax: Row];

/** The rows Kvitbit computes, before the totals that add them. */
export interface ReturnRows {
  /** Veta1 ř.1-13 as base/tax pairs. */
  readonly output: ReadonlyArray<Pair>;
  /** Veta2 ř.20, 21, 25, 26. */
  readonly exempt: ReadonlyArray<Row>;
  /** Veta4 bases of ř.40/41 and ř.43/44. */
  readonly bases: ReadonlyArray<Row>;
  /** Veta4 deductions of ř.40/41 and ř.43/44; ř.46 `odp_sum_nar` is their sum. */
  readonly deductions: ReadonlyArray<Row>;
}
