/**
 * Standard address book parsers: CSV contacts and vCard (.vcf).
 */

import * as EffectArray from "effect/Array";
import * as EffectString from "effect/String";
import type { ParsedFragment } from "./fakturoidXml";
import { parseCountry, parseEmails } from "./normalize";
import type { ImportedContact } from "./types";

const VCARD_BEGIN_RE = /BEGIN:VCARD/i;
const TRAILING_SEMI_RE = /;+$/;

const splitCsvLine = (line: string, delimiter: string): ReadonlyArray<string> => {
  const out: Array<string> = [];
  let current = "";
  let inQuotes = false;
  for (const ch of line) {
    if (ch === '"') {
      inQuotes = !inQuotes;
      continue;
    }
    if (ch === delimiter && !inQuotes) {
      out.push(EffectString.trim(current));
      current = "";
      continue;
    }
    current += ch;
  }
  out.push(EffectString.trim(current));
  return out;
};

const pickColumn = (
  headers: ReadonlyArray<string>,
  values: ReadonlyArray<string>,
  aliases: ReadonlyArray<string>,
): string | null => {
  for (const alias of aliases) {
    const idx = headers.indexOf(alias);
    const raw = idx >= 0 ? values[idx] : undefined;
    const value = raw !== undefined ? EffectString.trim(raw) : "";
    if (value.length > 0) {
      return value;
    }
  }
  return null;
};

export const parseContactsCsv = (csv: string): ParsedFragment => {
  const lines = EffectArray.filter(
    EffectArray.map(
      EffectString.split("\n")(EffectString.replace(/\r\n/g, "\n")(csv)),
      EffectString.trim,
    ),
    (l) => l.length > 0,
  );
  const headerLine = lines[0];
  if (headerLine === undefined) {
    return { contacts: [], documents: [], expenses: [], warnings: [] };
  }

  const delimiter = EffectString.includes(";")(headerLine) ? ";" : ",";
  const headers = EffectArray.map(splitCsvLine(headerLine, delimiter), EffectString.toLowerCase);
  const contacts: Array<ImportedContact> = [];

  for (let i = 1; i < lines.length; i += 1) {
    const row = lines[i];
    if (row === undefined) {
      continue;
    }
    const vals = splitCsvLine(row, delimiter);
    const name = pickColumn(headers, vals, ["name", "název", "nazev", "company", "firma"]);
    if (name === null) {
      continue;
    }
    contacts.push({
      externalId: `csv-contact-${i}`,
      name,
      roles: ["customer"],
      ico: pickColumn(headers, vals, ["ico", "ičo", "registration_no", "ic"]),
      dic: pickColumn(headers, vals, ["dic", "dič", "vat_no"]),
      address: {
        street: pickColumn(headers, vals, ["street", "ulice"]),
        city: pickColumn(headers, vals, ["city", "město", "mesto"]),
        postalCode: pickColumn(headers, vals, ["zip", "postal_code", "psč", "psc"]),
        country: parseCountry(pickColumn(headers, vals, ["country", "země", "zeme"])),
      },
      billingEmails: parseEmails([pickColumn(headers, vals, ["email", "e-mail"])]),
      phone: pickColumn(headers, vals, ["phone", "telefon", "tel"]),
      note: pickColumn(headers, vals, ["note", "poznámka", "private_note"]),
    });
  }

  return { contacts, documents: [], expenses: [], warnings: [] };
};

const getVcardProp = (block: string, prefix: string): string | null => {
  const re = new RegExp(`^${prefix}(?:;[^:]*)?:(.*)$`, "im");
  const raw = re.exec(block)?.[1];
  if (raw === undefined) {
    return null;
  }
  const val = EffectString.trim(raw);
  return val.length > 0 ? val : null;
};

const trimOrNull = (raw: string | undefined): string | null => {
  if (raw === undefined) {
    return null;
  }
  const trimmed = EffectString.trim(raw);
  return trimmed.length > 0 ? trimmed : null;
};

const parseVcardAddress = (adrRaw: string | null) => {
  const adr = adrRaw !== null ? EffectString.split(";")(adrRaw) : [];
  return {
    street: trimOrNull(adr[2]),
    city: trimOrNull(adr[3]),
    postalCode: trimOrNull(adr[5]),
    country: parseCountry(adr[6]),
  };
};

export const parseVcard = (vcf: string): ParsedFragment => {
  const blocks = EffectArray.drop(1)(EffectString.split(VCARD_BEGIN_RE)(vcf));
  const contacts: Array<ImportedContact> = [];

  for (let i = 0; i < blocks.length; i += 1) {
    const block = blocks[i];
    if (block === undefined) {
      continue;
    }
    const org = getVcardProp(block, "ORG");
    const name =
      org !== null ? EffectString.replace(TRAILING_SEMI_RE, "")(org) : getVcardProp(block, "FN");
    if (name === null || name.length === 0) {
      continue;
    }
    contacts.push({
      externalId: `vcard-${i}`,
      name,
      roles: ["customer"],
      ico: null,
      dic: null,
      address: parseVcardAddress(getVcardProp(block, "ADR")),
      billingEmails: parseEmails([getVcardProp(block, "EMAIL")]),
      phone: getVcardProp(block, "TEL"),
      note: getVcardProp(block, "NOTE"),
    });
  }

  return { contacts, documents: [], expenses: [], warnings: [] };
};
