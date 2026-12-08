/**
 * DPFDP7, the personal income tax return (version 01.01.02, tax years 2024 and 2025) for a sole
 * trader whose only income is §7 self-employment, with Příloha č. 1. Income and expenses are
 * the Profit report's CZK figures (net of VAT, by issue date), not cash received. The
 * taxpayer still adds the NACE code, months of activity, advances and other income in EPO.
 */
import type { TaxExportWarning } from "@kvitbit/domain/contract";
import { czk } from "../compute";
import { isCorrective, reasonRecords } from "./correction";
import { type DpfoDifference, dpfoDifference } from "./dpfdp7Difference";
import { type Attachment1, attachment1, type DpfoTax, dpfoTax, dpfoYearSupported } from "./dpfoTax";
import { amountLine, type EpoBuilder, type EpoContext } from "./model";
import { dpfoTaxpayerAttrs } from "./party";
import { amount2, integerText, nonZero, veta, type XmlAttr, type XmlElement } from "./xml";

const vetaD = (ctx: EpoContext, tax: DpfoTax, difference: DpfoDifference): XmlElement => {
  const afterCredits = integerText(tax.afterCredits);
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
    ["uhrn_slevy35ba", integerText(tax.credit)],
    ["da_slevy35ba", afterCredits],
    ["da_slevy35c", afterCredits],
    ["kc_dan_celk", afterCredits],
    ["kc_dan_po_db", afterCredits],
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

const vetaS = (tax: DpfoTax): XmlElement =>
  veta("VetaS", [
    ["kc_zdsniz", integerText(tax.base)],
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

const vetaT = (a1: Attachment1): XmlElement =>
  veta("VetaT", [
    ...expenseModeAttrs(a1),
    ["kc_prij7", integerText(a1.revenue)],
    ["kc_vyd7", integerText(a1.expenses)],
    ["kc_hosp_rozd", integerText(a1.base)],
    ["kc_zd7p", integerText(a1.base)],
  ]);

const yearWarnings = (ctx: EpoContext): ReadonlyArray<TaxExportWarning> =>
  dpfoYearSupported(ctx.query.period.year)
    ? []
    : [{ code: "dpfo_year_unsupported", severity: "error" }];

const expenseWarnings = (ctx: EpoContext, a1: Attachment1): ReadonlyArray<TaxExportWarning> => {
  if (a1.capped !== null) {
    return [{ code: "flat_rate_cap_applied", severity: "info", amount: czk(a1.capped) }];
  }
  const { incompleteExpenses } = ctx.income;
  return ctx.query.expenseMode === "actual" && incompleteExpenses > 0
    ? [{ code: "incomplete_expenses", severity: "warning", count: incompleteExpenses }]
    : [];
};

export const dpfdp7: EpoBuilder = (ctx) => {
  const a1 = attachment1(ctx.income, ctx.query.expenseMode);
  const tax = dpfoTax(a1.base, ctx.query.period.year);
  const difference = dpfoDifference(ctx, tax);
  return {
    vety: [
      vetaD(ctx, tax, difference),
      veta("VetaP", dpfoTaxpayerAttrs(ctx.taxpayer, ctx.query.workplace)),
      vetaO(a1, tax),
      vetaS(tax),
      // kc_zd7 is filled, so Příloha č. 1 (VetaT) and priloha1="1" are required.
      veta("VetaB", [["priloha1", "1"]]),
      vetaT(a1),
      ...(isCorrective(ctx) ? reasonRecords(ctx.query.correction.reason) : []),
    ],
    summary: [
      amountLine("income", a1.revenue),
      amountLine("expenses", a1.expenses),
      amountLine("tax_base", tax.base),
      amountLine("tax_base_rounded", tax.rounded),
      amountLine("tax", tax.taxWhole),
      amountLine("tax_after_credits", tax.afterCredits),
      ...difference.summary,
    ],
    warnings: [
      ...yearWarnings(ctx),
      { code: "dpfo_accrual_basis", severity: "warning" },
      { code: "dpfo_complete_in_epo", severity: "info" },
      ...expenseWarnings(ctx, a1),
      ...difference.warnings,
    ],
  };
};
