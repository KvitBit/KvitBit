/**
 * What the Workspace's Tax Profile adds to DPFDP7 for one tax year, under ZDP as in force for
 * 2024 and 2025: §15 deductions (ř. 46-51), §35ba credits (ř. 65a-68), the §35c child benefit
 * (ř. 72 and one `VetaA` per child with an entry for the year) and advances paid (ř. 84-86).
 * Whole CZK throughout; a month-based credit is 1/12 of the yearly amount per month.
 */
import type {
  TaxAdvances,
  TaxChild,
  TaxChildOrder,
  TaxChildYear,
  TaxDeductions,
  TaxExportWarning,
  TaxProfile,
  TaxProfileYear,
} from "@kvitbit/domain/contract";
import * as EffectArray from "effect/Array";
import * as BigDecimal from "effect/BigDecimal";
import * as Option from "effect/Option";
import * as EffectRecord from "effect/Record";
import { HUNDRED, ZERO } from "../../../engines/decimal";
import { czk } from "../compute";
import { roundWholeDown } from "./xml";

const whole = (value: number) => BigDecimal.fromBigInt(BigInt(value));
const sum = (values: ReadonlyArray<BigDecimal.BigDecimal>) =>
  EffectArray.reduce(values, ZERO, BigDecimal.sum);
const percentOf = (value: BigDecimal.BigDecimal, percent: number) =>
  value.pipe(BigDecimal.multiply(whole(percent)), BigDecimal.divideUnsafe(HUNDRED));

interface ReliefYear {
  /** §35c(4): the least §6 or §7 income for a tax bonus, 6× the minimum wage. */
  readonly bonusIncome: BigDecimal.BigDecimal;
}

const RELIEF_YEARS: ReadonlyMap<number, ReliefYear> = new Map([
  [2024, { bonusIncome: whole(113_400) }],
  [2025, { bonusIncome: whole(124_800) }],
]);

const reliefYear = (year: number): ReliefYear =>
  RELIEF_YEARS.get(year) ?? { bonusIncome: whole(124_800) };

/** Monthly amounts (yearly / 12), the same in 2024 and 2025. */
const MONTHLY = {
  spouse: 2_070,
  invalidity: 210,
  invalidity3: 420,
  ztpp: 1_345,
} as const;
const CHILD_MONTHLY: Readonly<Record<TaxChildOrder, number>> = { 1: 1_267, 2: 1_860, 3: 2_320 };

const GIFT_MINIMUM = whole(1_000);
const GIFT_FLOOR_PERCENT = 2;
// 30 % for 2022-2026 under Act 128/2022 as amended by Act 24/2025; the 2024 form instructions
// still print 15 %, but the statute governs.
const GIFT_CAP_PERCENT = 30;
const SAVINGS_CAP = 48_000;
const MORTGAGE_CAP = 150_000;
const MORTGAGE_CAP_PRE_2021 = 300_000;
const BONUS_MINIMUM = whole(100);

const months = (value: number | undefined) => Math.min(12, Math.max(0, value ?? 0));

/** A month-based credit row: the months claimed and their amount. */
export interface MonthsCredit {
  readonly months: number;
  readonly amount: BigDecimal.BigDecimal;
}

const monthsCredit = (monthly: number, count: number): MonthsCredit => ({
  months: count,
  amount: whole(monthly * count),
});

const NO_CREDIT = monthsCredit(0, 0);

// Deductions -----------------------------------------------------------------------------------

export interface DpfoDeductions {
  /** ř. 46 `kc_op15_8`. */
  readonly gifts: BigDecimal.BigDecimal;
  /** ř. 47 `kc_op28_5` and its months `m_uroky`. */
  readonly mortgage: MonthsCredit;
  /** ř. 48-51 `kc_op15_12`, `kc_op15_13`, `kc_op15_inpr`, `kc_op15_pece`. */
  readonly pension: BigDecimal.BigDecimal;
  readonly lifeInsurance: BigDecimal.BigDecimal;
  readonly dip: BigDecimal.BigDecimal;
  readonly longTermCare: BigDecimal.BigDecimal;
  /** ř. 54 `kc_odcelk`. */
  readonly total: BigDecimal.BigDecimal;
}

interface Claimed {
  readonly amount: BigDecimal.BigDecimal;
  readonly warnings: ReadonlyArray<TaxExportWarning>;
}

