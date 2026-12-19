/**
 * Pure BigDecimal expense-VAT figures calculator (core-ports 4.7): supplier buckets,
 * self-assessed reverse-charge / intra-EU acquisition buckets, FX conversion to CZK, and
 * input VAT deductibility coefficient (§76).
 */

import * as EffectArray from "effect/Array";
import * as BigDecimal from "effect/BigDecimal";
import * as Order from "effect/Order";
import * as Schema from "effect/Schema";
import { VatBreakdown, VatBucket } from "../shared";
import { type CurrencyCode, IsoDate, type VatTreatment } from "../vocabulary";
import { divideRound, HUNDRED, roundAt, sumAll, ZERO } from "./decimal";
import { Fx, type FxRate } from "./fx";
import { TREATMENTS, VatMath } from "./vat";

export type ExpenseSelfAssessedTreatment = "standard" | "reduced";

export interface ExpenseVatLine {
  readonly treatment: VatTreatment;
  readonly base: BigDecimal.BigDecimal;
  readonly vat: BigDecimal.BigDecimal;
  readonly selfAssessed: ExpenseSelfAssessedTreatment | null;
}

export interface ExpenseFiguresInput {
  readonly currency: CurrencyCode;
  readonly total: BigDecimal.BigDecimal;
  readonly taxPoint: IsoDate;
  readonly vatLines: ReadonlyArray<ExpenseVatLine>;
  readonly deductiblePercent: number;
  readonly fx: FxRate | null;
}

export const ExpenseFx = Schema.Struct({
  rate: Schema.BigDecimal,
  quantity: Schema.Int,
  fixingDate: Schema.NullOr(IsoDate),
  source: Schema.Literals(["cnb", "manual"]),
});

/** Figures derived when a complete Expense is saved; single source of truth shared with core. */
export const ExpenseFigures = Schema.Struct({
  taxPoint: IsoDate,
  /** Supplier figures, one bucket per (treatment, ratePercent); vatCzk filled for non-CZK. */
  totals: VatBreakdown,
  /** reverse_charge and exempt_intra_eu_goods buckets as the recipient self-assesses them. */
  selfAssessed: Schema.Array(VatBucket),
  fx: Schema.NullOr(ExpenseFx),
  totalCzk: Schema.BigDecimal,
  deductibleVat: Schema.BigDecimal,
  deductibleVatCzk: Schema.BigDecimal,
});
export type ExpenseFigures = typeof ExpenseFigures.Type;
export type ExpenseFiguresResult = ExpenseFigures;

/** Treatments whose recipient self-assesses the VAT. */
const SELF_ASSESSED: ReadonlySet<VatTreatment> = new Set([
  "reverse_charge",
  "exempt_intra_eu_goods",
]);

const byTreatment = <A>(entries: ReadonlyArray<readonly [VatTreatment, A]>) =>
  EffectArray.sort(
    entries,
    Order.mapInput(Order.Number, (entry: readonly [VatTreatment, A]) =>
      TREATMENTS.indexOf(entry[0]),
    ),
  );

const czkOf = (amount: BigDecimal.BigDecimal, fx: FxRate | null) =>
  fx === null ? amount : Fx.toCzk(amount, fx);

/** The buckets of the supplier's lines: one per treatment (one rate per tax point), summed as entered. */
const supplierBuckets = (
  lines: ReadonlyArray<ExpenseVatLine>,
  total: BigDecimal.BigDecimal,
  taxPoint: IsoDate,
  fx: FxRate | null,
): ReadonlyArray<VatBucket> => {
  const foreign = fx !== null;
  if (lines.length === 0) {
    return [
      {
        treatment: "outside_scope",
        ratePercent: ZERO,
        base: total,
        vat: ZERO,
        gross: total,
        vatCzk: foreign ? ZERO : null,
      },
    ];
  }
  const groups = new Map<
    VatTreatment,
    { base: BigDecimal.BigDecimal; vat: BigDecimal.BigDecimal }
  >();
  for (const line of lines) {
    const g = groups.get(line.treatment) ?? { base: ZERO, vat: ZERO };
    groups.set(line.treatment, {
      base: BigDecimal.sum(g.base, line.base),
      vat: BigDecimal.sum(g.vat, line.vat),
    });
  }
  return EffectArray.map(byTreatment([...groups]), ([treatment, g]) => ({
    treatment,
    ratePercent: VatMath.rateFor(treatment, taxPoint),
    base: BigDecimal.normalize(g.base),
    vat: BigDecimal.normalize(g.vat),
    gross: g.base.pipe(BigDecimal.sum(g.vat), BigDecimal.normalize),
    vatCzk: foreign ? czkOf(g.vat, fx) : null,
  }));
};

