/**
 * The §7 income tax arithmetic behind DPFDP7: Příloha č. 1 (ř. 101-113) and the base, tax,
 * credit and payment rows of the return (ř. 37-91) for a sole trader with no other income and
 * no prior losses. Deductions, credits, the child benefit and advances come from the Tax
 * Profile (`DpfoRelief`); without one they are zero. Every `kc_*` row is whole CZK; ř. 57 keeps
 * two decimals.
 */
import type { IncomeExpenseMode } from "@kvitbit/domain/contract";
import * as BigDecimal from "effect/BigDecimal";
import * as Fn from "effect/Function";
import { HUNDRED, ZERO } from "../../../engines/decimal";
import { bonusOf, type DpfoRelief, NO_RELIEF } from "./dpfoRelief";
import type { EpoIncome } from "./model";
import { hundredsDown, roundWhole, roundWholeDown, roundWholeUp } from "./xml";

const dec = (value: string) => BigDecimal.fromStringUnsafe(value);

interface DpfoYear {
  /** 36× the average wage: the 23 % band starts above it (§16). */
  readonly threshold: BigDecimal.BigDecimal;
  /** Základní sleva na poplatníka (§35ba(1)(a)), ř. 64. */
  readonly credit: BigDecimal.BigDecimal;
}

const LATEST_YEAR: DpfoYear = { threshold: dec("1676052"), credit: dec("30840") };

/** Tax years DPFDP7 01.01.02 accepts ("rok DAP může být pouze 2024 nebo 2025"). */
const DPFO_YEARS: ReadonlyMap<number, DpfoYear> = new Map([
  [2024, { threshold: dec("1582812"), credit: dec("30840") }],
  [2025, LATEST_YEAR],
]);

export const dpfoYearSupported = (year: number): boolean => DPFO_YEARS.has(year);

/** The year's constants; an unsupported year falls back to the latest known. */
const dpfoYear = (year: number): DpfoYear => DPFO_YEARS.get(year) ?? LATEST_YEAR;

export type FlatMode = Exclude<IncomeExpenseMode, "actual">;

interface FlatRate {
  readonly percent: number;
  /** §7(7): the flat-rate expenses may not exceed this amount. */
  readonly cap: BigDecimal.BigDecimal;
}

const FLAT_RATES: Readonly<Record<FlatMode, FlatRate>> = {
  flat_80: { percent: 80, cap: dec("1600000") },
  flat_60: { percent: 60, cap: dec("1200000") },
  flat_40: { percent: 40, cap: dec("800000") },
  flat_30: { percent: 30, cap: dec("600000") },
};

const max0 = (value: BigDecimal.BigDecimal) => (BigDecimal.isNegative(value) ? ZERO : value);

/** Příloha č. 1 for one tax year. */
export interface Attachment1 {
  /** ř. 101 `kc_prij7`. */
  readonly revenue: BigDecimal.BigDecimal;
  /** ř. 102 `kc_vyd7`. */
  readonly expenses: BigDecimal.BigDecimal;
  /** ř. 104 = ř. 113 `kc_zd7p`: the §7 partial base, negative for a loss. */
  readonly base: BigDecimal.BigDecimal;
  /** The flat rate in use, or null for actual expenses (daňová evidence). */
  readonly flat: FlatRate | null;
  /** The statutory cap when it limited the flat-rate expenses. */
  readonly capped: BigDecimal.BigDecimal | null;
}

interface Expenses {
  readonly expenses: BigDecimal.BigDecimal;
  readonly flat: FlatRate | null;
  readonly capped: BigDecimal.BigDecimal | null;
}

// Flat-rate expenses round down, so they never exceed the percentage of income.
const flatExpenses = (revenue: BigDecimal.BigDecimal, flat: FlatRate): Expenses => {
  const share = revenue.pipe(
    max0,
    BigDecimal.multiply(BigDecimal.fromBigInt(BigInt(flat.percent))),
    BigDecimal.divideUnsafe(HUNDRED),
  );
  const full = roundWholeDown(share);
  const over = BigDecimal.isGreaterThan(full, flat.cap);
  return { expenses: over ? flat.cap : full, flat, capped: over ? flat.cap : null };
};

const expensesOf = (
  income: EpoIncome,
  revenue: BigDecimal.BigDecimal,
  mode: IncomeExpenseMode,
): Expenses =>
  mode === "actual"
    ? { expenses: roundWhole(income.expenses), flat: null, capped: null }
    : flatExpenses(revenue, FLAT_RATES[mode]);

export const attachment1: {
  (mode: IncomeExpenseMode): (income: EpoIncome) => Attachment1;
  (income: EpoIncome, mode: IncomeExpenseMode): Attachment1;
} = Fn.dual(2, (income: EpoIncome, mode: IncomeExpenseMode): Attachment1 => {
  const revenue = roundWhole(income.revenue);
  const { expenses, flat, capped } = expensesOf(income, revenue, mode);
  return { revenue, expenses, base: BigDecimal.subtract(revenue, expenses), flat, capped };
});

