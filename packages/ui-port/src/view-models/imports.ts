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

/** Whether the files hold anything of a category the person left selected. */
export const hasSelectedImportItems = ({
  preview,
  include,
}: {
  readonly preview: ImportInspection["preview"];
  readonly include: ImportSelection;
}): boolean => {
  const counts = importPreviewCounts(preview);
  return Rec.some(counts, (count, category) => count > 0 && include[category]);
};

export const toggleImportCategory: {
  (category: keyof ImportSelection): (selection: ImportSelection) => ImportSelection;
  (selection: ImportSelection, category: keyof ImportSelection): ImportSelection;
} = Fn.dual(2, (selection: ImportSelection, category: keyof ImportSelection): ImportSelection => {
  const next = { ...selection, [category]: !selection[category] };
  const documents = next.contacts && next.documents;
  return { ...next, documents, payments: next.payments && (documents || next.expenses) };
});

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