// §15(1): more than 2 % of ř. 42 or at least 1,000 CZK, and at most 30 % of ř. 42.
const giftsClaimed = (claimed: number, base: BigDecimal.BigDecimal): Claimed => {
  const gifts = whole(claimed);
  if (claimed === 0) return { amount: ZERO, warnings: [] };
  const eligible =
    BigDecimal.isGreaterThanOrEqualTo(gifts, GIFT_MINIMUM) ||
    BigDecimal.isGreaterThan(gifts, percentOf(base, GIFT_FLOOR_PERCENT));
  if (!eligible) {
    return {
      amount: ZERO,
      warnings: [{ code: "gift_deduction_below_minimum", severity: "warning" }],
    };
  }
  const cap = roundWholeDown(percentOf(base, GIFT_CAP_PERCENT));
  return BigDecimal.isGreaterThan(gifts, cap)
    ? {
        amount: cap,
        warnings: [{ code: "gift_deduction_capped", severity: "info", amount: czk(cap) }],
      }
    : { amount: gifts, warnings: [] };
};

// §15(3)-(4): 150,000 CZK a year (300,000 for housing acquired before 2021), 1/12 per month.
const mortgageClaimed = (d: TaxDeductions): Claimed & { readonly months: number } => {
  const interest = d.mortgageInterestCzk ?? 0;
  const paidMonths = d.mortgageMonths ?? 12;
  if (interest === 0) return { amount: ZERO, months: 0, warnings: [] };
  const yearly = d.mortgagePre2021 === true ? MORTGAGE_CAP_PRE_2021 : MORTGAGE_CAP;
  const cap = (yearly / 12) * paidMonths;
  if (interest <= cap) return { amount: whole(interest), months: paidMonths, warnings: [] };
  return {
    amount: whole(cap),
    months: paidMonths,
    warnings: [{ code: "mortgage_interest_capped", severity: "info", amount: czk(whole(cap)) }],
  };
};

// §15(5): ř. 48-51 together at most 48,000 CZK, filled in row order.
const savingsClaimed = (d: TaxDeductions) => {
  const claimed = [
    d.pensionCzk ?? 0,
    d.lifeInsuranceCzk ?? 0,
    d.dipCzk ?? 0,
    d.longTermCareCzk ?? 0,
  ];
  const [pension = ZERO, lifeInsurance = ZERO, dip = ZERO, longTermCare = ZERO] = EffectArray.map(
    claimed,
    (value, index) => {
      const before = EffectArray.reduce(claimed.slice(0, index), 0, (a, b) => a + b);
      return whole(Math.max(0, Math.min(value, SAVINGS_CAP - before)));
    },
  );
  const capped = EffectArray.reduce(claimed, 0, (a, b) => a + b) > SAVINGS_CAP;
  const warnings: ReadonlyArray<TaxExportWarning> = capped
    ? [{ code: "savings_deduction_capped", severity: "info", amount: czk(whole(SAVINGS_CAP)) }]
    : [];
  return { pension, lifeInsurance, dip, longTermCare, warnings };
};

const NO_DEDUCTIONS: DpfoDeductions = {
  gifts: ZERO,
  mortgage: NO_CREDIT,
  pension: ZERO,
  lifeInsurance: ZERO,
  dip: ZERO,
  longTermCare: ZERO,
  total: ZERO,
};

const deductionsOf = (d: TaxDeductions | undefined, base: BigDecimal.BigDecimal) => {
  if (d === undefined) return { deductions: NO_DEDUCTIONS, warnings: [] };
  const gifts = giftsClaimed(d.giftsCzk ?? 0, base);
  const mortgage = mortgageClaimed(d);
  const savings = savingsClaimed(d);
  const rows = [
    gifts.amount,
    mortgage.amount,
    savings.pension,
    savings.lifeInsurance,
    savings.dip,
    savings.longTermCare,
  ];
  const deductions: DpfoDeductions = {
    gifts: gifts.amount,
    mortgage: { months: mortgage.months, amount: mortgage.amount },
    pension: savings.pension,
    lifeInsurance: savings.lifeInsurance,
    dip: savings.dip,
    longTermCare: savings.longTermCare,
    total: sum(rows),
  };
  return { deductions, warnings: [...gifts.warnings, ...mortgage.warnings, ...savings.warnings] };
};

// Credits --------------------------------------------------------------------------------------

