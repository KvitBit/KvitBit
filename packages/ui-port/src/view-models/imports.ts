import type {
  ImportExecuteResponse,
  ImportFilePayload,
  ImportIncludeSchema,
  ImportInspectResponse,
  ImportProviderIdSchema,
} from "@kvitbit/api-contract";
import * as Arr from "effect/Array";
import * as Fn from "effect/Function";
import * as Str from "effect/String";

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

type Language = "en" | "cs";
type Guide = readonly [string, string, string];

const guides = {
  en: {
    fakturoid: [
      "Go to Kontakty → Exportovat and choose XML.",
      "Go to Faktury → Export and choose Fakturoid XML.",
      "For expenses, go to Náklady → Export and choose Fakturoid XML.",
    ],
    idoklad: [
      "Go to Nastavení → Aplikace → Export and choose Pohoda XML.",
      "Go to Adresář → Export and choose CSV.",
      "For expenses, go to Nákup → Export and choose Pohoda XML.",
    ],
    vyfakturuj: [
      "Go to Exporty → Export dokladů.",
      "Export documents as Pohoda XML.",
      "Go to Adresář → Export and choose Pohoda XML or CSV.",
    ],
    mpohoda: [
      "Go to Soubor → Datová komunikace → XML export.",
      "Export invoices and expenses as Pohoda XML.",
      "Go to Adresář → Export and choose Pohoda XML for contacts.",
    ],
    superfaktura: [
      "Go to Nástroje → Export agendy.",
      "Export invoices and expenses as Pohoda XML.",
      "Go to Kontakty → Export and choose CSV.",
    ],
    fakturaonline: [
      "Go to Exporty.",
      "Export invoices as Pohoda XML.",
      "Go to Kontakty → Export and choose CSV.",
    ],
    other: [
      "Open the export menu in your current app.",
      "Export invoices as ISDOC or Pohoda XML.",
      "Export contacts as CSV or vCard.",
    ],
  },
  cs: {
    fakturoid: [
      "V nabídce Kontakty → Exportovat vyberte XML.",
      "V nabídce Faktury → Export vyberte Fakturoid XML.",
      "Náklady vyexportujte v nabídce Náklady → Export jako Fakturoid XML.",
    ],
    idoklad: [
      "V nabídce Nastavení → Aplikace → Export vyberte Pohoda XML.",
      "V nabídce Adresář → Export vyberte CSV.",
      "Náklady vyexportujte v nabídce Nákup → Export jako Pohoda XML.",
    ],
    vyfakturuj: [
      "Otevřete nabídku Exporty → Export dokladů.",
      "Vyexportujte doklady jako Pohoda XML.",
      "V nabídce Adresář → Export vyberte Pohoda XML nebo CSV.",
    ],
    mpohoda: [
      "Otevřete nabídku Soubor → Datová komunikace → XML export.",
      "Vyexportujte faktury a náklady jako Pohoda XML.",
      "Kontakty vyexportujte v nabídce Adresář → Export jako Pohoda XML.",
    ],
    superfaktura: [
      "Otevřete nabídku Nástroje → Export agendy.",
      "Vyexportujte faktury a náklady jako Pohoda XML.",
      "V nabídce Kontakty → Export vyberte CSV.",
    ],
    fakturaonline: [
      "Otevřete nabídku Exporty.",
      "Vyexportujte faktury jako Pohoda XML.",
      "V nabídce Kontakty → Export vyberte CSV.",
    ],
    other: [
      "V původní aplikaci otevřete nabídku exportu.",
      "Vyexportujte faktury jako ISDOC nebo Pohoda XML.",
      "Vyexportujte kontakty jako CSV nebo vCard.",
    ],
  },
} satisfies Record<Language, Record<ImportProvider, Guide>>;

export const importGuide: {
  (provider: ImportProvider): (locale: Language) => Guide;
  (locale: Language, provider: ImportProvider): Guide;
} = Fn.dual(2, (locale: Language, provider: ImportProvider): Guide => guides[locale][provider]);

