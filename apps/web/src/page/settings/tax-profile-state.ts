/**
 * Tax Profile editor state: the whole profile as text drafts, the conversion to the wire
 * `TaxProfile` (empty inputs are left out, never sent as "") and client-side hints that mirror
 * the server's Invalid checks, keyed by the same field paths.
 */

import { UiSchema } from "@effect/ui";
import {
  BirthNumber,
  CzNaceCode,
  IsoDate,
  type TaxChild,
  TaxChildOrder,
  TaxDisability,
  TaxPersonName,
  TaxPersonTitle,
  TaxProfile,
  TaxProfileView,
  type TaxProfileYear,
  type TaxSpouse,
  TaxWorkplaceCode,
} from "@kvitbit/domain/contract";
import { Autosave } from "@kvitbit/ui-port/view-models";
import * as Arr from "effect/Array";
import * as Fn from "effect/Function";
import * as Option from "effect/Option";
import * as Rec from "effect/Record";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import { Failure } from "../../app/api";
import { AutosaveModel } from "../../app/autosave";
import * as Remote from "../../app/remote";

export const PROFILE_FIELDS = [
  "firstName",
  "lastName",
  "title",
  "birthNumber",
  "subjectType",
  "officeCode",
  "workplaceCode",
  "defaultExpenseMode",
  "czNace",
] as const;
export const PERSON_FIELDS = [
  "firstName",
  "lastName",
  "title",
  "birthDate",
  "birthNumber",
] as const;
export const YEAR_MONTH_FIELDS = [
  "activityMonths",
  "spouseMonths",
  "spouseZtppMonths",
  "disabilityMonths",
  "ztppMonths",
] as const;
export const DEDUCTION_FIELDS = [
  "giftsCzk",
  "mortgageInterestCzk",
  "mortgageMonths",
  "pensionCzk",
  "lifeInsuranceCzk",
  "dipCzk",
  "longTermCareCzk",
] as const;
export const ADVANCE_FIELDS = [
  "employerWithholdingCzk",
  "taxAdvancesCzk",
  "lumpSumAdvancesCzk",
] as const;
const YEAR_FIELDS = [...YEAR_MONTH_FIELDS, ...DEDUCTION_FIELDS, ...ADVANCE_FIELDS] as const;

export const ProfileField = Schema.Literals(PROFILE_FIELDS);
export type ProfileField = typeof ProfileField.Type;
export const PersonField = Schema.Literals(PERSON_FIELDS);
export type PersonField = typeof PersonField.Type;
export const YearField = Schema.Literals(YEAR_FIELDS);
export type YearField = typeof YearField.Type;
export const ChildMonthsField = Schema.Literals(["months", "ztppMonths"]);
export type ChildMonthsField = typeof ChildMonthsField.Type;

const PersonDraft = Schema.Record(PersonField, Schema.String);
export type PersonDraft = typeof PersonDraft.Type;

const ChildDraft = Schema.Struct({ id: Schema.String, person: PersonDraft });
export type ChildDraft = typeof ChildDraft.Type;

/** A child's entry for one tax year; created with a default order on the first edit. */
const ChildYearDraft = Schema.Struct({
  order: TaxChildOrder,
  months: Schema.String,
  ztppMonths: Schema.String,
});
export type ChildYearDraft = typeof ChildYearDraft.Type;

const YearDraft = Schema.Struct({
  values: Schema.Record(YearField, Schema.String),
  disability: TaxDisability,
  mortgagePre2021: Schema.Boolean,
  children: Schema.Record(Schema.String, ChildYearDraft),
});
export type YearDraft = typeof YearDraft.Type;

const TaxProfileDraft = Schema.Struct({
  fields: Schema.Record(ProfileField, Schema.String),
  hasSpouse: Schema.Boolean,
  spouse: PersonDraft,
  children: Schema.Array(ChildDraft),
  years: Schema.Record(Schema.String, YearDraft),
});
export type TaxProfileDraft = typeof TaxProfileDraft.Type;

export const TaxProfileState = Schema.Struct({
  remote: Remote.remoteSchema(TaxProfileView),
  draft: TaxProfileDraft,
  /** The tax year the annual facts show, e.g. "2025". */
  year: Schema.String,
  saving: Schema.Boolean,
  /** Set by a Save blocked by hints; hints show only after that. */
  showErrors: Schema.Boolean,
  failure: Schema.NullOr(Failure),
  saved: Schema.Boolean,
  autosave: AutosaveModel,
});
export type TaxProfileState = typeof TaxProfileState.Type;

