/**
 * Which ledger rows the VAT return (DPHDP3) and the control statement (DPHKH1) report, shared so
 * KH section C reconciles with the return: ř.40/41 and B2+B3 cover the same purchases.
 */
import type { TaxExportWarning } from "@kvitbit/domain/contract";
import * as EffectArray from "effect/Array";
import * as BigDecimal from "effect/BigDecimal";
import { roundAt } from "../../../engines/decimal";
import type { EpoAmounts, EpoInputLine, EpoPurchase, EpoSale } from "./ledger";
import type { EpoContext } from "./model";
import { vatTaxpayerAttrs } from "./party";
import { amount2, veta, type XmlElement } from "./xml";

export const purchaseIdentity = (p: EpoPurchase) => ({
  expenseId: p.id,
  supplierName: p.supplier.name,
  supplierDocumentNumber: p.supplierDocumentNumber,
  taxPoint: p.taxPoint,
});

export const assessedAmounts = (line: EpoAmounts) => ({
  baseCzk: amount2(line.base),
  taxCzk: amount2(line.vat),
});

const nonZero = (value: BigDecimal.BigDecimal) => !BigDecimal.isZero(value);

/** A base or VAT amount that is not zero. */
export const hasAmounts = (a: EpoAmounts): boolean => nonZero(a.base) || nonZero(a.vat);

/** A sale with 21 % or 12 % output (KH A4/A5, DPHDP3 ř.1/2). */
export const hasOutput = (s: EpoSale): boolean => hasAmounts(s.standard) || hasAmounts(s.reduced);

/** A purchase whose VAT the Workspace self-assesses (DPHDP3 ř.3-13, KH A2/B1). */
export const hasSelfAssessed = (p: EpoPurchase): boolean =>
  hasAmounts(p.selfAssessedStandard) || hasAmounts(p.selfAssessedReduced);

/** One blocking check per self-assessed purchase whose supplier's state is unknown. */
export const unknownOrigins = (
  purchases: ReadonlyArray<EpoPurchase>,
): ReadonlyArray<TaxExportWarning> =>
  EffectArray.flatMap(purchases, (p) =>
    p.supplier.origin === "unknown" && hasSelfAssessed(p)
      ? [{ code: "unknown_supplier_origin", severity: "error", subject: p.label }]
      : [],
  );

/** A purchase whose domestic input VAT is claimed as a deduction (DPHDP3 ř.40/41, KH B2/B3). */
export const claimsInput = (p: EpoPurchase): boolean =>
  nonZero(p.standard.deductible) || nonZero(p.reduced.deductible);

/** A purchase whose self-assessed VAT is also claimed as a deduction (DPHDP3 ř.43/44). */
export const claimsSelfAssessed = (p: EpoPurchase): boolean =>
  nonZero(p.selfAssessedStandard.deductible) || nonZero(p.selfAssessedReduced.deductible);

/**
 * What a claimed input line reports: the deductible VAT and its base. Under §75 (part private
 * use) both forms carry the proportional base and VAT (KH metodika 2024, B.2 "Použit poměr").
 */
export const claimedAmounts = (line: EpoInputLine): EpoAmounts => ({
  base:
    BigDecimal.isZero(line.vat) || BigDecimal.equals(line.vat, line.deductible)
      ? line.base
      : line.base.pipe(
          BigDecimal.multiply(line.deductible),
          BigDecimal.divideUnsafe(line.vat),
          roundAt(2),
        ),
  vat: line.deductible,
});

/** `VetaP` of DPHDP3 and DPHKH1 (both carry the contact attributes). */
export const taxpayerRecord = (ctx: EpoContext): XmlElement =>
  veta(
    "VetaP",
    vatTaxpayerAttrs(ctx.taxpayer, {
      office: ctx.query.office,
      workplace: ctx.query.workplace,
      subjectType: ctx.query.subjectType,
      contact: true,
    }),
  );
