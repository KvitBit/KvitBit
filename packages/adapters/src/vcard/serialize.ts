/** vCard 3.0 serializer (RFC 2426) with Apple Contacts address grouping. */

import * as Arr from "effect/Array";
import * as Str from "effect/String";
import { countryName } from "./country";
import { escapeText, foldLine, formatContentLine, groupOf } from "./text";
import type { VCardContact } from "./types";

const ISO_ALPHA2 = /^[A-Z]{2}$/;

const text = (name: string, value: string | null): ReadonlyArray<string> =>
  value === null ? [] : [`${name}:${escapeText(value)}`];

// Apple pairs ADR with X-ABADR (lowercase ISO code) through a shared itemN group.
const freeGroup = (contact: VCardContact): string => {
  const used = new Set(Arr.map(contact.extra, (property) => groupOf(property.name)));
  let n = 1;
  while (used.has(`ITEM${n}`)) n++;
  return `item${n}`;
};

const address = (contact: VCardContact): ReadonlyArray<string> => {
  const { street, city, postalCode, country } = contact;
  if (street === null && city === null && postalCode === null && country === null) return [];
  const group = freeGroup(contact);
  const parts = [
    "",
    "",
    street,
    city,
    "",
    postalCode,
    country === null ? null : countryName(country),
  ];
  const adr = `${group}.ADR;TYPE=WORK:${Arr.join(
    Arr.map(parts, (part) => escapeText(part ?? "")),
    ";",
  )}`;
  return country === null || !ISO_ALPHA2.test(country)
    ? [adr]
    : [adr, `${group}.X-ABADR:${escapeText(Str.toLowerCase(country))}`];
};

const roles = (contact: VCardContact): ReadonlyArray<string> =>
  contact.roles.length === 0
    ? []
    : [`X-KVITBIT-ROLES:${Arr.join(Arr.map(contact.roles, escapeText), ",")}`];

/**
 * Serialize a contact as one vCard 3.0. N carries the display name as its family name
 * (`N:<name>;;;;`) since contacts store no given/family split. Lines are CRLF, folded at
 * 75 octets; `extra` is written verbatim after the known properties.
 */
export const serializeVCard3 = (contact: VCardContact): string => {
  const lines = [
    "BEGIN:VCARD",
    "VERSION:3.0",
    `N:${escapeText(contact.name)};;;;`,
    `FN:${escapeText(contact.name)}`,
    ...text("ORG", contact.organization),
    ...address(contact),
    ...Arr.map(contact.emails, (email) => `EMAIL;TYPE=INTERNET:${escapeText(email)}`),
    ...text("TEL;TYPE=WORK", contact.phone),
    ...text("NOTE", contact.note),
    ...text("X-KVITBIT-ICO", contact.ico),
    ...text("X-KVITBIT-DIC", contact.dic),
    ...text("X-KVITBIT-LEGAL-FORM", contact.legalForm),
    ...roles(contact),
    ...text("UID", contact.uid),
    ...(contact.revision === null ? [] : [`REV:${contact.revision}`]),
    ...Arr.map(contact.extra, formatContentLine),
    "END:VCARD",
  ];
  return `${Arr.join(Arr.map(lines, foldLine), "\r\n")}\r\n`;
};
