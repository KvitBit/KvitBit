import type {
  ImportExecuteResponse,
  ImportFilePayload,
  ImportIncludeSchema,
  ImportInspectResponse,
  ImportProviderIdSchema,
} from "@kvitbit/api-contract";
import { roleCan } from "@kvitbit/core/contract";
import { byLocale, type Locale, Role } from "@kvitbit/domain/contract";
import * as Fn from "effect/Function";
import * as Rec from "effect/Record";
import * as Schema from "effect/Schema";
import {
  type ExplainedImportWarning,
  type ImportCopy,
  type ImportGuide,
  importCopies,
  importGuides,
  importWarningReasons,
} from "./imports-copy";

export type ImportProvider = typeof ImportProviderIdSchema.Type;
export type ImportFile = typeof ImportFilePayload.Type;
export type ImportSelection = typeof ImportIncludeSchema.Type;
export type ImportInspection = typeof ImportInspectResponse.Type;
export type ImportWarning = (typeof ImportExecuteResponse.Type)["warnings"][number];

/**
 * Everything is selected until the person says otherwise. A category the files show nothing of yet
 * stays selected too, so that a replacement for an unreadable file still brings its rows.
 */
export const initialImportSelection: ImportSelection = {
  contacts: true,
  documents: true,
  payments: true,
  expenses: true,
};

/** How many items of each category the import takes, including the ones that need fixing first. */
export const importPreviewCounts = (
  preview: ImportInspection["preview"],
): Readonly<Record<keyof ImportSelection, number>> =>
  preview.plan ?? {
    contacts: preview.contactsTotal,
    documents: preview.invoicesCount + preview.proformasCount,
    payments: preview.paymentsCount,
    expenses: preview.expensesCount,
  };

interface ImportSelectionState {
  readonly preview: ImportInspection["preview"];
  readonly include: ImportSelection;
}

export interface ImportCategoryChoice {
  readonly count: number;
  /** The category is selected and the files hold something of it. */
  readonly selected: boolean;
  /** What must be selected before this category can be. */
  readonly needs: "contacts" | "records" | null;
}

/**
 * What each category's control shows. The selection holds only what the person chose, so a category
 * counts as selected here when the files also hold some of it and what it needs is selected.
 */
export const importCategoryChoices = ({
  preview,
  include,
}: ImportSelectionState): Readonly<Record<keyof ImportSelection, ImportCategoryChoice>> => {
  const counts = importPreviewCounts(preview);
  const documents = include.contacts && include.documents && counts.documents > 0;
  const expenses = include.expenses && counts.expenses > 0;
  const records = documents || expenses;
  return {
    contacts: {
      count: counts.contacts,
      selected: include.contacts && counts.contacts > 0,
      needs: null,
    },
    documents: {
      count: counts.documents,
      selected: documents,
      needs: include.contacts ? null : "contacts",
    },
    payments: {
      count: counts.payments,
      selected: records && include.payments && counts.payments > 0,
      needs: records ? null : "records",
    },
    expenses: { count: counts.expenses, selected: expenses, needs: null },
  };
};

/** Whether the files hold anything of a category the person left selected. */
export const hasSelectedImportItems = (state: ImportSelectionState): boolean =>
  Rec.some(importCategoryChoices(state), (choice) => choice.selected);

/**
 * Changes only the category the person touched. What depends on it follows from
 * `importCategoryChoices`, so turning it back on restores the rest, including empty categories.
 */
export const toggleImportCategory: {
  (category: keyof ImportSelection): (include: ImportSelection) => ImportSelection;
  (include: ImportSelection, category: keyof ImportSelection): ImportSelection;
} = Fn.dual(
  2,
  (include: ImportSelection, category: keyof ImportSelection): ImportSelection => ({
    ...include,
    [category]: !include[category],
  }),
);

/** The selection an import starts with. It also decides what later replacement files bring. */
export const importSelectionToStart = (include: ImportSelection): ImportSelection => {
  const documents = include.contacts && include.documents;
  return { ...include, documents, payments: include.payments && (documents || include.expenses) };
};

export type ImportProviderOption =
  | {
      readonly id: Exclude<ImportProvider, "other">;
      readonly name: string;
      readonly monogram: string;
    }
  | {
      readonly id: "other";
      readonly name: null;
      readonly monogram: null;
    };

export const importProviders = [
  { id: "fakturoid", name: "Fakturoid", monogram: "FA" },
  { id: "idoklad", name: "iDoklad", monogram: "iD" },
  { id: "vyfakturuj", name: "Vyfakturuj.cz", monogram: "VY" },
  { id: "mpohoda", name: "mPohoda / Pohoda", monogram: "mP" },
  { id: "superfaktura", name: "SuperFaktura", monogram: "SF" },
  { id: "fakturaonline", name: "FakturaOnline", monogram: "FO" },
  { id: "other", name: null, monogram: null },
] as const satisfies readonly ImportProviderOption[];

const isRole = Schema.is(Role);

export const canImportData = (role: string | null | undefined) =>
  isRole(role) && roleCan(role, "import.run");

export type { ImportCopy, ImportGuide } from "./imports-copy";
/** Where clients before import sessions kept a recovery record; read only to delete it. */
export const pendingImportStorageKey = ({
  workspaceId,
  userId,
}: {
  readonly workspaceId: string;
  readonly userId: string;
}): string => `kvitbit:import-recovery:${userId}:${workspaceId}`;

export const importGuide: {
  (provider: ImportProvider): (locale: Locale) => ImportGuide;
  (locale: Locale, provider: ImportProvider): ImportGuide;
} = Fn.dual(
  2,
  (locale: Locale, provider: ImportProvider): ImportGuide =>
    byLocale(locale, importGuides)[provider],
);

export const importCopy = (locale: Locale): ImportCopy => byLocale(locale, importCopies);

const explained: ReadonlySet<string> = new Set(Rec.keys(importWarningReasons.en));

const isExplained = (code: string): code is ExplainedImportWarning => explained.has(code);

export const importWarningReason: {
  (locale: Locale): (warning: ImportWarning) => string;
  (warning: ImportWarning, locale: Locale): string;
} = Fn.dual(2, (warning: ImportWarning, locale: Locale): string => {
  if (!isExplained(warning.code)) return warning.code;
  const reason = byLocale(locale, importWarningReasons)[warning.code];
  return warning.code === "import.invalid" ? `${reason} — ${warning.message}` : reason;
});

export const isSkippedImportItem = (warning: ImportWarning) =>
  warning.code === "import.invalid" ||
  warning.code === "document.unsupported_type" ||
  warning.code === "document.missing_date" ||
  warning.code === "document.empty_lines" ||
  warning.code === "document.missing_contact";
