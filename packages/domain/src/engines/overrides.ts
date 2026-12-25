/**
 * The Document → Contact → Workspace override chain (core-ports 4.2, ui-port-contracts 8.15)
 * with provenance per resolved value, plus the effective reminder policy (rule D16).
 * Core reads `.value` via `resolveDocumentDefaults`; UI adapters get full `Resolved<A>` provenance
 * via `resolveBilling` and `resolveContactReminders`.
 */

import * as Fn from "effect/Function";
import * as Predicate from "effect/Predicate";
import type { ContactDefaults, ReminderPolicy } from "../contact";
import type { NumberingSeriesId } from "../ids";
import { CurrencyCode, DocumentKind, type Locale, type PaymentMethod } from "../vocabulary";

/** Where an effective value came from. `default` is the product fallback below the Workspace. */
export type SettingSource = "document" | "contact" | "workspace" | "default";

const ORDER = ["document", "contact", "workspace"] as const;
export type SettingLevel = (typeof ORDER)[number];

export interface Resolved<A> {
  readonly value: A;
  readonly source: SettingSource;
  /** True when this level set its own value (`source` is the level asked about). */
  readonly overridden: boolean;
  /** What applies when this level's own value is cleared (the "Workspace default" hint). */
  readonly inherited: A;
  /** The inherited value's source. */
  readonly inheritedSource: SettingSource;
}

export interface SettingLayers<A> {
  readonly document?: A | undefined;
  readonly contact?: A | undefined;
  readonly workspace?: A | undefined;
  readonly fallback: A;
}

const firstSet = <A>(
  layers: SettingLayers<A>,
  from: number,
): { readonly value: A; readonly source: SettingSource } => {
  for (let i = from; i < ORDER.length; i++) {
    const level = ORDER[i];
    if (level === undefined) continue;
    const value = layers[level];
    if (value !== undefined) return { value, source: level };
  }
  return { value: layers.fallback, source: "default" };
};

/**
 * Resolves one setting as seen from `at` (default `document`): the first level from `at`
 * downwards that sets a value wins, else the product fallback. `inherited` is what the levels
 * below `at` give, so clearing `at`'s own value yields exactly `inherited`.
 */
export const resolveSetting: {
  (at?: SettingLevel): <A>(layers: SettingLayers<A>) => Resolved<A>;
  <A>(layers: SettingLayers<A>, at?: SettingLevel): Resolved<A>;
} = Fn.dual(
  (args) => Predicate.isObjectOrArray(args[0]),
  <A>(layers: SettingLayers<A>, at: SettingLevel = "document"): Resolved<A> => {
    const index = ORDER.indexOf(at);
    const own = firstSet(layers, index);
    const below = firstSet(layers, index + 1);
    return {
      value: own.value,
      source: own.source,
      overridden: own.source === at,
      inherited: below.value,
      inheritedSource: below.source,
    };
  },
);

/** Product fallbacks when the Workspace leaves a field unset. */
export const PRODUCT_DEFAULTS = {
  currency: CurrencyCode.make("CZK"),
  language: "cs",
  dueDays: 14,
  paymentMethod: "bank_transfer",
  defaultNote: "",
} as const;

/** A per-kind series map; a kind left out has no series at that level. */
export type SeriesByKind = { readonly [K in DocumentKind]?: NumberingSeriesId };

/** The complete Workspace level of the chain (core): every scalar is present. */
export interface WorkspaceBillingDefaults {
  readonly currency: CurrencyCode;
  readonly language: Locale;
  readonly dueDays: number;
  readonly paymentMethod: PaymentMethod;
  /** Default Numbering Series per kind. */
  readonly seriesByKind: SeriesByKind;
  readonly defaultNote: string | null;
}

