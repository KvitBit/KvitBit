/**
 * DPFDP7 attributes and records the Tax Profile adds: the taxpayer's own name and rodné číslo
 * (VetaP), §15 deductions (VetaS), §35ba credits, the spouse, the child benefit, bonus and
 * advances (VetaD), one VetaA per child with an entry for the year, and CZ-NACE and months of
 * activity (VetaT).
 * Zero amounts stay out of the file, so a return without a profile is unchanged.
 */
import type { TaxChild, TaxChildOrder, TaxProfile, TaxSpouse } from "@kvitbit/domain/contract";
import * as EffectArray from "effect/Array";
import type * as BigDecimal from "effect/BigDecimal";
import * as Fn from "effect/Function";
import type { ChildClaim, DpfoRelief, MonthsCredit } from "./dpfoRelief";
import type { DpfoTax } from "./dpfoTax";
import { clip } from "./party";
import { epoDate, integerText, nonZero, veta, type XmlAttr, type XmlElement } from "./xml";

const amount = (value: BigDecimal.BigDecimal) => nonZero(value, integerText);
const count = (value: number) => (value === 0 ? undefined : String(value));

/** A month-based credit: its amount and month attributes, both left out at zero. */
const creditAttrs = (amountName: string, monthsName: string, row: MonthsCredit) => {
  const claimed = row.months > 0;
  const attrs: ReadonlyArray<XmlAttr> = [
    [amountName, claimed ? amount(row.amount) : undefined],
    [monthsName, claimed ? String(row.months) : undefined],
  ];
  return attrs;
};

/** What the profile's records are built from. */
export interface ReliefXml {
  readonly profile: TaxProfile | null;
  readonly relief: DpfoRelief;
  readonly tax: DpfoTax;
  readonly year: number;
}

/** VetaP: the profile's own name parts and rodné číslo win over the split Issuing Entity name. */
export const withProfileTaxpayer: {
  (profile: TaxProfile | null): (attrs: ReadonlyArray<XmlAttr>) => ReadonlyArray<XmlAttr>;
  (attrs: ReadonlyArray<XmlAttr>, profile: TaxProfile | null): ReadonlyArray<XmlAttr>;
} = Fn.dual(
  2,
  (attrs: ReadonlyArray<XmlAttr>, profile: TaxProfile | null): ReadonlyArray<XmlAttr> => {
    if (profile === null) return attrs;
    const own: Readonly<Record<string, string | undefined>> = {
      jmeno: clip(profile.firstName, 30),
      prijmeni: clip(profile.lastName, 36),
      titul: clip(profile.title, 10),
    };
    const replaced = EffectArray.map(attrs, ([name, value]): XmlAttr => [name, own[name] ?? value]);
    return [...replaced, ["rod_c", profile.birthNumber]];
  },
);

/** VetaS ř. 46-51 and 54. */
export const deductionAttrs = (relief: DpfoRelief): ReadonlyArray<XmlAttr> => {
  const d = relief.deductions;
  return [
    ["kc_op15_8", amount(d.gifts)],
    ...creditAttrs("kc_op28_5", "m_uroky", d.mortgage),
    ["kc_op15_12", amount(d.pension)],
    ["kc_op15_13", amount(d.lifeInsurance)],
    ["kc_op15_inpr", amount(d.dip)],
    ["kc_op15_pece", amount(d.longTermCare)],
    ["kc_odcelk", amount(d.total)],
  ];
};

/** The rodné číslo when one was assigned in the Czech Republic, else the birth date (pokyny 2025). */
const personDates = (person: TaxSpouse | TaxChild, prefix: string): ReadonlyArray<XmlAttr> =>
  person.birthNumber !== undefined
    ? [[`${prefix}_r_cislo`, person.birthNumber]]
    : [[`${prefix}_d_nar`, person.birthDate === undefined ? undefined : epoDate(person.birthDate)]];

const spouseAttrs = (profile: TaxProfile | null, relief: DpfoRelief): ReadonlyArray<XmlAttr> => {
  const { spouse, spouseZtpp } = relief.credits;
  const s = profile?.spouse;
  if (s === undefined || spouse.months + spouseZtpp.months === 0) return [];
  return [
    ["manz_jmeno", clip(s.firstName, 36)],
    ["manz_prijmeni", clip(s.lastName, 36)],
    ["manz_titul", clip(s.title, 10)],
    ...personDates(s, "manz"),
  ];
};

