/**
 * The §7 income tax arithmetic behind DPFDP7: Příloha č. 1 (ř. 101-113) and the base, tax and
 * credit rows of the return (ř. 37-77) for a sole trader with no other income, no deductions,
 * no prior losses and no child credit. Every `kc_*` row is whole CZK; ř. 57 keeps two decimals.
 */
import type { IncomeExpenseMode } from "@kvitbit/domain/contract";
import * as BigDecimal from "effect/BigDecimal";
import * as Fn from "effect/Function";
import { HUNDRED, ZERO } from "../../../engines/decimal";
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
  const share = BigDecimal.divideUnsafe(
    BigDecimal.multiply(max0(revenue), BigDecimal.fromBigInt(BigInt(flat.percent))),
    HUNDRED,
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

/** The return's rows from the §7 partial base. */
export interface DpfoTax {
  /** ř. 42, 45 and 55 (`kc_zakldan23`, `kc_zakldan`, `kc_zdsniz`): a loss gives 0. */
  readonly base: BigDecimal.BigDecimal;
  /** ř. 56 `kc_zdzaokr`: down to whole hundreds. */
  readonly rounded: BigDecimal.BigDecimal;
  /** ř. 57 and 58 (`da_dan16`, `da_slezap`): 15 % up to the threshold, 23 % above. */
  readonly tax: BigDecimal.BigDecimal;
  /** ř. 60 `da_celod13`: rounded up to whole CZK. */
  readonly taxWhole: BigDecimal.BigDecimal;
  /** ř. 61 `kc_dztrata`: the loss without its sign, rounded up. */
  readonly loss: BigDecimal.BigDecimal;
  /** ř. 64 and 70 (`kc_op15_1a`, `uhrn_slevy35ba`). */
  readonly credit: BigDecimal.BigDecimal;
  /** ř. 71, 74, 75 and 77: the tax after the credit, never below 0. */
  readonly afterCredits: BigDecimal.BigDecimal;
}

const LOWER_RATE = dec("0.15");
const UPPER_RATE = dec("0.23");

const bandedTax = (rounded: BigDecimal.BigDecimal, threshold: BigDecimal.BigDecimal) => {
  const lower = BigDecimal.min(rounded, threshold);
  const upper = max0(BigDecimal.subtract(rounded, threshold));
  return BigDecimal.normalize(
    BigDecimal.sum(BigDecimal.multiply(lower, LOWER_RATE), BigDecimal.multiply(upper, UPPER_RATE)),
  );
};

/** The tax rows for a §7 partial base in a tax year. */
export const dpfoTax: {
  (year: number): (partialBase: BigDecimal.BigDecimal) => DpfoTax;
  (partialBase: BigDecimal.BigDecimal, year: number): DpfoTax;
} = Fn.dual(2, (partialBase: BigDecimal.BigDecimal, year: number): DpfoTax => {
  const { threshold, credit } = dpfoYear(year);
  const base = max0(partialBase);
  const rounded = hundredsDown(base);
  const tax = bandedTax(rounded, threshold);
  const taxWhole = roundWholeUp(tax);
  return {
    base,
    rounded,
    tax,
    taxWhole,
    loss: partialBase.pipe(BigDecimal.min(ZERO), BigDecimal.negate, roundWholeUp),
    credit,
    afterCredits: max0(BigDecimal.subtract(taxWhole, credit)),
  };
});