export const TaxProfileMessage = UiSchema.TaggedEnum({
  Got: { seq: Remote.Seq, data: TaxProfileView },
  Failed: { seq: Remote.Seq, failure: Failure },
  Reload: {},
  ChangedField: { field: ProfileField, value: Schema.String },
  ChangedDisability: { disability: TaxDisability },
  ToggledSpouse: { enabled: Schema.Boolean },
  ChangedSpouse: { field: PersonField, value: Schema.String },
  AddedChild: {},
  RemovedChild: { id: Schema.String },
  ChangedChild: { id: Schema.String, field: PersonField, value: Schema.String },
  ChangedChildOrder: { id: Schema.String, order: TaxChildOrder },
  SelectedYear: { year: Schema.String },
  ChangedYear: { field: YearField, value: Schema.String },
  ToggledMortgagePre2021: { value: Schema.Boolean },
  ChangedChildMonths: { id: Schema.String, field: ChildMonthsField, value: Schema.String },
  Save: {},
  Blurred: {},
  Saved: { seq: Schema.Int, data: TaxProfileView },
  FailedSave: { seq: Schema.Int, failure: Failure },
});
export type TaxProfileMessage = typeof TaxProfileMessage.Type;

// --- Drafts -------------------------------------------------------------------------------------

const text = (value: string | number | undefined): string =>
  value === undefined ? "" : `${value}`;

const personDraftOf = (person: TaxSpouse | undefined): PersonDraft => ({
  firstName: text(person?.firstName),
  lastName: text(person?.lastName),
  title: text(person?.title),
  birthDate: text(person?.birthDate),
  birthNumber: text(person?.birthNumber),
});

const yearDraftOf = (year: TaxProfileYear): YearDraft => {
  const d = year.deductions;
  const a = year.advances;
  return {
    disability: year.disability ?? "none",
    values: {
      activityMonths: text(year.activityMonths),
      spouseMonths: text(year.spouseMonths),
      spouseZtppMonths: text(year.spouseZtppMonths),
      disabilityMonths: text(year.disabilityMonths),
      ztppMonths: text(year.ztppMonths),
      giftsCzk: text(d?.giftsCzk),
      mortgageInterestCzk: text(d?.mortgageInterestCzk),
      mortgageMonths: text(d?.mortgageMonths),
      pensionCzk: text(d?.pensionCzk),
      lifeInsuranceCzk: text(d?.lifeInsuranceCzk),
      dipCzk: text(d?.dipCzk),
      longTermCareCzk: text(d?.longTermCareCzk),
      employerWithholdingCzk: text(a?.employerWithholdingCzk),
      taxAdvancesCzk: text(a?.taxAdvancesCzk),
      lumpSumAdvancesCzk: text(a?.lumpSumAdvancesCzk),
    },
    mortgagePre2021: d?.mortgagePre2021 === true,
    children: Rec.map(year.children ?? {}, (child) => ({
      order: child.order,
      months: text(child.months),
      ztppMonths: text(child.ztppMonths),
    })),
  };
};

export const emptyYear = (): YearDraft => yearDraftOf({});

const fieldsOf = (profile: TaxProfile | null): TaxProfileDraft["fields"] => ({
  firstName: text(profile?.firstName),
  lastName: text(profile?.lastName),
  title: text(profile?.title),
  birthNumber: text(profile?.birthNumber),
  subjectType: text(profile?.subjectType),
  officeCode: text(profile?.officeCode),
  // Autosave replaces the entire profile. Filter incompatible defaults only at export time.
  workplaceCode: text(profile?.workplaceCode),
  defaultExpenseMode: text(profile?.defaultExpenseMode),
  czNace: text(profile?.czNace),
});

export const draftOf = (profile: TaxProfile | null): TaxProfileDraft => ({
  fields: fieldsOf(profile),
  hasSpouse: profile?.spouse !== undefined,
  spouse: personDraftOf(profile?.spouse),
  children: Arr.map(profile?.children ?? [], (child: TaxChild) => ({
    id: child.id,
    person: personDraftOf(child),
  })),
  years: Rec.map(profile?.years ?? {}, yearDraftOf),
});

export const initialTaxProfile = (today: string): TaxProfileState => ({
  remote: Remote.idle,
  draft: draftOf(null),
  year: `${yearOf(today) - 1}`,
  saving: false,
  showErrors: false,
  failure: null,
  saved: false,
  autosave: Autosave.init("blurOnly"),
});

const yearOf = (today: string): number => Number(Str.slice(0, 4)(today));

