/**
 * DPFDP7 dodatečné (D) and dodatečné/opravné (E) returns: the whole return recalculated, plus
 * ř.78-80 (last known tax, tax found under §141 daňový řád = ř.77 or −ř.77a, their difference) and, when
 * a loss is involved, ř.81-83 for the loss (ř.82 = ř.61). EPO recalculates ř.79/80 once the
 * taxpayer completes the return there.
 */
import type { TaxExportWarning, TaxSummaryLine } from "@kvitbit/domain/contract";
import * as BigDecimal from "effect/BigDecimal";
import * as Fn from "effect/Function";
import { isCorrective, reasonLines, triggerAttrs } from "./correction";
import type { DpfoTax } from "./dpfoTax";
import { amountLine, type Dpfdp7Query, type EpoContext } from "./model";
import { integerText, type XmlAttr } from "./xml";

const whole = (value: number) => BigDecimal.fromBigInt(BigInt(value));

const figures = (ctx: EpoContext<Dpfdp7Query>, tax: DpfoTax) => {
  const { lastKnownTax, lastKnownLoss } = ctx.query.correction;
  const lastTax = whole(lastKnownTax ?? 0);
  const lastLoss = whole(lastKnownLoss);
  return {
    lastTax,
    taxDifference: BigDecimal.subtract(tax.finalTax, lastTax),
    lastLoss,
    lossDifference: BigDecimal.subtract(tax.loss, lastLoss),
    withLoss: lastKnownLoss > 0 || !BigDecimal.isZero(tax.loss),
  };
};

/** ř.78-83 for VetaD; nothing on a řádné/opravné return. */
const differenceAttrs = (ctx: EpoContext<Dpfdp7Query>, tax: DpfoTax): ReadonlyArray<XmlAttr> => {
  const f = figures(ctx, tax);
  const loss: ReadonlyArray<XmlAttr> = f.withLoss
    ? [
        ["kc_pzzt", integerText(f.lastLoss)],
        ["kc_zjizt", integerText(tax.loss)],
        ["kc_rozdil_zt", integerText(f.lossDifference)],
      ]
    : [];
  return [
    ...triggerAttrs(ctx),
    ["kc_pzdp", integerText(f.lastTax)],
    ["kc_zjidp", integerText(tax.finalTax)],
    ["kc_rozdil_dp", integerText(f.taxDifference)],
    ...loss,
  ];
};

// §141(2) and (4): a lower tax, a higher loss or no change at all needs the reasons attached.
const needsReason = (taxDifference: BigDecimal.BigDecimal, lossDifference: BigDecimal.BigDecimal) =>
  BigDecimal.isNegative(taxDifference) ||
  BigDecimal.isPositive(lossDifference) ||
  (BigDecimal.isZero(taxDifference) && BigDecimal.isZero(lossDifference));

const differenceWarnings = (
  ctx: EpoContext<Dpfdp7Query>,
  tax: DpfoTax,
): ReadonlyArray<TaxExportWarning> => {
  const f = figures(ctx, tax);
  const warnings: Array<TaxExportWarning> = [
    { code: "dpfo_difference_provisional", severity: "info" },
  ];
  if (ctx.query.correction.lastKnownTax === undefined) {
    warnings.push({ code: "last_known_tax_required", severity: "error" });
  }
  if (
    needsReason(f.taxDifference, f.lossDifference) &&
    reasonLines(ctx.query.correction.reason).length === 0
  ) {
    warnings.push({ code: "supplementary_reason_missing", severity: "warning" });
  }
  return warnings;
};

export interface DpfoDifference {
  /** ř.78-83 for VetaD. */
  readonly attrs: ReadonlyArray<XmlAttr>;
  readonly summary: ReadonlyArray<TaxSummaryLine>;
  readonly warnings: ReadonlyArray<TaxExportWarning>;
}

const NONE: DpfoDifference = { attrs: [], summary: [], warnings: [] };

/** What a dodatečné return adds to the regular one; nothing on a řádné/opravné return. */
export const dpfoDifference: {
  (tax: DpfoTax): (ctx: EpoContext<Dpfdp7Query>) => DpfoDifference;
  (ctx: EpoContext<Dpfdp7Query>, tax: DpfoTax): DpfoDifference;
} = Fn.dual(
  2,
  (ctx: EpoContext<Dpfdp7Query>, tax: DpfoTax): DpfoDifference =>
    isCorrective(ctx)
      ? {
          attrs: differenceAttrs(ctx, tax),
          summary: [amountLine("tax_difference", figures(ctx, tax).taxDifference)],
          warnings: differenceWarnings(ctx, tax),
        }
      : NONE,
);