/** The return's rows from the §7 partial base and the profile's relief. */
export interface DpfoTax {
  /** ř. 42 and 45 (`kc_zakldan23`, `kc_zakldan`): a loss gives 0. */
  readonly base: BigDecimal.BigDecimal;
  /** ř. 54 `kc_odcelk`. */
  readonly deductions: BigDecimal.BigDecimal;
  /** ř. 55 `kc_zdsniz`: the base less the deductions, never below 0. */
  readonly reduced: BigDecimal.BigDecimal;
  /** ř. 56 `kc_zdzaokr`: down to whole hundreds. */
  readonly rounded: BigDecimal.BigDecimal;
  /** ř. 57 and 58 (`da_dan16`, `da_slezap`): 15 % up to the threshold, 23 % above. */
  readonly tax: BigDecimal.BigDecimal;
  /** ř. 60 `da_celod13`: rounded up to whole CZK. */
  readonly taxWhole: BigDecimal.BigDecimal;
  /** ř. 61 `kc_dztrata`: the loss without its sign, rounded up. */
  readonly loss: BigDecimal.BigDecimal;
  /** ř. 64 `kc_op15_1a`. */
  readonly credit: BigDecimal.BigDecimal;
  /** ř. 70 `uhrn_slevy35ba`: ř. 64 plus the profile's §35ba credits. */
  readonly credits: BigDecimal.BigDecimal;
  /** ř. 71 `da_slevy35ba`: the tax after the credits, never below 0. */
  readonly afterCredits: BigDecimal.BigDecimal;
  /** ř. 72 `kc_dazvyhod`. */
  readonly childBenefit: BigDecimal.BigDecimal;
  /** ř. 73 `kc_slevy35c`: the benefit used as a credit, at most ř. 71. */
  readonly childCredit: BigDecimal.BigDecimal;
  /** ř. 74 and 75 (`da_slevy35c`, `kc_dan_celk`). */
  readonly afterChildCredit: BigDecimal.BigDecimal;
  /** ř. 76 `kc_danbonus`: the rest of the benefit, paid out from 100 CZK. */
  readonly bonus: BigDecimal.BigDecimal;
  /** True when a bonus of 100 CZK or more was left out for the §35c(4) income test. */
  readonly bonusWithheld: boolean;
  /** ř. 77 `kc_dan_po_db` and ř. 77a `kc_db_po_odpd`. */
  readonly taxAfterBonus: BigDecimal.BigDecimal;
  readonly bonusAfterTax: BigDecimal.BigDecimal;
  /** ř. 79 `kc_zjidp` on a dodatečné return: ř. 77, or ř. 77a as a negative tax. */
  readonly finalTax: BigDecimal.BigDecimal;
  /** ř. 84 + 85 + 86. */
  readonly advances: BigDecimal.BigDecimal;
  /** ř. 91 `kc_zbyvpred`: positive to pay, negative overpaid. */
  readonly balance: BigDecimal.BigDecimal;
}

const LOWER_RATE = dec("0.15");
const UPPER_RATE = dec("0.23");

const bandedTax = (rounded: BigDecimal.BigDecimal, threshold: BigDecimal.BigDecimal) => {
  const lower = BigDecimal.min(rounded, threshold);
  const upper = rounded.pipe(BigDecimal.subtract(threshold), max0);
  return lower.pipe(
    BigDecimal.multiply(LOWER_RATE),
    BigDecimal.sum(BigDecimal.multiply(upper, UPPER_RATE)),
    BigDecimal.normalize,
  );
};

/** ř. 72-77a: the child benefit first lowers the tax, the rest is a bonus (§35c). */
const childRows = (afterCredits: BigDecimal.BigDecimal, relief: DpfoRelief) => {
  const childBenefit = relief.children.total;
  const childCredit = BigDecimal.min(childBenefit, afterCredits);
  const afterChildCredit = BigDecimal.subtract(afterCredits, childCredit);
  const { bonus, withheld } = bonusOf({
    raw: BigDecimal.subtract(childBenefit, childCredit),
    relief,
  });
  const taxAfterBonus = afterChildCredit.pipe(BigDecimal.subtract(bonus), max0);
  const bonusAfterTax = bonus.pipe(BigDecimal.subtract(afterChildCredit), max0);
  return {
    childBenefit,
    childCredit,
    afterChildCredit,
    bonus,
    bonusWithheld: withheld,
    taxAfterBonus,
    bonusAfterTax,
    finalTax: BigDecimal.subtract(taxAfterBonus, bonusAfterTax),
  };
};

/** The tax rows for a §7 partial base in a tax year, with the profile's relief. */
export interface DpfoTaxInput {
  /** ř. 113, negative for a loss. */
  readonly partialBase: BigDecimal.BigDecimal;
  readonly year: number;
  readonly relief?: DpfoRelief;
}

export const dpfoTax = ({ partialBase, year, relief = NO_RELIEF }: DpfoTaxInput): DpfoTax => {
  const { threshold, credit } = dpfoYear(year);
  const base = max0(partialBase);
  const deductions = relief.deductions.total;
  const reduced = base.pipe(BigDecimal.subtract(deductions), max0);
  const rounded = hundredsDown(reduced);
  const tax = bandedTax(rounded, threshold);
  const taxWhole = roundWholeUp(tax);
  const credits = BigDecimal.sum(credit, relief.credits.total);
  const afterCredits = taxWhole.pipe(BigDecimal.subtract(credits), max0);
  const children = childRows(afterCredits, relief);
  const advances = relief.advances.total;
  return {
    base,
    deductions,
    reduced,
    rounded,
    tax,
    taxWhole,
    loss: partialBase.pipe(BigDecimal.min(ZERO), BigDecimal.negate, roundWholeUp),
    credit,
    credits,
    afterCredits,
    ...children,
    advances,
    balance: BigDecimal.subtract(children.finalTax, advances),
  };
};