/** The current year and the two before it, plus every year the profile already holds. */
export const yearsOf: {
  (today: string): (draft: TaxProfileDraft) => ReadonlyArray<string>;
  (draft: TaxProfileDraft, today: string): ReadonlyArray<string>;
} = Fn.dual(2, (draft: TaxProfileDraft, today: string): ReadonlyArray<string> => {
  const current = yearOf(today);
  const years = new Set([
    `${current}`,
    `${current - 1}`,
    `${current - 2}`,
    ...Rec.keys(draft.years),
  ]);
  return Arr.sort(Array.from(years), (a: string, b: string) => {
    if (a < b) return 1;
    if (a > b) return -1;
    return 0;
  });
});

export const yearDraft = (state: TaxProfileState): YearDraft =>
  state.draft.years[state.year] ?? emptyYear();

/** The order a child gets in a year it has no entry for: first, second, then third and later. */
export const defaultOrderOf = (index: number): TaxChildOrder => {
  if (index === 0) return 1;
  if (index === 1) return 2;
  return 3;
};

/** The child's entry for the year, or the default one: its order from its place in the children. */
export const childYearOf: {
  (children: ReadonlyArray<ChildDraft>, year: YearDraft): (id: string) => ChildYearDraft;
  (children: ReadonlyArray<ChildDraft>, year: YearDraft, id: string): ChildYearDraft;
} = Fn.dual(
  3,
  (children: ReadonlyArray<ChildDraft>, year: YearDraft, id: string): ChildYearDraft =>
    Option.getOrElse(Rec.get(year.children, id), () => ({
      order: Arr.findFirstIndex(children, (child) => child.id === id).pipe(
        Option.getOrElse(() => children.length),
        defaultOrderOf,
      ),
      months: "",
      ztppMonths: "",
    })),
);

/** The first free `child-<n>` id, unique within the profile. */
export const nextChildId = (children: ReadonlyArray<ChildDraft>): string => {
  const used = new Set(Arr.map(children, (child) => child.id));
  let n = 1;
  while (used.has(`child-${n}`)) n += 1;
  return `child-${n}`;
};

// --- Payload ------------------------------------------------------------------------------------

const trimmed = (value: string): string | undefined => {
  const result = Str.trim(value);
  return result === "" ? undefined : result;
};

/** A rodné číslo is often typed with its slash; spaces split long amounts. */
const SEPARATORS = /[\s/]/gu;
const WHOLE = /^\d{1,12}$/u;

const compact = (value: string): string | undefined => trimmed(Str.replace(SEPARATORS, "")(value));

const whole = (value: string): number | undefined => {
  const digits = compact(value);
  if (digits === undefined) return undefined;
  return WHOLE.test(digits) ? Number(digits) : Number.NaN;
};

const definedOnly = <A extends object>(value: A): Partial<A> =>
  Rec.filter(value, (field) => field !== undefined);

const nonEmpty = <A extends object>(value: A): A | undefined =>
  Rec.isEmptyRecord(value) ? undefined : value;

const personPayload = (person: PersonDraft) =>
  definedOnly({
    firstName: trimmed(person.firstName),
    lastName: trimmed(person.lastName),
    title: trimmed(person.title),
    birthDate: trimmed(person.birthDate),
    birthNumber: compact(person.birthNumber),
  });

/** A child's entry for the year; left out until its months are typed (Save hints `required`). */
const childYearPayload = (entry: ChildYearDraft) => {
  const months = whole(entry.months);
  return months === undefined
    ? undefined
    : definedOnly({ order: entry.order, months, ztppMonths: whole(entry.ztppMonths) });
};

const pick = <K extends YearField>(year: YearDraft, keys: ReadonlyArray<K>) =>
  definedOnly(Rec.fromEntries(Arr.map(keys, (key) => [key, whole(year.values[key])] as const)));

const yearPayload = (draft: TaxProfileDraft, year: YearDraft) => {
  const spouse = draft.hasSpouse;
  const ids = new Set(Arr.map(draft.children, (child) => child.id));
  const children = definedOnly(
    Rec.map(
      Rec.filter(year.children, (_, id) => ids.has(id)),
      childYearPayload,
    ),
  );
  const disabled = year.disability === "none";
  return nonEmpty(
    definedOnly({
      activityMonths: whole(year.values.activityMonths),
      spouseMonths: spouse ? whole(year.values.spouseMonths) : undefined,
      spouseZtppMonths: spouse ? whole(year.values.spouseZtppMonths) : undefined,
      disability: disabled ? undefined : year.disability,
      disabilityMonths: disabled ? undefined : whole(year.values.disabilityMonths),
      ztppMonths: whole(year.values.ztppMonths),
      children: nonEmpty(children),
      deductions: nonEmpty(
        definedOnly({
          ...pick(year, DEDUCTION_FIELDS),
          mortgagePre2021: year.mortgagePre2021 ? true : undefined,
        }),
      ),
      advances: nonEmpty(pick(year, ADVANCE_FIELDS)),
    }),
  );
};