const COLUMN_SUFFIX: Readonly<Record<TaxChildOrder, string>> = { 1: "", 2: "2", 3: "3" };

const columnMonths = (claims: ReadonlyArray<ChildClaim>, order: TaxChildOrder) => {
  const inColumn = EffectArray.filter(claims, (c) => c.order === order);
  return {
    plain: EffectArray.reduce(inColumn, 0, (total, c) => total + c.plainMonths),
    ztpp: EffectArray.reduce(inColumn, 0, (total, c) => total + c.ztppMonths),
  };
};

/** VetaD month totals per column (`m_deti*`, `m_detiztpp*`). */
const childMonthAttrs = (relief: DpfoRelief): ReadonlyArray<XmlAttr> =>
  EffectArray.flatMap([1, 2, 3] as const, (order) => {
    const { plain, ztpp } = columnMonths(relief.children.claims, order);
    const suffix = COLUMN_SUFFIX[order];
    return [
      [`m_deti${suffix}`, count(plain)],
      [`m_detiztpp${suffix}`, count(ztpp)],
    ] as const;
  });

/** VetaD ř. 65a-68: the profile's §35ba credits and the spouse they name. */
export const creditRowAttrs = ({ profile, relief }: ReliefXml): ReadonlyArray<XmlAttr> => {
  const c = relief.credits;
  return [
    ...creditAttrs("kc_op15_1c", "m_vyzmanzl", c.spouse),
    ...creditAttrs("kc_manztpp", "m_manz", c.spouseZtpp),
    ...spouseAttrs(profile, relief),
    ...creditAttrs("kc_op15_1d", "m_cinvduch", c.invalidity),
    ...creditAttrs("kc_op15_1e1", "m_invduch", c.invalidity3),
    ...creditAttrs("kc_op15_1e2", "m_ztpp", c.ztpp),
  ];
};

/** VetaD ř. 72-77a with the child month totals, and ř. 84-86 and 91. */
export const benefitAndPaymentAttrs = ({ tax, relief }: ReliefXml): ReadonlyArray<XmlAttr> => [
  ...childMonthAttrs(relief),
  ["kc_dazvyhod", amount(tax.childBenefit)],
  ["kc_slevy35c", amount(tax.childCredit)],
  ["kc_danbonus", amount(tax.bonus)],
  ["kc_db_po_odpd", amount(tax.bonusAfterTax)],
  ["kc_zalzavc", amount(relief.advances.employer)],
  ["kc_zalpred", amount(relief.advances.paid)],
  ["kc_pausal", amount(relief.advances.lumpSum)],
  ["kc_zbyvpred", relief.applied ? integerText(tax.balance) : undefined],
];

/**
 * One VetaA per child with an entry for the year, months in the columns of the entry's order.
 * A dependent child with 0 months is still listed, with "0" in its column (pokyny 2025).
 */
export const childRecords = (relief: DpfoRelief): ReadonlyArray<XmlElement> =>
  EffectArray.map(relief.children.claims, (claim) => {
    const suffix = COLUMN_SUFFIX[claim.order];
    return veta("VetaA", [
      ["vyzdite_prijmeni", clip(claim.child.lastName, 36)],
      ["vyzdite_jmeno", clip(claim.child.firstName, 36)],
      ...personDates(claim.child, "vyzdite"),
      [`vyzdite_pocmes${suffix}`, claim.months === 0 ? "0" : count(claim.plainMonths)],
      [`vyzdite_ztpp${suffix}`, count(claim.ztppMonths)],
    ]);
  });

/** VetaT `c_nace` and `m_podnik`. */
export const activityAttrs = ({ profile, year }: ReliefXml): ReadonlyArray<XmlAttr> => {
  const months = profile?.years?.[String(year)]?.activityMonths;
  return [
    ["c_nace", profile?.czNace],
    ["m_podnik", months === undefined ? undefined : String(months)],
  ];
};