/** Partial Workspace defaults (UI): absent fields fall back to `PRODUCT_DEFAULTS`. */
export interface PartialWorkspaceBillingDefaults {
  readonly currency?: CurrencyCode | undefined;
  readonly language?: Locale | undefined;
  readonly dueDays?: number | undefined;
  readonly paymentMethod?: PaymentMethod | undefined;
  /** Workspace default Numbering Series per kind. */
  readonly seriesByKind?: SeriesByKind | undefined;
  readonly defaultNote?: string | null | undefined;
}

/** Values set on the Document itself (input fields); `undefined` = not set. */
export interface DocumentOverrides {
  readonly currency?: CurrencyCode | undefined;
  readonly language?: Locale | undefined;
  readonly dueDays?: number | undefined;
  readonly paymentMethod?: PaymentMethod | undefined;
  readonly series?: NumberingSeriesId | undefined;
  readonly note?: string | undefined;
}

export interface ResolvedDocumentDefaults {
  readonly currency: CurrencyCode;
  readonly language: Locale;
  readonly dueDays: number;
  readonly paymentMethod: PaymentMethod;
  /** null when no level names a series for this kind. */
  readonly series: NumberingSeriesId | null;
  readonly note: string | null;
}

export interface EffectiveBilling {
  readonly currency: Resolved<CurrencyCode>;
  readonly language: Resolved<Locale>;
  readonly dueDays: Resolved<number>;
  readonly paymentMethod: Resolved<PaymentMethod>;
  /** None when neither the Contact nor the Workspace names a series for the kind. */
  readonly series: Resolved<NumberingSeriesId | null>;
  readonly note: Resolved<string>;
}

/** Contact `preferredSeriesByKind` merged over the Workspace map, kind by kind. */
export const mergeSeriesByKind: {
  (workspace: SeriesByKind): (contact: SeriesByKind | undefined) => SeriesByKind;
  (contact: SeriesByKind | undefined, workspace: SeriesByKind): SeriesByKind;
} = Fn.dual(2, (contact: SeriesByKind | undefined, workspace: SeriesByKind) => {
  const merged = { ...workspace };
  for (const kind of DocumentKind.literals) {
    const series = contact?.[kind];
    if (series !== undefined) merged[kind] = series;
  }
  return merged;
});

/** Provenance-aware resolution for `kind` along Document → Contact → Workspace → product default. */
export const resolveBilling = (input: {
  readonly kind: DocumentKind;
  readonly document?: DocumentOverrides | undefined;
  readonly contact?: ContactDefaults | undefined;
  readonly workspace: PartialWorkspaceBillingDefaults;
}): EffectiveBilling => {
  const d = input.document ?? {};
  const c = input.contact ?? {};
  const w = input.workspace;
  return {
    currency: resolveSetting({
      document: d.currency,
      contact: c.currency,
      workspace: w.currency,
      fallback: PRODUCT_DEFAULTS.currency,
    }),
    language: resolveSetting({
      document: d.language,
      contact: c.language,
      workspace: w.language,
      fallback: PRODUCT_DEFAULTS.language,
    }),
    dueDays: resolveSetting({
      document: d.dueDays,
      contact: c.dueDays,
      workspace: w.dueDays,
      fallback: PRODUCT_DEFAULTS.dueDays,
    }),
    paymentMethod: resolveSetting({
      document: d.paymentMethod,
      contact: c.paymentMethod,
      workspace: w.paymentMethod,
      fallback: PRODUCT_DEFAULTS.paymentMethod,
    }),
    series: resolveSetting<NumberingSeriesId | null>({
      document: d.series,
      contact: c.preferredSeriesByKind?.[input.kind],
      workspace: w.seriesByKind?.[input.kind],
      fallback: null,
    }),
    note: resolveSetting({
      document: d.note,
      contact: c.defaultNote,
      workspace: w.defaultNote ?? undefined,
      fallback: PRODUCT_DEFAULTS.defaultNote,
    }),
  };
};

