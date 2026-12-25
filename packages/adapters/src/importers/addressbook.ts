/**
 * Standard address book parsers: CSV contacts and vCard (.vcf).
 */

import type { ContactRole } from "@kvitbit/domain/contract";
import * as EffectArray from "effect/Array";
import * as Result from "effect/Result";
import * as EffectString from "effect/String";
import { parseVCards, type VCardContact } from "../vcard";
import type { ParsedFragment } from "./fakturoidXml";
import { parseCountry, parseEmails } from "./normalize";
import type { ImportedContact, ImportWarning } from "./types";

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
  const warnings: Array<ImportWarning> = [];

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
    const externalId = `csv-contact-${i}`;
    contacts.push({
      externalId,
      name,
      roles: ["customer"],
      ico: pickColumn(headers, vals, ["ico", "ičo", "registration_no", "ic"]),
      dic: pickColumn(headers, vals, ["dic", "dič", "vat_no"]),
      address: {
        street: pickColumn(headers, vals, ["street", "ulice"]),
        city: pickColumn(headers, vals, ["city", "město", "mesto"]),
        postalCode: pickColumn(headers, vals, ["zip", "postal_code", "psč", "psc"]),
        country: parseCountry(pickColumn(headers, vals, ["country", "země", "zeme"]), {
          entity: "contact",
          externalId,
          contactName: name,
          warnings,
        }),
      },
      billingEmails: parseEmails([pickColumn(headers, vals, ["email", "e-mail"])]),
      phone: pickColumn(headers, vals, ["phone", "telefon", "tel"]),
      note: pickColumn(headers, vals, ["note", "poznámka", "private_note"]),
    });
  }

  return { contacts, documents: [], expenses: [], warnings };
};

const vcardRoles = (raw: ReadonlyArray<string>): readonly [ContactRole, ...Array<ContactRole>] => {
  const valid = EffectArray.filter(
    raw,
    (role): role is ContactRole => role === "customer" || role === "supplier",
  );
  const [first, ...rest] = valid;
  return first === undefined ? ["customer"] : [first, ...rest];
};

const toImportedVCard = (
  card: VCardContact,
  index: number,
  warnings: Array<ImportWarning>,
): ImportedContact | null => {
  const name = card.organization ?? (card.name.length > 0 ? card.name : null);
  if (name === null) return null;
  const externalId = card.uid ?? `vcard-${index}`;
  return {
    externalId,
    name,
    roles: vcardRoles(card.roles),
    ico: card.ico,
    dic: card.dic,
    address: {
      street: card.street,
      city: card.city,
      postalCode: card.postalCode,
      country: parseCountry(card.country, {
        entity: "contact",
        externalId,
        contactName: name,
        warnings,
      }),
    },
    billingEmails: parseEmails(card.emails),
    phone: card.phone,
    note: card.note,
  };
};

export const parseVcard = (vcf: string): ParsedFragment => {
  const warnings: Array<ImportWarning> = [];
  const parsed = parseVCards(vcf);
  if (Result.isFailure(parsed)) {
    warnings.push({
      entity: "file",
      externalId: "vcard",
      code: "vcard.parse_error",
      message: `Failed to parse vCard (${parsed.failure.reason} at line ${parsed.failure.line}).`,
    });
    return { contacts: [], documents: [], expenses: [], warnings };
  }
  const contacts: Array<ImportedContact> = [];
  for (let i = 0; i < parsed.success.length; i += 1) {
    const card = parsed.success[i];
    if (card === undefined) continue;
    const contact = toImportedVCard(card, i, warnings);
    if (contact !== null) contacts.push(contact);
  }
  return { contacts, documents: [], expenses: [], warnings };
};
