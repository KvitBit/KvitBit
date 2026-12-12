/**
 * Tax Profile: optional facts about the Workspace's taxpayer (a sole trader) that DPFDP7, the
 * personal income tax return, needs beyond the books: family, disability, §15 deductions,
 * advances and filing defaults. Every field is optional; no profile means none of them apply.
 * It holds personal and health data, so it lives outside the Workspace view and the audit log
 * records only which fields changed.
 */

import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type { Caller } from "../caller";
import type { Conflict, Forbidden, Invalid, Unavailable } from "../errors";
import { IsoDate } from "../vocabulary";
import { IncomeExpenseMode, TaxOfficeCode, TaxSubjectType } from "./reports";

const text = (max: number) =>
  Schema.String.pipe(
    Schema.check(Schema.isTrimmed(), Schema.isNonEmpty(), Schema.isMaxLength(max)),
  );
const digits = (pattern: RegExp) => Schema.String.pipe(Schema.check(Schema.isPattern(pattern)));
const intBetween = (minimum: number, maximum: number) =>
  Schema.Int.pipe(Schema.check(Schema.isBetween({ minimum, maximum })));

/** `jmeno`, `prijmeni` (EPO: 36 characters). */
export const TaxPersonName = text(36);
/** `titul` (EPO: 10 characters). */
export const TaxPersonTitle = text(10);
/** Rodné číslo without the slash: 9 digits (born before 1954) or 10. */
export const BirthNumber = digits(/^\d{9,10}$/);
/** `c_pracufo`, the territorial workplace of the tax office. */
export const TaxWorkplaceCode = digits(/^\d{4}$/);
/** `c_nace`, the main activity from the CZ-NACE (OKEČ) list. */
export const CzNaceCode = digits(/^\d{1,6}$/);
/** Months of a tax year a fact held. */
export const TaxMonths = intBetween(0, 12);
/** Whole CZK. */
export const TaxCzk = intBetween(0, 99_999_999_999);

/** Invalidity pension: none, first or second degree (§35ba(1)(c)), third degree ((d)). */
export const TaxDisability = Schema.Literals(["none", "degree_1_2", "degree_3"]);
export type TaxDisability = typeof TaxDisability.Type;

/** §35c: first, second, third or later child, by the order the taxpayer claims them. */
export const TaxChildOrder = Schema.Literals([1, 2, 3]);
export type TaxChildOrder = typeof TaxChildOrder.Type;

/**
 * Starts with a letter or digit, so no id is a prototype key (`__proto__`, `constructor`) that
 * a plain object would read as its own member.
 */
export const TaxChildId = digits(/^[A-Za-z0-9][A-Za-z0-9_-]{0,39}$/);

/**
 * EPO needs the rodné číslo of a spouse or child when one was assigned in the Czech Republic;
 * the birth date is only for a person without one (pokyny 2025).
 */
const personFields = {
  firstName: TaxPersonName,
  lastName: TaxPersonName,
  title: Schema.optional(TaxPersonTitle),
  birthDate: Schema.optional(IsoDate),
  birthNumber: Schema.optional(BirthNumber),
};

/** The spouse for the §35ba(1)(b) credit (`manz_*`). */
export const TaxSpouse = Schema.Struct(personFields);
export type TaxSpouse = typeof TaxSpouse.Type;

/** A dependent child in the shared household (`VetaA`), by identity; the year sets the rest. */
export const TaxChild = Schema.Struct({
  id: TaxChildId,
  ...personFields,
});
export type TaxChild = typeof TaxChild.Type;

/**
 * One child in one tax year. The order is per year because it sets the benefit a return
 * claims, so a changed order must not rewrite a return for another year. `months` of 0 is a
 * dependent child the taxpayer does not claim, which DPFDP7 still lists. `ztppMonths` (ZTP/P
 * holder) is part of `months`.
 */
export const TaxChildYear = Schema.Struct({
  order: TaxChildOrder,
  months: TaxMonths,
  ztppMonths: Schema.optional(TaxMonths),
});
export type TaxChildYear = typeof TaxChildYear.Type;

/** §15 and §15a-c deductions (DPFDP7 ř. 46-51), whole CZK as the confirmations state them. */
export const TaxDeductions = Schema.Struct({
  /** ř. 46 `kc_op15_8`: gifts (bezúplatná plnění). */
  giftsCzk: Schema.optional(TaxCzk),
  /** ř. 47 `kc_op28_5`: housing loan interest. */
  mortgageInterestCzk: Schema.optional(TaxCzk),
  /** `m_uroky`: months the interest was paid. */
  mortgageMonths: Schema.optional(intBetween(1, 12)),
  /** The 300,000 CZK cap for housing acquired before 2021; otherwise 150,000 CZK. */
  mortgagePre2021: Schema.optional(Schema.Boolean),
  /** ř. 48 `kc_op15_12`: pension savings. */
  pensionCzk: Schema.optional(TaxCzk),
  /** ř. 49 `kc_op15_13`: private life insurance. */
  lifeInsuranceCzk: Schema.optional(TaxCzk),
  /** ř. 50 `kc_op15_inpr`: long-term investment product (DIP). */
  dipCzk: Schema.optional(TaxCzk),
  /** ř. 51 `kc_op15_pece`: long-term care insurance. */
  longTermCareCzk: Schema.optional(TaxCzk),
});
export type TaxDeductions = typeof TaxDeductions.Type;