/** Resolved scalar defaults for core (reads `.value` from the provenance chain). */
export const resolveDocumentDefaults = (input: {
  readonly kind: DocumentKind;
  readonly document?: DocumentOverrides | undefined;
  readonly contact?: ContactDefaults | undefined;
  readonly workspace: WorkspaceBillingDefaults;
}): ResolvedDocumentDefaults => {
  const billing = resolveBilling(input);
  return {
    currency: billing.currency.value,
    language: billing.language.value,
    dueDays: billing.dueDays.value,
    paymentMethod: billing.paymentMethod.value,
    series: billing.series.value,
    note: resolveSetting<string | null>({
      document: input.document?.note,
      contact: input.contact?.defaultNote,
      workspace: input.workspace.defaultNote,
      fallback: null,
    }).value,
  };
};

// Reminders (rule D16) ----------------------------------------------------------------------

/** What a `send` stored as `documents.reminders_choice`. */
export type RemindersChoice = "on" | "off" | "inherit";

/** The Workspace reminder schedule. */
export interface WorkspaceReminderPolicy {
  readonly enabled: boolean;
  /** Whether Proformas get reminders (the Workspace's Proforma setting). */
  readonly proformas: boolean;
  /** Days after the due date. */
  readonly offsetsDays: ReadonlyArray<number>;
}

export interface EffectiveReminders {
  readonly arms: boolean;
  /** Offsets the `PaymentReminders` payload carries; empty when nothing is armed. */
  readonly offsetsDays: ReadonlyArray<number>;
}

const NONE: EffectiveReminders = { arms: false, offsetsDays: [] };
const armed = (offsetsDays: ReadonlyArray<number>): EffectiveReminders =>
  offsetsDays.length === 0 ? NONE : { arms: true, offsetsDays };

/**
 * Rule D16. Only Invoices and Proformas are reminded. `off` arms nothing; a Contact on
 * `disabled` arms nothing unless the choice is `on`; `custom` uses its own offsets; `inherit`
 * (or no Contact policy) follows the Workspace (enabled flag and Proforma setting); an explicit
 * `on` with `disabled` or `inherit` uses the Workspace offsets regardless of those flags.
 */
export const resolveReminders = (input: {
  readonly kind: DocumentKind;
  readonly choice: RemindersChoice;
  readonly contact?: ReminderPolicy | undefined;
  readonly workspace: WorkspaceReminderPolicy;
}): EffectiveReminders => {
  const { kind, choice, workspace } = input;
  if (kind !== "invoice" && kind !== "proforma") return NONE;
  if (choice === "off") return NONE;
  const { contact } = input;
  if (contact?.mode === "custom") return armed(contact.offsetsDays);
  if (contact?.mode === "disabled") return choice === "on" ? armed(workspace.offsetsDays) : NONE;
  return choice === "on" || (workspace.enabled && (kind === "invoice" || workspace.proformas))
    ? armed(workspace.offsetsDays)
    : NONE;
};

/** Provenance-aware reminder schedule for a Contact: `inherit` (or absent) follows the Workspace. */
export const resolveContactReminders: {
  (
    workspaceOffsetsDays: ReadonlyArray<number>,
  ): (contact: ReminderPolicy | undefined) => Resolved<ReadonlyArray<number>>;
  (
    contact: ReminderPolicy | undefined,
    workspaceOffsetsDays: ReadonlyArray<number>,
  ): Resolved<ReadonlyArray<number>>;
} = Fn.dual(
  2,
  (
    contact: ReminderPolicy | undefined,
    workspaceOffsetsDays: ReadonlyArray<number>,
  ): Resolved<ReadonlyArray<number>> => {
    let own: ReadonlyArray<number> | undefined;
    if (contact !== undefined && contact.mode !== "inherit") {
      own = contact.mode === "disabled" ? [] : contact.offsetsDays;
    }
    return resolveSetting(
      { contact: own, workspace: workspaceOffsetsDays, fallback: [] },
      "contact",
    );
  },
);