/** Self-assessment: VAT the recipient computes on the base, rounded once per bucket (#377). */
const selfAssessedBuckets = (
  lines: ReadonlyArray<ExpenseVatLine>,
  taxPoint: IsoDate,
  fx: FxRate | null,
): ReadonlyArray<VatBucket> => {
  const groups = new Map<
    string,
    { treatment: VatTreatment; as: ExpenseSelfAssessedTreatment; base: BigDecimal.BigDecimal }
  >();
  for (const line of lines) {
    if (!SELF_ASSESSED.has(line.treatment)) continue;
    const as = line.selfAssessed ?? "standard";
    const key = `${line.treatment}/${as}`;
    const g = groups.get(key) ?? { treatment: line.treatment, as, base: ZERO };
    groups.set(key, { ...g, base: BigDecimal.sum(g.base, line.base) });
  }
  const ordered = [...groups.values()].sort((a, b) => {
    const cmp = TREATMENTS.indexOf(a.treatment) - TREATMENTS.indexOf(b.treatment);
    if (cmp !== 0) return cmp;
    if (a.as === b.as) return 0;
    return a.as === "standard" ? -1 : 1;
  });
  return EffectArray.map(ordered, ({ treatment, as, base }) => {
    const ratePercent = VatMath.rateFor(as, taxPoint);
    const vat = base.pipe(BigDecimal.multiply(ratePercent), divideRound(HUNDRED, 2));
    return {
      treatment,
      ratePercent,
      base: BigDecimal.normalize(base),
      vat,
      gross: base.pipe(BigDecimal.sum(vat), BigDecimal.normalize),
      vatCzk: fx === null ? null : czkOf(vat, fx),
    };
  });
};

/** Derived VAT, CZK, self-assessed, and deductible figures for a complete Expense. */
export const computeExpenseFigures = (input: ExpenseFiguresInput): ExpenseFiguresResult => {
  const { currency, total, taxPoint, vatLines, deductiblePercent, fx } = input;
  const totals = VatMath.fromBuckets(supplierBuckets(vatLines, total, taxPoint, fx), currency);
  const selfAssessed = selfAssessedBuckets(vatLines, taxPoint, fx);
  const claimable = BigDecimal.sum(
    totals.vat.amount,
    sumAll(EffectArray.map(selfAssessed, (b) => b.vat)),
  );
  const claimableCzk =
    fx === null
      ? claimable
      : BigDecimal.sum(
          sumAll(EffectArray.map(totals.buckets, (b) => b.vatCzk ?? ZERO)),
          sumAll(EffectArray.map(selfAssessed, (b) => b.vatCzk ?? ZERO)),
        );
  const share = (amount: BigDecimal.BigDecimal) =>
    amount.pipe(
      BigDecimal.multiply(BigDecimal.fromBigInt(BigInt(deductiblePercent))),
      divideRound(HUNDRED, 2),
    );
  return {
    taxPoint,
    totals,
    selfAssessed,
    fx,
    totalCzk: roundAt(czkOf(total, fx), 2),
    deductibleVat: share(claimable),
    deductibleVatCzk: share(claimableCzk),
  };
};

export const ExpenseMath = {
  supplierBuckets,
  selfAssessedBuckets,
  computeFigures: computeExpenseFigures,
} as const;