/** The wire form of a draft; empty inputs are left out. Unvalidated: see `payloadOf`. */
export const candidateOf = (draft: TaxProfileDraft) =>
  definedOnly({
    ...Rec.map(
      Rec.filter(draft.fields, (_, key) => key !== "birthNumber"),
      trimmed,
    ),
    birthNumber: compact(draft.fields.birthNumber),
    spouse: draft.hasSpouse ? personPayload(draft.spouse) : undefined,
    children: Arr.isReadonlyArrayNonEmpty(draft.children)
      ? Arr.map(draft.children, (child) => ({
          id: child.id,
          ...personPayload(child.person),
        }))
      : undefined,
    years: nonEmpty(definedOnly(Rec.map(draft.years, (year) => yearPayload(draft, year)))),
  });

const decodeProfile = Schema.decodeUnknownOption(TaxProfile);

export const payloadOf = (draft: TaxProfileDraft): Option.Option<TaxProfile> =>
  decodeProfile(candidateOf(draft));

// --- Hints --------------------------------------------------------------------------------------

export type HintKey =
  | "invalid"
  | "required"
  | "birthNeeded"
  | "futureDate"
  | "months"
  | "czk"
  | "ztppAboveMonths"
  | "orderMonthsAbove";

export interface Hint {
  readonly path: string;
  readonly hint: HintKey;
}

const isName = Schema.is(TaxPersonName);
const isTitle = Schema.is(TaxPersonTitle);
const isBirthNumber = Schema.is(BirthNumber);
const isDate = Schema.is(IsoDate);
const isWorkplace = Schema.is(TaxWorkplaceCode);
const isNace = Schema.is(CzNaceCode);

const formatHint = (
  path: string,
  value: string | undefined,
  valid: (value: string) => boolean,
): ReadonlyArray<Hint> => (value === undefined || valid(value) ? [] : [{ path, hint: "invalid" }]);

const personHints = (base: string, person: PersonDraft, today: string): ReadonlyArray<Hint> => {
  const p = personPayload(person);
  const required = Arr.flatMap(["firstName", "lastName"] as const, (field) =>
    p[field] === undefined ? [{ path: `${base}.${field}`, hint: "required" as const }] : [],
  );
  let birth: ReadonlyArray<Hint> = [];
  if (p.birthDate === undefined && p.birthNumber === undefined) {
    birth = [{ path: `${base}.birthDate`, hint: "birthNeeded" }];
  } else if (p.birthDate !== undefined && isDate(p.birthDate) && p.birthDate > today) {
    birth = [{ path: `${base}.birthDate`, hint: "futureDate" }];
  }
  return [
    ...required,
    ...formatHint(`${base}.firstName`, p.firstName, isName),
    ...formatHint(`${base}.lastName`, p.lastName, isName),
    ...formatHint(`${base}.title`, p.title, isTitle),
    ...formatHint(`${base}.birthDate`, p.birthDate, isDate),
    ...formatHint(`${base}.birthNumber`, p.birthNumber, isBirthNumber),
    ...birth,
  ];
};

const rangeHint = (
  path: string,
  raw: string,
  [min, max]: readonly [number, number],
  hint: HintKey,
): ReadonlyArray<Hint> => {
  const value = whole(raw);
  return value === undefined || (value >= min && value <= max) ? [] : [{ path, hint }];
};

/** §35c(1): the months of the first, and of the second, children in a year. */
const ORDER_MONTHS_CAP = 12;
const MONTHS = [0, 12] as const;
const SOME_MONTHS = [1, 12] as const;
const CZK = [0, 99_999_999_999] as const;

const aboveHint = (path: string, part: string, total: string): ReadonlyArray<Hint> => {
  const ztpp = whole(part);
  if (ztpp === undefined || Number.isNaN(ztpp)) return [];
  return ztpp > (whole(total) ?? 0) ? [{ path, hint: "ztppAboveMonths" }] : [];
};

