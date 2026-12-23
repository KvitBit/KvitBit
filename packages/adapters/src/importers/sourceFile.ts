/** Reads one uploaded file for an import session: its rows, contents and whether it is usable. */
import * as EffectArray from "effect/Array";
import * as Option from "effect/Option";
import * as EffectString from "effect/String";
import { emptyFragment, type SourceDrafts } from "./drafts";
import { detectFormat, parseByFormat } from "./sniffer";
import type { DetectedCategory, DetectedFormat, ImportFileInput } from "./types";

export type SourceFileProblem = "incomplete" | "unrecognized" | "empty";

export interface SourceFile {
  readonly format: DetectedFormat;
  readonly contents: DetectedCategory;
  readonly problem: SourceFileProblem | null;
  /** Complete rows only. An incomplete file still yields the rows before the break. */
  readonly drafts: SourceDrafts;
}

const PROLOG_RE = /^(?:\s|\uFEFF|<\?[\s\S]*?\?>|<!--[\s\S]*?-->|<!DOCTYPE[^>]*>)*/;
const ROOT_RE = /^<([^\s/>]+)(?:\s[^>]*)?>/;
const VCARD_BEGIN_RE = /^BEGIN:VCARD/gim;
const VCARD_END_RE = /^END:VCARD/gim;

const rootOf = (content: string): { readonly open: string; readonly name: string } | null => {
  const match = ROOT_RE.exec(EffectString.replace(PROLOG_RE, "")(content));
  return match?.[1] === undefined ? null : { open: match[0], name: match[1] };
};

/** Drops whitespace and comments after the root element, from the end so it stays linear. */
const withoutTrailer = (content: string): string => {
  let rest = EffectString.trimEnd(content);
  while (EffectString.endsWith("-->")(rest)) {
    const start = EffectString.lastIndexOf("<!--")(rest);
    if (Option.isNone(start)) return rest;
    rest = EffectString.trimEnd(EffectString.slice(0, start.value)(rest));
  }
  return rest;
};

// The parsers find blocks by regex and silently lose one that never closes. A document cut
// anywhere also loses its root's closing tag, so that is what tells a complete export apart.
const isIncompleteXml = (content: string): boolean => {
  const root = rootOf(content);
  if (root === null) return true;
  if (EffectString.endsWith("/>")(root.open)) return false;
  return !EffectString.endsWith(`</${root.name}>`)(withoutTrailer(content));
};

const occurrences = (content: string, pattern: RegExp): number =>
  EffectArray.fromIterable(EffectString.matchAll(pattern)(content)).length;

const isIncomplete = (format: DetectedFormat, content: string): boolean => {
  switch (format) {
    case "fakturoid_xml":
    case "pohoda_xml":
    case "isdoc_xml":
      return isIncompleteXml(content);
    case "vcard":
      return occurrences(content, VCARD_BEGIN_RE) !== occurrences(content, VCARD_END_RE);
    default:
      return false;
  }
};

const ROOT_CONTENTS: ReadonlyMap<string, DetectedCategory> = new Map([
  ["subjects", "contacts"],
  ["invoices", "invoices"],
  ["expenses", "expenses"],
]);

// Pohoda and ISDOC invoices carry their customer, which does not make the file a contact list.
const isInvoiceParty = (externalId: string): boolean =>
  EffectString.startsWith("pohoda-contact-")(externalId) ||
  EffectString.startsWith("isdoc-buyer-")(externalId);

const contentsOf = (drafts: SourceDrafts, content: string): DetectedCategory => {
  const ownContacts = EffectArray.some(
    drafts.contacts,
    ({ externalId }) => !isInvoiceParty(externalId),
  );
  const found = EffectArray.flatMap(
    [
      ["contacts", ownContacts],
      ["invoices", drafts.documents.length > 0],
      ["expenses", drafts.expenses.length > 0],
    ] as const,
    ([category, present]) => (present ? [category] : []),
  );
  if (found.length > 1) return "mixed";
  const [only] = found;
  return only ?? ROOT_CONTENTS.get(rootOf(content)?.name ?? "") ?? "unknown";
};

const LINE_RE = /\r?\n/;
const dataLines = (content: string): number =>
  EffectArray.filter(EffectString.split(LINE_RE)(content), EffectString.isNonEmpty).length;

const problemOf = (
  format: DetectedFormat,
  content: string,
  drafts: SourceDrafts,
): SourceFileProblem | null => {
  if (EffectString.trim(content) === "") return "empty";
  if (format === "unknown" || format === "fakturoid_invoices_csv") return "unrecognized";
  if (isIncomplete(format, content)) return "incomplete";
  if (format === "contacts_csv") {
    // Any text with a separator is read as CSV; without a single name it is something else.
    const named = EffectArray.some(drafts.contacts, ({ name }) => name !== null);
    if (named) return null;
    return dataLines(content) > 1 ? "unrecognized" : "empty";
  }
  return drafts.contacts.length + drafts.documents.length + drafts.expenses.length === 0
    ? "empty"
    : null;
};

/** Detects and parses one file. An unusable file yields no rows. */
export const readSourceFile = (file: ImportFileInput): SourceFile => {
  const format = detectFormat(file);
  if (format === "fakturoid_invoices_csv") {
    return {
      format,
      contents: "invoices",
      problem: "unrecognized",
      drafts: emptyFragment().drafts,
    };
  }
  const { drafts } = parseByFormat({ format, content: file.content });
  const problem = problemOf(format, file.content, drafts);
  return problem === "unrecognized" || problem === "empty"
    ? {
        format,
        contents: contentsOf(emptyFragment().drafts, file.content),
        problem,
        drafts: emptyFragment().drafts,
      }
    : { format, contents: contentsOf(drafts, file.content), problem, drafts };
};

/**
 * Whether `next` can stand in for `previous`. An unreadable file says nothing about what it held,
 * so any readable file may replace it.
 */
export const replacementProblem = ({
  previous,
  next,
}: {
  readonly previous: Pick<SourceFile, "format" | "contents" | "problem">;
  readonly next: Pick<SourceFile, "format" | "contents" | "problem">;
}): SourceFileProblem | "wrong_contents" | null => {
  if (next.problem !== null) return next.problem;
  // A cut file may have lost its second kind of row, so the full one can hold more.
  const compatible =
    previous.contents === "unknown" ||
    previous.contents === next.contents ||
    (previous.problem === "incomplete" && next.contents === "mixed");
  if (!compatible) return "wrong_contents";
  // Another format numbers its rows differently, so settled items could not be recognised.
  const readable = previous.problem === null || previous.problem === "incomplete";
  return readable && previous.format !== next.format ? "wrong_contents" : null;
};