/** Tax already paid for the year (DPFDP7 ř. 84-86). */
export const TaxAdvances = Schema.Struct({
  /** ř. 84 `kc_zalzavc`: advances withheld by employers. */
  employerWithholdingCzk: Schema.optional(TaxCzk),
  /** ř. 85 `kc_zalpred`: advances the taxpayer paid. */
  taxAdvancesCzk: Schema.optional(TaxCzk),
  /** ř. 86 `kc_pausal`: lump-sum regime advances (§38lk). */
  lumpSumAdvancesCzk: Schema.optional(TaxCzk),
});
export type TaxAdvances = typeof TaxAdvances.Type;

/** Facts for one tax year. Month counts are the months the condition held. */
export const TaxProfileYear = Schema.Struct({
  /** Příloha č. 1 `m_podnik`. */
  activityMonths: Schema.optional(intBetween(1, 12)),
  /**
   * §35ba(1)(b): months the spouse lived in the household, cared for a child under 3 and had
   * income of at most 68,000 CZK for the year.
   */
  spouseMonths: Schema.optional(TaxMonths),
  /** Of `spouseMonths`, months the spouse held a ZTP/P card (ř. 65b). */
  spouseZtppMonths: Schema.optional(TaxMonths),
  /** The taxpayer's invalidity pension for the year (ř. 66 or 67). */
  disability: Schema.optional(TaxDisability),
  /** Months of the invalidity pension in `disability` (ř. 66 or 67). */
  disabilityMonths: Schema.optional(TaxMonths),
  /** Months the taxpayer held a ZTP/P card (ř. 68). */
  ztppMonths: Schema.optional(TaxMonths),
  /** By `TaxChild.id`; a child without an entry for the year is not claimed in it. */
  children: Schema.optional(Schema.Record(TaxChildId, TaxChildYear)),
  deductions: Schema.optional(TaxDeductions),
  advances: Schema.optional(TaxAdvances),
});
export type TaxProfileYear = typeof TaxProfileYear.Type;

export const TaxYearKey = digits(/^\d{4}$/);

export const TaxFilingDefaults = Schema.Struct({
  /** Defaults for a tax export: `c_ufo_cil`, `c_pracufo` and the §7 expense mode. */
  officeCode: Schema.optional(TaxOfficeCode),
  workplaceCode: Schema.optional(TaxWorkplaceCode),
  defaultExpenseMode: Schema.optional(IncomeExpenseMode),
  subjectType: Schema.optional(TaxSubjectType),
});
export type TaxFilingDefaults = typeof TaxFilingDefaults.Type;

export const TaxProfile = Schema.Struct({
  /** VetaP `jmeno`, `prijmeni`, `titul`; else split from the Issuing Entity's name. */
  firstName: Schema.optional(TaxPersonName),
  lastName: Schema.optional(TaxPersonName),
  title: Schema.optional(TaxPersonTitle),
  /** VetaP `rod_c`. */
  birthNumber: Schema.optional(BirthNumber),
  ...TaxFilingDefaults.fields,
  /** Příloha č. 1 `c_nace`. */
  czNace: Schema.optional(CzNaceCode),
  spouse: Schema.optional(TaxSpouse),
  children: Schema.optional(TaxChild.pipe(Schema.Array, Schema.check(Schema.isMaxLength(20)))),
  /** By tax year, e.g. `"2025"`. */
  years: Schema.optional(Schema.Record(TaxYearKey, TaxProfileYear)),
});
export type TaxProfile = typeof TaxProfile.Type;

/** The stored profile; `profile` null and `revision` 0 until the first save. */
export const TaxProfileView = Schema.Struct({
  profile: Schema.NullOr(TaxProfile),
  revision: Schema.Int,
  updatedAt: Schema.NullOr(Schema.String),
});
export type TaxProfileView = typeof TaxProfileView.Type;

/** Tax Profile module. Full reads and writes need `workspace.settings` (owner and admin). */
export class TaxProfiles extends Context.Service<
  TaxProfiles,
  {
    /** Only the filing defaults, for callers with taxProfile.export. */
    readonly defaults: (
      caller: Caller,
    ) => Effect.Effect<TaxFilingDefaults, Unavailable | Forbidden>;
    readonly get: (caller: Caller) => Effect.Effect<TaxProfileView, Unavailable | Forbidden>;
    /**
     * Replaces the profile. `expectedRevision` is 0 for the first save. Invalid when facts
     * contradict each other (a child month for an unknown child, ZTP/P months above the
     * months claimed, a spouse or child with neither birth date nor rodné číslo).
     */
    readonly save: (
      caller: Caller,
      profile: TaxProfile,
      expectedRevision: number,
    ) => Effect.Effect<TaxProfileView, Invalid | Conflict | Unavailable | Forbidden>;
  }
>()("@kvitbit/domain/modules/taxProfile/TaxProfiles") {}