/** An entry exists once the child's order or months were edited, so its months are required. */
const childYearHints = (base: string, entry: ChildYearDraft | undefined, id: string) => {
  if (entry === undefined) return [];
  const path = `${base}.children.${id}`;
  return [
    ...(trimmed(entry.months) === undefined
      ? [{ path: `${path}.months`, hint: "required" as const }]
      : rangeHint(`${path}.months`, entry.months, MONTHS, "months")),
    ...rangeHint(`${path}.ztppMonths`, entry.ztppMonths, MONTHS, "months"),
    ...aboveHint(`${path}.ztppMonths`, entry.ztppMonths, entry.months),
  ];
};

/**
 * §35c(1): the first children's months, and the second children's, add up to at most 12 each.
 * Named in the order of the children, as the server names them.
 */
const orderCapHints = (
  base: string,
  draft: TaxProfileDraft,
  year: YearDraft,
): ReadonlyArray<Hint> => {
  const totals = new Map<TaxChildOrder, number>();
  return Arr.flatMap(draft.children, (child): ReadonlyArray<Hint> => {
    const entry = Option.getOrUndefined(Rec.get(year.children, child.id));
    const held = entry === undefined ? undefined : whole(entry.months);
    if (entry === undefined || held === undefined || Number.isNaN(held) || entry.order === 3) {
      return [];
    }
    const running = (totals.get(entry.order) ?? 0) + held;
    totals.set(entry.order, running);
    return running > ORDER_MONTHS_CAP
      ? [{ path: `${base}.children.${child.id}.months`, hint: "orderMonthsAbove" }]
      : [];
  });
};

const yearHints = (draft: TaxProfileDraft, key: string, year: YearDraft): ReadonlyArray<Hint> => {
  const base = `years.${key}`;
  const v = year.values;
  return [
    ...rangeHint(`${base}.activityMonths`, v.activityMonths, SOME_MONTHS, "months"),
    ...(draft.hasSpouse
      ? [
          ...rangeHint(`${base}.spouseMonths`, v.spouseMonths, MONTHS, "months"),
          ...rangeHint(`${base}.spouseZtppMonths`, v.spouseZtppMonths, MONTHS, "months"),
          ...aboveHint(`${base}.spouseZtppMonths`, v.spouseZtppMonths, v.spouseMonths),
        ]
      : []),
    ...(year.disability === "none"
      ? []
      : rangeHint(`${base}.disabilityMonths`, v.disabilityMonths, MONTHS, "months")),
    ...rangeHint(`${base}.ztppMonths`, v.ztppMonths, MONTHS, "months"),
    ...Arr.flatMap(draft.children, (child) =>
      childYearHints(base, Option.getOrUndefined(Rec.get(year.children, child.id)), child.id),
    ),
    ...orderCapHints(base, draft, year),
    ...Arr.flatMap(DEDUCTION_FIELDS, (field) =>
      field === "mortgageMonths"
        ? rangeHint(`${base}.deductions.${field}`, v[field], SOME_MONTHS, "months")
        : rangeHint(`${base}.deductions.${field}`, v[field], CZK, "czk"),
    ),
    ...Arr.flatMap(ADVANCE_FIELDS, (field) =>
      rangeHint(`${base}.advances.${field}`, v[field], CZK, "czk"),
    ),
  ];
};

/** What the server would refuse, where it is cheap to tell before saving. */
export const hintsOf: {
  (today: string): (draft: TaxProfileDraft) => ReadonlyArray<Hint>;
  (draft: TaxProfileDraft, today: string): ReadonlyArray<Hint>;
} = Fn.dual(
  2,
  (draft: TaxProfileDraft, today: string): ReadonlyArray<Hint> => [
    ...formatHint("firstName", trimmed(draft.fields.firstName), isName),
    ...formatHint("lastName", trimmed(draft.fields.lastName), isName),
    ...formatHint("title", trimmed(draft.fields.title), isTitle),
    ...formatHint("birthNumber", compact(draft.fields.birthNumber), isBirthNumber),
    ...formatHint("workplaceCode", trimmed(draft.fields.workplaceCode), isWorkplace),
    ...formatHint("czNace", trimmed(draft.fields.czNace), isNace),
    ...(draft.hasSpouse ? personHints("spouse", draft.spouse, today) : []),
    ...Arr.flatMap(draft.children, (child, index) =>
      personHints(`children.${index}`, child.person, today),
    ),
    ...Arr.flatMap(Rec.toEntries(draft.years), ([key, year]) => yearHints(draft, key, year)),
  ],
);
