/**
 * The `Document → Contact → Workspace` override chain (core-ports 4.2, ui-port-contracts 8.15)
 * with a source badge per value, plus the "Billing defaults" form state of the Contact editor.
 * Resolution delegates to `@kvitbit/domain/engines`; only `OverrideForm` lives here.
 */

import type {
  ContactDefaults,
  DocumentKind,
  NumberingSeriesId,
  ReminderPolicy,
} from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import * as Predicate from "effect/Predicate";
import * as Rec from "effect/Record";
import * as Result from "effect/Result";

export type {
  DocumentOverrides as DocumentBillingValues,
  EffectiveBilling,
  PartialWorkspaceBillingDefaults as WorkspaceBillingDefaults,
  Resolved,
  SettingLayers,
  SettingSource,
} from "@kvitbit/domain/engines";
export {
  PRODUCT_DEFAULTS,
  resolveBilling,
  resolveContactReminders as resolveReminders,
  resolveSetting,
} from "@kvitbit/domain/engines";

// --- Contact "Billing defaults" form ------------------------------------------------------------

type ScalarOverrideField = "currency" | "language" | "dueDays" | "paymentMethod" | "defaultNote";

export interface OverrideForm {
  /** As loaded (`ContactView.defaults`); `{}` for a new Contact. */
  readonly initial: ContactDefaults;
  readonly current: ContactDefaults;
}

const withoutKey = <K extends keyof ContactDefaults>(
  value: ContactDefaults,
  key: K,
): ContactDefaults => {
  const { [key]: _removed, ...rest } = value;
  return rest;
};

const normalizeDefaults = (defaults: ContactDefaults): ContactDefaults => {
  let out = defaults;
  const series = out.preferredSeriesByKind;
  if (
    series !== undefined &&
    Arr.every(Rec.values<string, NumberingSeriesId | undefined>(series), (id) => id === undefined)
  ) {
    out = withoutKey(out, "preferredSeriesByKind");
  }
  // Absent behaves as inherit, so both spell the same stored state.
  if (out.reminderPolicy?.mode === "inherit") out = withoutKey(out, "reminderPolicy");
  return out;
};

const definedEntries = <A>(value: A): ReadonlyArray<readonly [string, unknown]> => {
  if (Arr.isArray(value)) {
    return Arr.filterMap(value, (entry, index) =>
      entry === undefined ? Result.failVoid : Result.succeed([String(index), entry] as const),
    );
  }
  if (!Predicate.isObject(value)) return [];
  return Arr.filterMap(Rec.keys(value), (key) => {
    const entry = value[key];
    return entry === undefined ? Result.failVoid : Result.succeed([key, entry] as const);
  });
};

const deepEqual = <A>(a: A, b: A): boolean => {
  if (a === b) return true;
  if (!(Predicate.isObjectOrArray(a) && Predicate.isObjectOrArray(b))) return false;
  if (Arr.isArray(a) !== Arr.isArray(b)) return false;
  const entriesA = definedEntries(a);
  const entriesB = definedEntries(b);
  if (entriesA.length !== entriesB.length) return false;
  const bByKey = new Map(entriesB);
  return Arr.every(entriesA, ([key, value]) => deepEqual(value, bByKey.get(key)));
};

type OverrideFieldKey = keyof ContactDefaults;

const OVERRIDE_FIELD_RECORD = {
  currency: true,
  language: true,
  dueDays: true,
  paymentMethod: true,
  preferredSeriesByKind: true,
  defaultNote: true,
  reminderPolicy: true,
  emailTexts: true,
} as const satisfies Readonly<Record<OverrideFieldKey, true>>;

const OVERRIDE_FIELD_KEYS: ReadonlyArray<OverrideFieldKey> = Rec.keys(OVERRIDE_FIELD_RECORD);

export const OverrideForm = {
  init: (initial: ContactDefaults = {}): OverrideForm => {
    const normalized = normalizeDefaults(initial);
    return { initial: normalized, current: normalized };
  },
  /** Sets this Contact's own value for a scalar field. */
  set: <F extends ScalarOverrideField>(
    form: OverrideForm,
    field: F,
    value: NonNullable<ContactDefaults[F]>,
  ): OverrideForm => ({ ...form, current: { ...form.current, [field]: value } }),
  /** "Use Workspace default": clears the field so the Workspace value applies again. */
  clear: (form: OverrideForm, field: OverrideFieldKey): OverrideForm => ({
    ...form,
    current: withoutKey(form.current, field),
  }),
  /** Sets or (with `null`) clears the preferred series for one kind. */
  setSeries: (
    form: OverrideForm,
    kind: DocumentKind,
    series: NumberingSeriesId | null,
  ): OverrideForm => {
    const map = { ...form.current.preferredSeriesByKind };
    if (series === null) delete map[kind];
    else map[kind] = series;
    return { ...form, current: normalizeDefaults({ ...form.current, preferredSeriesByKind: map }) };
  },
  setReminderPolicy: (form: OverrideForm, policy: ReminderPolicy): OverrideForm => ({
    ...form,
    current: normalizeDefaults({ ...form.current, reminderPolicy: policy }),
  }),
  isOverridden: (form: OverrideForm, field: OverrideFieldKey): boolean =>
    form.current[field] !== undefined,
  /** Fields whose value differs from the loaded one. */
  dirtyFields: (form: OverrideForm): ReadonlyArray<OverrideFieldKey> =>
    Arr.filter(OVERRIDE_FIELD_KEYS, (k) => !deepEqual(form.initial[k], form.current[k])),
  isDirty: (form: OverrideForm): boolean => OverrideForm.dirtyFields(form).length > 0,
  /** `ContactInput.defaults` to send: only the fields this Contact overrides. */
  toInput: (form: OverrideForm): ContactDefaults => normalizeDefaults(form.current),
};
