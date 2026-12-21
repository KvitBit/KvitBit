/**
 * DPFDP7, the personal income tax return (version 01.01.02, tax years 2024 and 2025) for a sole
 * trader whose only income is §7 self-employment, with Příloha č. 1. Income and expenses are
 * the Profit report's CZK figures (net of VAT, by issue date), not cash received. The optional
 * Tax Profile adds deductions, credits, children, advances, CZ-NACE and months of activity;
 * without it the taxpayer enters them in EPO. Other income is always entered in EPO.
 */
import type {
  TaxExportProfileUse,
  TaxExportWarning,
  TaxSummaryLine,
} from "@kvitbit/domain/contract";
import * as BigDecimal from "effect/BigDecimal";
import { ZERO } from "../../../engines/decimal";
import { czk } from "../compute";
import { isCorrective, reasonRecords } from "./correction";
import { type DpfoDifference, dpfoDifference } from "./dpfdp7Difference";
import {
  activityAttrs,
  benefitAndPaymentAttrs,
  childRecords,
  creditRowAttrs,
  deductionAttrs,
  type ReliefXml,
  withProfileTaxpayer,
} from "./dpfdp7Relief";
import { type DpfoRelief, dpfoRelief } from "./dpfoRelief";
import { type Attachment1, attachment1, type DpfoTax, dpfoTax, dpfoYearSupported } from "./dpfoTax";
import { amountLine, type Dpfdp7Query, type EpoBuilder, type EpoContext } from "./model";
import { dpfoTaxpayerAttrs } from "./party";
import { amount2, integerText, nonZero, veta, type XmlAttr, type XmlElement } from "./xml";

const vetaD = (
  ctx: EpoContext<Dpfdp7Query>,
  x: ReliefXml,
  difference: DpfoDifference,
): XmlElement => {
  const { tax } = x;
  return veta("VetaD", [
    ["dokument", "DP7"],
    ["k_uladis", "DPF"],
    ["dap_typ", ctx.query.filingType],
    ["rok", String(ctx.query.period.year)],
    ["audit", "N"],
    ["pln_moc", "N"],
    ["c_ufo_cil", ctx.query.office],
    ["da_slezap", amount2(tax.tax)],
    ["da_celod13", integerText(tax.taxWhole)],
    ["kc_dztrata", nonZero(tax.loss, integerText)],
    ["kc_op15_1a", integerText(tax.credit)],
    ...creditRowAttrs(x),
    ["uhrn_slevy35ba", integerText(tax.credits)],
    ["da_slevy35ba", integerText(tax.afterCredits)],
    ["da_slevy35c", integerText(tax.afterChildCredit)],
    ["kc_dan_celk", integerText(tax.afterChildCredit)],
    ["kc_dan_po_db", integerText(tax.taxAfterBonus)],
    ...benefitAndPaymentAttrs(x),
    ...difference.attrs,
  ]);
};

const vetaO = (a1: Attachment1, tax: DpfoTax): XmlElement =>
  veta("VetaO", [
    ["kc_zd7", integerText(a1.base)],
    ["kc_uhrn", integerText(a1.base)],
    ["kc_zakldan23", integerText(tax.base)],
    ["kc_zakldan", integerText(tax.base)],
  ]);

const vetaS = (tax: DpfoTax, relief: DpfoRelief): XmlElement =>
  veta("VetaS", [
    ...deductionAttrs(relief),
    ["kc_zdsniz", integerText(tax.reduced)],
    ["kc_zdzaokr", integerText(tax.rounded)],
    ["da_dan16", amount2(tax.tax)],
  ]);

// Daňová evidence and flat-rate expenses exclude each other (critical check on `vyd7proc`).
const expenseModeAttrs = (a1: Attachment1): ReadonlyArray<XmlAttr> => {
  if (a1.flat === null) {
    return [
      ["uc_soust", "1"],
      ["vyd7proc", "N"],
    ];
  }
  const revenue = integerText(a1.revenue);
  const expenses = integerText(a1.expenses);
  return [
    ["vyd7proc", "A"],
    ["pr_sazba", String(a1.flat.percent)],
    ["pr_prij7", revenue],
    ["pr_vyd7", expenses],
    ["celk_pr_prij7", revenue],
    ["celk_pr_vyd7", expenses],
  ];
};

const vetaT = (x: ReliefXml, a1: Attachment1): XmlElement =>
  veta("VetaT", [
    ...activityAttrs(x),
    ...expenseModeAttrs(a1),
    ["kc_prij7", integerText(a1.revenue)],
    ["kc_vyd7", integerText(a1.expenses)],
    ["kc_hosp_rozd", integerText(a1.base)],
    ["kc_zd7p", integerText(a1.base)],
  ]);

