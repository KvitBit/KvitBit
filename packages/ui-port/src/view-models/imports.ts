import type {
  ImportExecuteResponse,
  ImportFilePayload,
  ImportIncludeSchema,
  ImportInspectResponse,
  ImportProviderIdSchema,
} from "@kvitbit/api-contract";
import { byLocale, type Locale } from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import * as Fn from "effect/Function";
import * as Rec from "effect/Record";
import * as Str from "effect/String";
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
export type ImportResult = typeof ImportExecuteResponse.Type;
export type ImportWarning = ImportResult["warnings"][number];

export const toggleImportCategory: {
  (category: keyof ImportSelection): (selection: ImportSelection) => ImportSelection;
  (selection: ImportSelection, category: keyof ImportSelection): ImportSelection;
} = Fn.dual(2, (selection: ImportSelection, category: keyof ImportSelection): ImportSelection => {
  const next = { ...selection, [category]: !selection[category] };
  const documents = next.contacts && next.documents;
  return { ...next, documents, payments: next.payments && (documents || next.expenses) };
});

const favicon = (domain: string) => `https://www.google.com/s2/favicons?domain=${domain}&sz=64`;

export const importProviders = [
  { id: "fakturoid", name: "Fakturoid", favicon: favicon("fakturoid.cz") },
  { id: "idoklad", name: "iDoklad", favicon: favicon("idoklad.cz") },
  { id: "vyfakturuj", name: "Vyfakturuj.cz", favicon: favicon("vyfakturuj.cz") },
  { id: "mpohoda", name: "mPohoda / Pohoda", favicon: favicon("mpohoda.cz") },
  { id: "superfaktura", name: "SuperFaktura", favicon: favicon("superfaktura.cz") },
  { id: "fakturaonline", name: "FakturaOnline", favicon: favicon("fakturaonline.cz") },
  { id: "other", name: "Another app or file", favicon: null },
] as const satisfies readonly { id: ImportProvider; name: string; favicon: string | null }[];

export const canImportData = (role: string | null | undefined) =>
  role === "owner" || role === "admin";

export type { ImportCopy, ImportGuide } from "./imports-copy";
export type {
  ImportOutcomeCountItem,
  ImportOutcomeView,
  ImportStatusLookupError,
  ImportStatusView,
} from "./imports-outcome";
export {
  canDismissImportOutcome,
  classifyImportStatusError,
  correctionPredecessorOf,
  decodePendingImport,
  describeImportOutcome,
  encodePendingImport,
  importFailureReasonCode,
  importOutcomeCopy,
  isConfirmedImportRejection,
  isImportConfirmedComplete,
  PendingImportRecord,
  pendingImportStorageKey,
  sanitizePendingImportStatus,
} from "./imports-outcome";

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

const spreadsheetFormula = /^[\s]*[=+@-]|^[\t\r\n]/;

const csvCell = (value: string | undefined) => {
  const text = value ?? "";
  const escaped = spreadsheetFormula.test(text) ? `'${text}` : text;
  return `"${Str.replaceAll(escaped, '"', '""')}"`;
};

export const importReport: {
  (locale: Locale): (warnings: readonly ImportWarning[]) => string;
  (warnings: readonly ImportWarning[], locale: Locale): string;
} = Fn.dual(2, (warnings: readonly ImportWarning[], locale: Locale): string => {
  const labels = importCopy(locale);
  const rows = Arr.map(warnings, (warning) => [
    warning.documentNumber ?? warning.externalId,
    warning.contactName,
    warning.date,
    warning.total,
    importWarningReason(warning, locale),
  ]);
  return Fn.pipe(
    [[labels.number, labels.customer, labels.date, labels.total, labels.reason], ...rows],
    Arr.map((row) => Fn.pipe(row, Arr.map(csvCell), Arr.join(","))),
    Arr.join("\r\n"),
  );
});
