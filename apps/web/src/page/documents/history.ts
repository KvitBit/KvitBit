/**
 * Document history presentation: a readable label per audit action and a one-line detail
 * built from the entry's `changes`. Unknown actions and fields fall back to their raw keys.
 */
import type { AuditEntry } from "@kvitbit/domain/contract";
import { Format } from "@kvitbit/ui-port";
import * as Arr from "effect/Array";
import * as Fn from "effect/Function";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Str from "effect/String";
import type { Locale } from "../../app/prefs";

type Change = AuditEntry["changes"][number];
type Table = Readonly<Record<string, string>>;

const ACTIONS: Readonly<Record<Locale, Table>> = {
  en: {
    "document.create": "Document created",
    "document.discard": "Draft discarded",
    "document.edit": "Document edited",
    "document.issue": "Document issued",
    "document.send": "Document sent",
    "document.lock": "Document locked",
    "document.unlock": "Document unlocked",
    "document.cancel": "Document cancelled",
    "document.correct": "Correction issued",
    "document.finalInvoice": "Final invoice issued",
    "document.taxDocument": "Payment tax document issued",
    "payment.record": "Payment recorded",
    "payment.remove": "Payment removed",
    "payment.autoSendSkipped": "Automatic sending skipped",
    "share.create": "Share link created",
    "share.revoke": "Share link revoked",
  },
  cs: {
    "document.create": "Doklad vytvořen",
    "document.discard": "Koncept zahozen",
    "document.edit": "Doklad upraven",
    "document.issue": "Doklad vystaven",
    "document.send": "Doklad odeslán",
    "document.lock": "Doklad zamčen",
    "document.unlock": "Doklad odemčen",
    "document.cancel": "Doklad stornován",
    "document.correct": "Vystaven opravný doklad",
    "document.finalInvoice": "Vystavena konečná faktura",
    "document.taxDocument": "Vystaven daňový doklad k platbě",
    "payment.record": "Platba zaznamenána",
    "payment.remove": "Platba odebrána",
    "payment.autoSendSkipped": "Automatické odeslání přeskočeno",
    "share.create": "Odkaz ke sdílení vytvořen",
    "share.revoke": "Odkaz ke sdílení zrušen",
  },
};

const FIELDS: Readonly<Record<Locale, Table>> = {
  en: {
    number: "Number",
    contactId: "Customer",
    contact: "Customer details",
    issuer: "Issuer details",
    currency: "Currency",
    language: "Language",
    paymentMethod: "Payment method",
    note: "Note",
    issuedOn: "Issue date",
    taxableSupplyOn: "Taxable supply date",
    dueOn: "Due date",
    due: "Due date",
    pricesIncludeVat: "Prices include VAT",
    variableSymbol: "Variable symbol",
    orderNumber: "Order number",
    lines: "Lines",
    totals: "Totals",
    fx: "Exchange rate",
    fxOverride: "Exchange rate",
    series: "Number series",
    bankAccount: "Bank account",
    locked: "Locked",
    status: "Status",
    cancelledOn: "Cancelled on",
    purpose: "Purpose",
    reminder: "Reminder",
  },
  cs: {
    number: "Číslo",
    contactId: "Odběratel",
    contact: "Údaje odběratele",
    issuer: "Údaje dodavatele",
    currency: "Měna",
    language: "Jazyk",
    paymentMethod: "Způsob platby",
    note: "Poznámka",
    issuedOn: "Datum vystavení",
    taxableSupplyOn: "DUZP",
    dueOn: "Splatnost",
    due: "Splatnost",
    pricesIncludeVat: "Ceny s DPH",
    variableSymbol: "Variabilní symbol",
    orderNumber: "Číslo objednávky",
    lines: "Položky",
    totals: "Součty",
    fx: "Kurz",
    fxOverride: "Kurz",
    series: "Číselná řada",
    bankAccount: "Bankovní účet",
    locked: "Zamčeno",
    status: "Stav",
    cancelledOn: "Stornováno dne",
    purpose: "Účel",
    reminder: "Upomínka",
  },
};

const WORDS: Readonly<
  Record<Locale, { to: string; empty: string; yes: string; no: string; changed: string }>
> = {
  en: { to: "To", empty: "—", yes: "yes", no: "no", changed: "changed" },
  cs: { to: "Komu", empty: "—", yes: "ano", no: "ne", changed: "změněno" },
};

/** Internal references the reader cannot act on; they stay out of the details. */
const HIDDEN_PATHS = new Set([
  "delivery",
  "to",
  "purpose",
  "totals",
  "contactId",
  "payments",
  "taxDocuments",
  "finalInvoice",
  "finalInvoiceFor",
  "creditNote",
  "corrects",
  "advanceOf",
]);
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

const historyActionLabelImpl = (locale: Locale, action: string): string =>
  ACTIONS[locale][action] ?? action;

export const historyActionLabel: {
  (action: string): (locale: Locale) => string;
  (locale: Locale, action: string): string;
} = Fn.dual(2, historyActionLabelImpl);

const fieldLabel = (locale: Locale, path: string): string => {
  const key = Str.startsWith("given.")(path) ? Str.slice(6)(path) : path;
  return FIELDS[locale][key] ?? key;
};

/** A scalar shown as text, or undefined when the value is structured. */
const scalarText = (locale: Locale, value: Change["after"]): string | undefined => {
  const words = WORDS[locale];
  if (Predicate.isNullish(value) || value === "") return words.empty;
  if (value === true) return words.yes;
  if (value === false) return words.no;
  if (Predicate.isNumber(value)) return String(value);
  if (Predicate.isString(value)) {
    return ISO_DATE.test(value) ? Format.formatDate({ locale, date: value }) : value;
  }
  return undefined;
};

const changeText = (locale: Locale, change: Change): string => {
  const label = fieldLabel(locale, change.path);
  const before = scalarText(locale, change.before);
  const after = scalarText(locale, change.after);
  if (before === undefined || after === undefined) return `${label} ${WORDS[locale].changed}`;
  return change.before === null ? `${label}: ${after}` : `${label}: ${before} → ${after}`;
};

const recipients = (locale: Locale, entry: AuditEntry): ReadonlyArray<string> =>
  Option.match(
    Arr.findFirst(entry.changes, (c) => c.path === "to" && Predicate.isString(c.after)),
    { onNone: () => [], onSome: (c) => [`${WORDS[locale].to} ${String(c.after)}`] },
  );

/**
 * One line describing what the entry changed: recipients for a send, `field: before → after`
 * for edits. Caller-given terms (`given.*`) repeat the resolved field they drive, so a label
 * already shown is not repeated.
 */
const historyDetailsImpl = (locale: Locale, entry: AuditEntry): string => {
  const visible = Arr.filter(entry.changes, (c) => !HIDDEN_PATHS.has(c.path));
  const unique = Arr.dedupeWith(
    visible,
    (a, b) => fieldLabel(locale, a.path) === fieldLabel(locale, b.path),
  );
  return Arr.join(
    [...recipients(locale, entry), ...Arr.map(unique, (c) => changeText(locale, c))],
    " · ",
  );
};

export const historyDetails: {
  (entry: AuditEntry): (locale: Locale) => string;
  (locale: Locale, entry: AuditEntry): string;
} = Fn.dual(2, historyDetailsImpl);