const copy = {
  en: {
    title: "Import data",
    choose: "Choose your current app",
    other: "Another app or file",
    export: "Export your data",
    exportFrom: (provider: string) => `Export from ${provider}`,
    instructions: "Export files",
    upload: "Upload exported files",
    addFiles: "Add files from device",
    chooseFiles: "Choose files",
    remove: "Remove file",
    back: "Back",
    continue: "Continue to preview",
    inspecting: "Checking files…",
    incomplete: "Incomplete format",
    incompleteDetails:
      "This CSV contains invoice totals. Use the XML export to include line items and VAT breakdowns.",
    useXml: "Choose XML instead",
    continueLossy: "Continue with other files",
    preview: "Ready to import",
    noData: "Choose an export with contacts, issued documents, payments, or expenses.",
    documentsNeedContacts: "Select Contacts to include issued documents.",
    paymentsNeedRecords: "Select Issued documents or Expenses to include payments.",
    contacts: "Contacts",
    documents: "Issued documents",
    payments: "Payments",
    expenses: "Expenses",
    matches: (count: number) => `Matched by IČO: ${count}`,
    skipNotice: "After completing the import, add these documents manually.",
    addSkippedManually: "Add these documents manually.",
    showDetails: "Show details",
    hideDetails: "Hide details",
    details: "Import details",
    number: "Document number",
    customer: "Contact",
    date: "Date",
    total: "Total",
    reason: "Reason",
    close: "Close",
    start: "Start import",
    importing: "Importing data…",
    complete: "Import complete",
    done: "Done",
    skipped: (count: number) => `Skipped items: ${count}`,
    download: "Download report",
    share: "Share report",
    invoices: "Go to invoices",
    restart: "Import more files",
    readError: "Couldn’t open the selected files.",
    inspectError: "Couldn’t check the files. Try again.",
    executeError: "Couldn’t complete the import. Try again.",
  },
  cs: {
    title: "Import dat",
    choose: "Vyberte původní aplikaci",
    other: "Jiná aplikace nebo soubor",
    export: "Exportujte data",
    exportFrom: (provider: string) => `Export z aplikace ${provider}`,
    instructions: "Exportujte soubory",
    upload: "Nahrajte exportované soubory",
    addFiles: "Přidat soubory ze zařízení",
    chooseFiles: "Vybrat soubory",
    remove: "Odebrat soubor",
    back: "Zpět",
    continue: "Pokračovat na náhled",
    inspecting: "Kontrolujeme soubory…",
    incomplete: "Neúplný formát",
    incompleteDetails:
      "CSV obsahuje celkové částky faktur. Pro import položek a rozpisu DPH použijte export XML.",
    useXml: "Vybrat soubor XML",
    continueLossy: "Pokračovat s ostatními soubory",
    preview: "Připraveno k importu",
    noData: "Vyberte export s kontakty, vydanými doklady, platbami nebo náklady.",
    documentsNeedContacts: "Pro import vydaných dokladů vyberte Kontakty.",
    paymentsNeedRecords: "Pro import plateb vyberte Vydané doklady nebo Náklady.",
    contacts: "Kontakty",
    documents: "Vydané doklady",
    payments: "Platby",
    expenses: "Náklady",
    matches: (count: number) => `Spárováno podle IČO: ${count}`,
    skipNotice: "Po dokončení importu přidejte tyto doklady ručně.",
    addSkippedManually: "Přidejte tyto doklady ručně.",
    showDetails: "Zobrazit podrobnosti",
    hideDetails: "Skrýt podrobnosti",
    details: "Podrobnosti importu",
    number: "Číslo dokladu",
    customer: "Kontakt",
    date: "Datum",
    total: "Celkem",
    reason: "Důvod",
    close: "Zavřít",
    start: "Spustit import",
    importing: "Importujeme data…",
    complete: "Import dokončen",
    done: "Hotovo",
    skipped: (count: number) => `Přeskočené položky: ${count}`,
    download: "Stáhnout přehled",
    share: "Sdílet přehled",
    invoices: "Přejít na faktury",
    restart: "Importovat další soubory",
    readError: "Vybrané soubory se nepodařilo otevřít.",
    inspectError: "Soubory se nepodařilo zkontrolovat. Zkuste to znovu.",
    executeError: "Import se nepodařilo dokončit. Zkuste to znovu.",
  },
};

export const importCopy = (locale: Language) => copy[locale];

const warningReasons: Readonly<Record<string, { readonly en: string; readonly cs: string }>> = {
  "document.unsupported_type": { en: "Unsupported document type", cs: "Nepodporovaný typ dokladu" },
  "document.missing_date": { en: "Missing issue date", cs: "Chybí datum vystavení" },
  "document.empty_lines": { en: "Missing line items", cs: "Chybí položky dokladu" },
  "document.missing_contact": {
    en: "Contact could not be matched",
    cs: "Kontakt se nepodařilo spárovat",
  },
  "vat.historical_rate": {
    en: "VAT rate adjusted. Check the totals.",
    cs: "Sazba DPH byla upravena. Zkontrolujte celkové částky.",
  },
};

export const importWarningReason: {
  (locale: Language): (warning: ImportWarning) => string;
  (warning: ImportWarning, locale: Language): string;
} = Fn.dual(
  2,
  (warning: ImportWarning, locale: Language): string =>
    warningReasons[warning.code]?.[locale] ?? warning.code,
);

export const isSkippedImportItem = (warning: ImportWarning) =>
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
  (locale: Language): (warnings: readonly ImportWarning[]) => string;
  (warnings: readonly ImportWarning[], locale: Language): string;
} = Fn.dual(2, (warnings: readonly ImportWarning[], locale: Language): string => {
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
