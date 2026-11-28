/**
 * Figures the ReportsSource adapter (ce-reports #397/#477, answered in #384) reads from a
 * stored record. The record keeps a Final Invoice's totals net of its deduction lines (D8);
 * Reports wants the FULL supply plus the buckets deducted from Payment Tax Documents.
 */

import type { DocumentId, VatBreakdown, VatBucket } from "@kvitbit/domain/contract";
import * as EffectArray from "effect/Array";
import * as BigDecimal from "effect/BigDecimal";
import * as Fn from "effect/Function";
import { Fx } from "../../engines/fx";
import { VatMath } from "../../engines/vat";
import { mergeBuckets } from "./compose";
import { deductionBucketsOf, withRounding } from "./credit";
import type { DocumentRecord } from "./record";

const keyOf = (b: Pick<VatBucket, "treatment" | "ratePercent">) =>
  `${b.treatment}|${b.ratePercent.pipe(BigDecimal.normalize, BigDecimal.format)}`;

const neg = (v: BigDecimal.BigDecimal) => v.pipe(BigDecimal.negate, BigDecimal.normalize);

const positive = (deducted: ReadonlyArray<VatBucket>): ReadonlyArray<VatBucket> =>
  EffectArray.map(deducted, (b) => ({
    ...b,
    base: neg(b.base),
    vat: neg(b.vat),
    gross: neg(b.gross),
    vatCzk: b.vatCzk === null ? null : neg(b.vatCzk),
  }));

// Keep buckets with a CZK residual even after their document-currency amounts close.
const hasBalance = (bucket: VatBucket) =>
  !(
    BigDecimal.isZero(bucket.base) &&
    BigDecimal.isZero(bucket.vat) &&
    BigDecimal.isZero(bucket.gross) &&
    (bucket.vatCzk === null || BigDecimal.isZero(bucket.vatCzk))
  );

const fullSupply = (
  row: Pick<DocumentRecord, "totals" | "currency">,
  deducted: ReadonlyArray<VatBucket>,
) => {
  const buckets = EffectArray.filter(
    mergeBuckets(row.totals.buckets, positive(deducted)),
    hasBalance,
  );
  // Keep the whole-unit adjustment without rounding the full supply again.
  return withRounding(
    VatMath.fromBuckets(buckets, row.currency, "none"),
    row.totals.roundingAdjustment.amount,
  );
};

/**
 * `advanceDeductions`: the buckets deducted from Payment Tax Documents as positive amounts for
 * a Final Invoice (negative for a Credit Note reversing one), `[]` otherwise. Only those were taxed on their PTDs; a deduction of Proforma cash no PTD covers
 * (final.ts, outside_scope) is not an advance tax base, so it stays out. Lines are classified by
 * the kind of their `deducts` target (`deductsPtd`), never by treatment: a PTD can carry
 * outside_scope buckets, and a Credit Note keeps the original's `deducts` targets.
 * `totals`: the stored totals with ALL deductions added back (the full supply), unchanged
 * without any.
 * CZK VAT (D8, VatMath rule 9): every deducted bucket is converted at this document's own
 * fixing, never at the PTD's. The full supply's CZK VAT is the stored net CZK VAT plus these,
 * so the VAT report, subtracting the PTD buckets again, declares exactly the stored net CZK VAT
 * of a Final Invoice and of each Credit Note; and a full supply differs from
 * round2(full VAT x rate) by at most 0.01 CZK per bucket (two roundings), never by a PTD's
 * fixing difference.
 */
export const reportFigures: {
  (
    deductsPtd: (target: DocumentId) => boolean,
  ): (row: Pick<DocumentRecord, "lines" | "totals" | "currency" | "pricesIncludeVat" | "fx">) => {
    readonly totals: VatBreakdown;
    readonly advanceDeductions: ReadonlyArray<VatBucket>;
  };
  (
    row: Pick<DocumentRecord, "lines" | "totals" | "currency" | "pricesIncludeVat" | "fx">,
    deductsPtd: (target: DocumentId) => boolean,
  ): { readonly totals: VatBreakdown; readonly advanceDeductions: ReadonlyArray<VatBucket> };
} = Fn.dual(
  2,
  (
    row: Pick<DocumentRecord, "lines" | "totals" | "currency" | "pricesIncludeVat" | "fx">,
    deductsPtd: (target: DocumentId) => boolean,
  ): { readonly totals: VatBreakdown; readonly advanceDeductions: ReadonlyArray<VatBucket> } => {
    const fx = row.currency === "CZK" ? null : row.fx;
    // A bucket whose stored net has no CZK VAT gets none on its deductions either: the VAT report
    // then converts the net VAT itself instead of reading a partial sum.
    const storedCzk = new Map(EffectArray.map(row.totals.buckets, (b) => [keyOf(b), b.vatCzk]));
    const atOwnFixing = (buckets: ReadonlyArray<VatBucket>): ReadonlyArray<VatBucket> =>
      EffectArray.map(buckets, (b) => ({
        ...b,
        vatCzk:
          fx === null || (storedCzk.get(keyOf(b)) ?? null) === null ? null : Fx.toCzk(b.vat, fx),
      }));
    const deducted = atOwnFixing(deductionBucketsOf(row));
    if (deducted.length === 0) return { totals: row.totals, advanceDeductions: [] };
    const advanceDeductions = positive(
      atOwnFixing(
        deductionBucketsOf({
          ...row,
          lines: EffectArray.filter(row.lines, (l) => l.deducts !== null && deductsPtd(l.deducts)),
        }),
      ),
    );
    return { totals: fullSupply(row, deducted), advanceDeductions };
  },
);