const yearWarnings = (ctx: EpoContext<Dpfdp7Query>): ReadonlyArray<TaxExportWarning> =>
  dpfoYearSupported(ctx.query.period.year)
    ? []
    : [{ code: "dpfo_year_unsupported", severity: "error" }];

const expenseWarnings = (
  ctx: EpoContext<Dpfdp7Query>,
  a1: Attachment1,
): ReadonlyArray<TaxExportWarning> => {
  if (a1.capped !== null) {
    return [{ code: "flat_rate_cap_applied", severity: "info", amount: czk(a1.capped) }];
  }
  const { incompleteExpenses } = ctx.income;
  return ctx.query.expenseMode === "actual" && incompleteExpenses > 0
    ? [{ code: "incomplete_expenses", severity: "warning", count: incompleteExpenses }]
    : [];
};

const reliefWarnings = (tax: DpfoTax, relief: DpfoRelief): ReadonlyArray<TaxExportWarning> => [
  relief.applied
    ? { code: "dpfo_profile_applied", severity: "info" }
    : { code: "dpfo_complete_in_epo", severity: "info" },
  ...relief.warnings,
  ...(tax.bonusWithheld ? [{ code: "tax_bonus_income_test", severity: "warning" } as const] : []),
];

const optionalLine = (key: TaxSummaryLine["key"], value: BigDecimal.BigDecimal) =>
  BigDecimal.isZero(value) ? [] : [amountLine(key, value)];

/** The profile's headline figures; none without a profile. */
const reliefSummary = (tax: DpfoTax, relief: DpfoRelief): ReadonlyArray<TaxSummaryLine> =>
  relief.applied
    ? [
        ...optionalLine("deductions", tax.deductions),
        amountLine("tax_credits", tax.credits),
        ...optionalLine("child_benefit", tax.childBenefit),
        ...optionalLine("tax_bonus", tax.bonusAfterTax),
        ...optionalLine("advances_paid", tax.advances),
        amountLine("tax_balance", tax.balance),
      ]
    : [];

const profileUse = (ctx: EpoContext<Dpfdp7Query>): TaxExportProfileUse => {
  const profile = ctx.taxProfile;
  if (profile === null) return { applied: false };
  return {
    applied: true,
    officeCode: profile.officeCode,
    workplaceCode: profile.workplaceCode,
    expenseMode: profile.defaultExpenseMode,
  };
};

export const dpfdp7: EpoBuilder<"DPFDP7"> = (ctx) => {
  const a1 = attachment1(ctx.income, ctx.query.expenseMode);
  const year = ctx.query.period.year;
  const relief = dpfoRelief({
    profile: ctx.taxProfile,
    year,
    base: BigDecimal.max(a1.base, ZERO),
    revenue: a1.revenue,
  });
  const tax = dpfoTax({ partialBase: a1.base, year, relief });
  const x: ReliefXml = { profile: ctx.taxProfile, relief, tax, year };
  const difference = dpfoDifference(ctx, tax);
  const taxpayer = dpfoTaxpayerAttrs(ctx.taxpayer, ctx.query.workplace);
  return {
    form: "DPFDP7",
    vety: [
      vetaD(ctx, x, difference),
      veta("VetaP", withProfileTaxpayer(taxpayer, ctx.taxProfile)),
      vetaO(a1, tax),
      vetaS(tax, relief),
      ...childRecords(relief),
      // kc_zd7 is filled, so Příloha č. 1 (VetaT) and priloha1="1" are required.
      veta("VetaB", [["priloha1", "1"]]),
      vetaT(x, a1),
      ...(isCorrective(ctx) ? reasonRecords(ctx.query.correction.reason) : []),
    ],
    summary: [
      amountLine("income", a1.revenue),
      amountLine("expenses", a1.expenses),
      amountLine("tax_base", tax.base),
      amountLine("tax_base_rounded", tax.rounded),
      amountLine("tax", tax.taxWhole),
      amountLine("tax_after_credits", tax.afterCredits),
      ...reliefSummary(tax, relief),
      ...difference.summary,
    ],
    warnings: [
      ...yearWarnings(ctx),
      { code: "dpfo_accrual_basis", severity: "warning" },
      ...reliefWarnings(tax, relief),
      ...expenseWarnings(ctx, a1),
      ...difference.warnings,
    ],
    taxProfile: profileUse(ctx),
  };
};