/** The §35ba credits besides the taxpayer's own (ř. 64 comes with the tax year). */
export interface DpfoCredits {
  /** ř. 65a `kc_op15_1c` / `m_vyzmanzl`: the spouse without ZTP/P. */
  readonly spouse: MonthsCredit;
  /** ř. 65b `kc_manztpp` / `m_manz`: the spouse holding ZTP/P, double. */
  readonly spouseZtpp: MonthsCredit;
  /** ř. 66 `kc_op15_1d` / `m_cinvduch`: invalidity of the first or second degree. */
  readonly invalidity: MonthsCredit;
  /** ř. 67 `kc_op15_1e1` / `m_invduch`: invalidity of the third degree. */
  readonly invalidity3: MonthsCredit;
  /** ř. 68 `kc_op15_1e2` / `m_ztpp`: the taxpayer's ZTP/P card. */
  readonly ztpp: MonthsCredit;
  readonly total: BigDecimal.BigDecimal;
}

const NO_CREDITS: DpfoCredits = {
  spouse: NO_CREDIT,
  spouseZtpp: NO_CREDIT,
  invalidity: NO_CREDIT,
  invalidity3: NO_CREDIT,
  ztpp: NO_CREDIT,
  total: ZERO,
};

const spouseCredits = (profile: TaxProfile, facts: TaxProfileYear) => {
  if (profile.spouse === undefined) return { spouse: NO_CREDIT, spouseZtpp: NO_CREDIT };
  const all = months(facts.spouseMonths);
  const withCard = Math.min(all, months(facts.spouseZtppMonths));
  return {
    spouse: monthsCredit(MONTHLY.spouse, all - withCard),
    spouseZtpp: monthsCredit(2 * MONTHLY.spouse, withCard),
  };
};

const invalidityCredits = (facts: TaxProfileYear) => {
  const count = months(facts.disabilityMonths);
  return {
    invalidity:
      facts.disability === "degree_1_2" ? monthsCredit(MONTHLY.invalidity, count) : NO_CREDIT,
    invalidity3:
      facts.disability === "degree_3" ? monthsCredit(MONTHLY.invalidity3, count) : NO_CREDIT,
  };
};

const creditsOf = (profile: TaxProfile, facts: TaxProfileYear): DpfoCredits => {
  const rows = {
    ...spouseCredits(profile, facts),
    ...invalidityCredits(facts),
    ztpp: monthsCredit(MONTHLY.ztpp, months(facts.ztppMonths)),
  };
  const amounts = [rows.spouse, rows.spouseZtpp, rows.invalidity, rows.invalidity3, rows.ztpp];
  return { ...rows, total: sum(EffectArray.map(amounts, (row) => row.amount)) };
};

// Children -------------------------------------------------------------------------------------

/** One `VetaA`: a child with an entry for the year, and its months in its order's columns. */
export interface ChildClaim {
  readonly child: TaxChild;
  readonly order: TaxChildOrder;
  /** Months claimed; 0 for a dependent child without the benefit, still listed. */
  readonly months: number;
  /** Months without ZTP/P (`vyzdite_pocmes*`) and with it (`vyzdite_ztpp*`). */
  readonly plainMonths: number;
  readonly ztppMonths: number;
  readonly amount: BigDecimal.BigDecimal;
}

export interface ChildBenefit {
  readonly claims: ReadonlyArray<ChildClaim>;
  /** ř. 72 `kc_dazvyhod`. */
  readonly total: BigDecimal.BigDecimal;
}

const NO_CHILDREN: ChildBenefit = { claims: [], total: ZERO };

const childClaim = (child: TaxChild, entry: TaxChildYear): ChildClaim => {
  const all = months(entry.months);
  const withCard = Math.min(all, months(entry.ztppMonths));
  const monthly = CHILD_MONTHLY[entry.order];
  const amount = whole(monthly * (all - withCard) + 2 * monthly * withCard);
  return {
    child,
    order: entry.order,
    months: all,
    plainMonths: all - withCard,
    ztppMonths: withCard,
    amount,
  };
};

/** A child is listed only with an entry for the year; the entry's order sets the benefit. */
const childBenefitOf = (profile: TaxProfile, facts: TaxProfileYear): ChildBenefit => {
  const claims = EffectArray.flatMap(profile.children ?? [], (child) => {
    const entry = Option.getOrUndefined(EffectRecord.get(facts.children ?? {}, child.id));
    return entry === undefined ? [] : [childClaim(child, entry)];
  });
  return { claims, total: sum(EffectArray.map(claims, (c) => c.amount)) };
};

// Advances -------------------------------------------------------------------------------------

export interface DpfoAdvances {
  /** ř. 84 `kc_zalzavc`, ř. 85 `kc_zalpred`, ř. 86 `kc_pausal`. */
  readonly employer: BigDecimal.BigDecimal;
  readonly paid: BigDecimal.BigDecimal;
  readonly lumpSum: BigDecimal.BigDecimal;
  readonly total: BigDecimal.BigDecimal;
}

