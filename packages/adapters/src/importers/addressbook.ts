/**
 * Standard address book parsers: CSV contacts and vCard (.vcf).
 */

import type { ContactRole } from "@kvitbit/domain/contract";
import * as EffectArray from "effect/Array";
import * as Result from "effect/Result";
import * as EffectString from "effect/String";
import { parseVCards, type VCardContact } from "../vcard";
import { acceptContact, type ContactDraft, emptyFragment, type ParsedFragment } from "./drafts";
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

const contactsFragment = (
  drafts: ReadonlyArray<ContactDraft>,
  warnings: ReadonlyArray<ImportWarning>,
): ParsedFragment => ({
  ...emptyFragment(warnings),
  contacts: EffectArray.flatMap(drafts, (draft): ReadonlyArray<ImportedContact> => {
    const contact = acceptContact(draft);
    return contact === null ? [] : [contact];
  }),
  drafts: { contacts: drafts, documents: [], expenses: [] },
});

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
    return emptyFragment();
  }

  const delimiter = EffectString.includes(";")(headerLine) ? ";" : ",";
  const headers = EffectArray.map(splitCsvLine(headerLine, delimiter), EffectString.toLowerCase);
  const drafts: Array<ContactDraft> = [];
  const warnings: Array<ImportWarning> = [];

  for (let i = 1; i < lines.length; i += 1) {
    const row = lines[i];
    if (row === undefined) {
      continue;
    }
    const vals = splitCsvLine(row, delimiter);
    const name = pickColumn(headers, vals, ["name", "název", "nazev", "company", "firma"]);
    const externalId = `csv-contact-${i}`;
    drafts.push({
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
          contactName: name ?? undefined,
          warnings: name === null ? [] : warnings,
        }),
      },
      billingEmails: parseEmails([pickColumn(headers, vals, ["email", "e-mail"])]),
      phone: pickColumn(headers, vals, ["phone", "telefon", "tel"]),
      note: pickColumn(headers, vals, ["note", "poznámka", "private_note"]),
    });
  }

  return contactsFragment(drafts, warnings);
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
): ContactDraft => {
  const name = card.organization ?? (card.name.length > 0 ? card.name : null);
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
        contactName: name ?? undefined,
        warnings: name === null ? [] : warnings,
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
    return emptyFragment(warnings);
  }
  const drafts = EffectArray.map(parsed.success, (card, i) => toImportedVCard(card, i, warnings));
  return contactsFragment(drafts, warnings);
};
