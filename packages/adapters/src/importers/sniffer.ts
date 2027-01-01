/**
 * File format sniffer and multi-file bundler.
 * Auto-detects Fakturoid XML, Pohoda XML, ISDOC XML, CSV Contacts, vCard (.vcf),
 * and flags lossy formats (such as Fakturoid summary Invoices CSV).
 */

import * as EffectArray from "effect/Array";
import * as EffectString from "effect/String";
import { parseContactsCsv, parseVcard } from "./addressbook";
import { emptyFragment, type ParsedFragment } from "./drafts";
import { parseFakturoidXml } from "./fakturoidXml";
import { parseIsdocXml } from "./isdoc";
import { parsePohodaXml } from "./pohodaXml";
import type {
  DetectedCategory,
  DetectedFile,
  DetectedFormat,
  ImportedContact,
  ImportedDocument,
  ImportedExpense,
  ImportFileInput,
  ImportInspectResult,
  ImportProviderId,
  ImportWarning,
  LossyFormatWarning,
} from "./types";

const detectCategoryFromFragment = (fragment: ParsedFragment): DetectedCategory => {
  const hasC = fragment.contacts.length > 0;
  const hasD = fragment.documents.length > 0;
  const hasE = fragment.expenses.length > 0;
  const count = (hasC ? 1 : 0) + (hasD ? 1 : 0) + (hasE ? 1 : 0);
  if (count > 1) {
    return "mixed";
  }
  if (hasD) {
    return "invoices";
  }
  if (hasE) {
    return "expenses";
  }
  if (hasC) {
    return "contacts";
  }
  return "unknown";
};

const NEWLINE_RE = /\r?\n/;
const VCARD_HEADER_RE = /^BEGIN:VCARD/im;

const isFakturoidInvoicesCsv = (content: string): boolean => {
  const firstLine = EffectString.toLowerCase(EffectString.split(NEWLINE_RE)(content)[0] ?? "");
  return (
    (EffectString.includes("číslo")(firstLine) || EffectString.includes("number")(firstLine)) &&
    (EffectString.includes("celkem")(firstLine) || EffectString.includes("total")(firstLine)) &&
    (EffectString.includes("splatnost")(firstLine) || EffectString.includes("due_on")(firstLine))
  );
};

export const detectFormat = (file: ImportFileInput): DetectedFormat => {
  const lowerName = EffectString.toLowerCase(file.name);
  const trimmed = EffectString.trim(file.content);

  if (EffectString.endsWith(".vcf")(lowerName) || VCARD_HEADER_RE.test(trimmed)) {
    return "vcard";
  }
  if (EffectString.startsWith("<")(trimmed)) {
    if (EffectString.includes("<Invoice")(trimmed) && EffectString.includes("isdoc")(trimmed)) {
      return "isdoc_xml";
    }
    if (
      EffectString.includes("dataPack")(trimmed) ||
      EffectString.includes("inv:invoice")(trimmed) ||
      EffectString.includes("adb:addressbook")(trimmed)
    ) {
      return "pohoda_xml";
    }
    if (
      EffectString.includes("<subjects")(trimmed) ||
      EffectString.includes("<invoices")(trimmed) ||
      EffectString.includes("<expenses")(trimmed) ||
      EffectString.includes("<subject>")(trimmed) ||
      EffectString.includes("<invoice>")(trimmed) ||
      EffectString.includes("<expense>")(trimmed)
    ) {
      return "fakturoid_xml";
    }
  }
  if (
    EffectString.endsWith(".csv")(lowerName) ||
    EffectString.includes(",")(trimmed) ||
    EffectString.includes(";")(trimmed)
  ) {
    return isFakturoidInvoicesCsv(trimmed) ? "fakturoid_invoices_csv" : "contacts_csv";
  }
  return "unknown";
};

const buildLossyWarning = (fileName: string): LossyFormatWarning => ({
  fileName,
  format: "fakturoid_invoices_csv",
  title: "This CSV file is missing invoice line items",
  summary: `${fileName} only contains invoice totals.`,
  missing: [
    "Line item descriptions, quantities, and unit prices",
    "Per-line VAT breakdown on mixed-rate invoices",
    "Individual payment dates",
  ],
  recommendation: "Export Fakturoid XML from Faktury → Export for full invoice details.",
});

export const parseByFormat = ({
  format,
  content,
}: {
  readonly format: DetectedFormat;
  readonly content: string;
}): ParsedFragment => {
  switch (format) {
    case "fakturoid_xml":
      return parseFakturoidXml(content);
    case "pohoda_xml":
      return parsePohodaXml(content);
    case "isdoc_xml":
      return parseIsdocXml(content);
    case "contacts_csv":
      return parseContactsCsv(content);
    case "vcard":
      return parseVcard(content);
    default:
      return emptyFragment();
  }
};

/** Inspects uploaded files, detects formats & lossy warnings, and builds a canonical ImportBundle. */
export const inspectImportFiles = ({
  provider,
  files,
}: {
  readonly provider: ImportProviderId;
  readonly files: ReadonlyArray<ImportFileInput>;
}): ImportInspectResult => {
  const detectedFiles: Array<DetectedFile> = [];
  const lossyWarnings: Array<LossyFormatWarning> = [];
  const contacts: Array<ImportedContact> = [];
  const documents: Array<ImportedDocument> = [];
  const expenses: Array<ImportedExpense> = [];
  const warnings: Array<ImportWarning> = [];

  for (const file of files) {
    const format = detectFormat(file);
    if (format === "fakturoid_invoices_csv") {
      detectedFiles.push({
        name: file.name,
        format,
        category: "invoices",
        lossy: true,
        lossyReason: "Missing line items",
      });
      lossyWarnings.push(buildLossyWarning(file.name));
      continue;
    }

    const fragment = parseByFormat({ format, content: file.content });
    detectedFiles.push({
      name: file.name,
      format,
      category: detectCategoryFromFragment(fragment),
      lossy: false,
    });
    contacts.push(...fragment.contacts);
    documents.push(...fragment.documents);
    expenses.push(...fragment.expenses);
    warnings.push(...fragment.warnings);
  }

  const joinedNames = EffectArray.join(",")(EffectArray.map(files, (f) => f.name));

  return {
    bundle: {
      provider,
      sourceLabel: joinedNames.length > 0 ? joinedNames : provider,
      contacts,
      documents,
      expenses,
      warnings,
    },
    detectedFiles,
    lossyWarnings,
  };
};