const advancesOf = (a: TaxAdvances = {}): DpfoAdvances => {
  const employer = whole(a.employerWithholdingCzk ?? 0);
  const paid = whole(a.taxAdvancesCzk ?? 0);
  const lumpSum = whole(a.lumpSumAdvancesCzk ?? 0);
  return { employer, paid, lumpSum, total: sum([employer, paid, lumpSum]) };
};

// The year's relief ----------------------------------------------------------------------------

export interface DpfoRelief {
  /** A Tax Profile exists; its facts for the year may still be empty. */
  readonly applied: boolean;
  readonly deductions: DpfoDeductions;
  readonly credits: DpfoCredits;
  readonly children: ChildBenefit;
  readonly advances: DpfoAdvances;
  /** §35c(4): the §7 revenue reaches 6× the minimum wage, so a tax bonus can be paid. */
  readonly bonusIncomeMet: boolean;
  readonly warnings: ReadonlyArray<TaxExportWarning>;
}

export const NO_RELIEF: DpfoRelief = {
  applied: false,
  deductions: NO_DEDUCTIONS,
  credits: NO_CREDITS,
  children: NO_CHILDREN,
  advances: advancesOf(),
  bonusIncomeMet: false,
  warnings: [],
};

/** Below the bonus, a minimum the bonus must reach (§35c(3)). */
export const bonusOf = ({
  raw,
  relief,
}: {
  readonly raw: BigDecimal.BigDecimal;
  readonly relief: DpfoRelief;
}) => {
  const reaches = BigDecimal.isGreaterThanOrEqualTo(raw, BONUS_MINIMUM);
  return {
    bonus: reaches && relief.bonusIncomeMet ? raw : ZERO,
    withheld: reaches && !relief.bonusIncomeMet,
  };
};

export interface ReliefInput {
  readonly profile: TaxProfile | null;
  readonly year: number;
  /** ř. 42, the base the gift limits are measured on. */
  readonly base: BigDecimal.BigDecimal;
  /** ř. 101, the §7 revenue the bonus income test uses. */
  readonly revenue: BigDecimal.BigDecimal;
}

const EMPTY_YEAR: TaxProfileYear = {};

const positive = (value: BigDecimal.BigDecimal) => BigDecimal.isPositive(value);

/** One warning naming the confirmations (PP_* codes) EPO expects attached for the claims. */
const attachmentWarnings = (
  relief: Omit<DpfoRelief, "warnings">,
): ReadonlyArray<TaxExportWarning> => {
  const d = relief.deductions;
  const needed: ReadonlyArray<readonly [boolean, string]> = [
    [positive(d.gifts), "PP_DAR"],
    [positive(d.mortgage.amount), "PP_POTUVER"],
    [positive(d.pension), "PP_POTPENZ"],
    [positive(d.lifeInsurance), "PP_POTZIVP"],
    [positive(d.dip), "PP_INPR"],
    [positive(d.longTermCare), "PP_PECE"],
    [positive(relief.advances.employer), "PP_POTPRIJ"],
    [positive(relief.children.total), "PP_POTDAZV"],
  ];
  const codes = EffectArray.flatMap(needed, ([claimed, code]) => (claimed ? [code] : []));
  return codes.length === 0
    ? []
    : [
        {
          code: "dpfo_attachment_required",
          severity: "info",
          subject: EffectArray.join(codes, ", "),
        },
      ];
};

// Family facts without the year's entry claim nothing; say so.
const yearMissing = (profile: TaxProfile, facts: TaxProfileYear | undefined) =>
  facts === undefined && (profile.spouse !== undefined || (profile.children ?? []).length > 0);

/** The profile's relief for a year; NO_RELIEF without a profile. */
export const dpfoRelief = (input: ReliefInput): DpfoRelief => {
  const { profile, year, base, revenue } = input;
  if (profile === null) return NO_RELIEF;
  const stated = profile.years?.[String(year)];
  const facts = stated ?? EMPTY_YEAR;
  const { deductions, warnings } = deductionsOf(facts.deductions, base);
  const relief = {
    applied: true,
    deductions,
    credits: creditsOf(profile, facts),
    children: childBenefitOf(profile, facts),
    advances: advancesOf(facts.advances),
    bonusIncomeMet: BigDecimal.isGreaterThanOrEqualTo(revenue, reliefYear(year).bonusIncome),
  };
  const missing: ReadonlyArray<TaxExportWarning> = yearMissing(profile, stated)
    ? [{ code: "dpfo_profile_year_missing", severity: "warning" }]
    : [];
  return { ...relief, warnings: [...missing, ...warnings, ...attachmentWarnings(relief)] };
};
