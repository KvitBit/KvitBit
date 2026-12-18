/**
 * Cross-field rules of a Tax Profile that its schema cannot state. Pure; every issue carries
 * its typed `tax_profile.*` IssueCode at the offending field.
 */
import type {
  IsoDate,
  Issue,
  IssueCode,
  TaxChild,
  TaxProfile,
  TaxProfileYear,
  TaxSpouse,
} from "@kvitbit/domain/contract";
import * as EffectArray from "effect/Array";
import * as Fn from "effect/Function";
import * as Option from "effect/Option";
import * as EffectRecord from "effect/Record";

type Path = ReadonlyArray<string | number>;

export type TaxProfileRule =
  | "birth_date_or_number_required"
  | "birth_date_in_future"
  | "child_id_duplicate"
  | "child_unknown"
  | "child_order_months_exceed"
  | "ztpp_months_exceed_months"
  | "spouse_required"
  | "disability_required";

const RULE_CODE = {
  birth_date_or_number_required: "tax_profile.birth_date_or_number_required",
  birth_date_in_future: "tax_profile.birth_date_in_future",
  child_id_duplicate: "tax_profile.child_id_duplicate",
  child_unknown: "tax_profile.child_unknown",
  child_order_months_exceed: "tax_profile.child_order_months_exceed",
  ztpp_months_exceed_months: "tax_profile.ztpp_months_exceed_months",
  spouse_required: "tax_profile.spouse_required",
  disability_required: "tax_profile.disability_required",
} as const satisfies Record<TaxProfileRule, IssueCode>;

/** §35c(1): the months of all first children, and of all second children, in a year. */
const ORDER_MONTHS_CAP = 12;

const issue = (path: Path, rule: TaxProfileRule): Issue => ({
  path: [...path],
  code: RULE_CODE[rule],
});

/** EPO identifies a spouse or child by birth date or rodné číslo; a birth date is not ahead. */
const personIssues = (
  person: Pick<TaxSpouse, "birthDate" | "birthNumber">,
  path: Path,
  today: IsoDate,
): ReadonlyArray<Issue> => {
  if (person.birthDate === undefined) {
    return person.birthNumber === undefined
      ? [issue([...path, "birthDate"], "birth_date_or_number_required")]
      : [];
  }
  return person.birthDate > today ? [issue([...path, "birthDate"], "birth_date_in_future")] : [];
};

const childrenIssues = (
  children: ReadonlyArray<TaxChild>,
  today: IsoDate,
): ReadonlyArray<Issue> => {
  const seen = new Set<string>();
  return EffectArray.flatMap(children, (child, index) => {
    const duplicate = seen.has(child.id)
      ? [issue(["children", index, "id"], "child_id_duplicate")]
      : [];
    seen.add(child.id);
    return [...duplicate, ...personIssues(child, ["children", index], today)];
  });
};

const childMonthIssues = (
  year: string,
  months: NonNullable<TaxProfileYear["children"]>,
  childIds: ReadonlySet<string>,
): ReadonlyArray<Issue> =>
  EffectArray.flatMap(EffectRecord.toEntries(months), ([id, held]) => {
    const path = ["years", year, "children", id];
    return [
      ...(childIds.has(id) ? [] : [issue(path, "child_unknown")]),
      ...((held.ztppMonths ?? 0) > held.months
        ? [issue([...path, "ztppMonths"], "ztpp_months_exceed_months")]
        : []),
    ];
  });

/**
 * The first and second children's months add up to at most 12 each in a year. Each child whose
 * running total goes over the cap is named, in the order of `children`; third and later are
 * uncapped. Looks entries up by own key, so an id such as `constructor` has no entry by default.
 */
const orderCapIssues = (
  year: string,
  facts: TaxProfileYear,
  children: ReadonlyArray<TaxChild>,
): ReadonlyArray<Issue> => {
  const totals = new Map<number, number>();
  return EffectArray.flatMap(children, (child) => {
    const entry = Option.getOrUndefined(EffectRecord.get(facts.children ?? {}, child.id));
    if (entry === undefined || entry.order === 3) return [];
    const running = (totals.get(entry.order) ?? 0) + entry.months;
    totals.set(entry.order, running);
    return running > ORDER_MONTHS_CAP
      ? [issue(["years", year, "children", child.id, "months"], "child_order_months_exceed")]
      : [];
  });
};

const yearIssues = (
  profile: TaxProfile,
  year: string,
  facts: TaxProfileYear,
  childIds: ReadonlySet<string>,
): ReadonlyArray<Issue> => {
  const path = ["years", year];
  const spouseMonths = facts.spouseMonths ?? 0;
  const issues = [
    ...childMonthIssues(year, facts.children ?? {}, childIds),
    ...orderCapIssues(year, facts, profile.children ?? []),
  ];
  if ((facts.spouseZtppMonths ?? 0) > spouseMonths) {
    issues.push(issue([...path, "spouseZtppMonths"], "ztpp_months_exceed_months"));
  }
  if (spouseMonths > 0 && profile.spouse === undefined) {
    issues.push(issue([...path, "spouseMonths"], "spouse_required"));
  }
  if ((facts.disabilityMonths ?? 0) > 0 && (facts.disability ?? "none") === "none") {
    issues.push(issue([...path, "disabilityMonths"], "disability_required"));
  }
  return issues;
};

/** Every broken cross-field rule of `profile`; empty when it is consistent. */
export const taxProfileIssues: {
  (today: IsoDate): (profile: TaxProfile) => ReadonlyArray<Issue>;
  (profile: TaxProfile, today: IsoDate): ReadonlyArray<Issue>;
} = Fn.dual(2, (profile: TaxProfile, today: IsoDate): ReadonlyArray<Issue> => {
  const children = profile.children ?? [];
  const childIds = new Set(EffectArray.map(children, (child) => child.id));
  return [
    ...(profile.spouse === undefined ? [] : personIssues(profile.spouse, ["spouse"], today)),
    ...childrenIssues(children, today),
    ...EffectArray.flatMap(EffectRecord.toEntries(profile.years ?? {}), ([year, facts]) =>
      yearIssues(profile, year, facts, childIds),
    ),
  ];
});
