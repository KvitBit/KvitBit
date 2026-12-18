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
import type { Copy } from "../../app/i18n";
import type { Locale } from "../../app/prefs";

type Change = AuditEntry["changes"][number];
type Table = Readonly<Record<string, string>>;
type ActionKey =
  | "document.create"
  | "document.discard"
  | "document.edit"
  | "document.issue"
  | "document.send"
  | "document.lock"
  | "document.unlock"
  | "document.cancel"
  | "document.correct"
  | "document.finalInvoice"
  | "document.taxDocument"
  | "payment.record"
  | "payment.remove"
  | "payment.autoSendSkipped"
  | "share.create"
  | "share.revoke";
type FieldKey =
  | "number"
  | "contactId"
  | "contact"
  | "issuer"
  | "currency"
  | "language"
  | "paymentMethod"
  | "note"
  | "issuedOn"
  | "taxableSupplyOn"
  | "dueOn"
  | "due"
  | "pricesIncludeVat"
  | "variableSymbol"
  | "orderNumber"
  | "lines"
  | "totals"
  | "fx"
  | "fxOverride"
  | "series"
  | "bankAccount"
  | "locked"
  | "status"
  | "cancelledOn"
  | "purpose"
  | "reminder";
type WordKey = "to" | "empty" | "yes" | "no" | "changed";

const ACTIONS: Copy<ActionKey> = {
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
  pl: {
    "document.create": "Utworzono dokument",
    "document.discard": "Odrzucono wersję roboczą",
    "document.edit": "Edytowano dokument",
    "document.issue": "Wystawiono dokument",
    "document.send": "Wysłano dokument",
    "document.lock": "Zablokowano dokument",
    "document.unlock": "Odblokowano dokument",
    "document.cancel": "Anulowano dokument",
    "document.correct": "Wystawiono fakturę korygującą",
    "document.finalInvoice": "Wystawiono fakturę końcową",
    "document.taxDocument": "Wystawiono fakturę zaliczkową",
    "payment.record": "Zarejestrowano płatność",
    "payment.remove": "Usunięto płatność",
    "payment.autoSendSkipped": "Pominięto automatyczną wysyłkę",
    "share.create": "Utworzono link do udostępnienia",
    "share.revoke": "Unieważniono link do udostępnienia",
  },
  sk: {
    "document.create": "Doklad vytvorený",
    "document.discard": "Koncept zahodený",
    "document.edit": "Doklad upravený",
    "document.issue": "Doklad vystavený",
    "document.send": "Doklad odoslaný",
    "document.lock": "Doklad uzamknutý",
    "document.unlock": "Doklad odomknutý",
    "document.cancel": "Doklad stornovaný",
    "document.correct": "Vystavený opravný daňový doklad",
    "document.finalInvoice": "Vystavená vyúčtovacia faktúra",
    "document.taxDocument": "Vystavený daňový doklad k prijatej platbe",
    "payment.record": "Platba zapísaná",
    "payment.remove": "Platba odobratá",
    "payment.autoSendSkipped": "Automatické odoslanie preskočené",
    "share.create": "Zdieľaný odkaz vytvorený",
    "share.revoke": "Zdieľaný odkaz zrušený",
  },
  uk: {
    "document.create": "Документ створено",
    "document.discard": "Чернетку відкинуто",
    "document.edit": "Документ відредаговано",
    "document.issue": "Документ виставлено",
    "document.send": "Документ надіслано",
    "document.lock": "Документ заблоковано",
    "document.unlock": "Документ розблоковано",
    "document.cancel": "Документ скасовано",
    "document.correct": "Виставлено коригувальний документ",
    "document.finalInvoice": "Виставлено підсумковий рахунок",
    "document.taxDocument": "Виставлено податковий документ до отриманого платежу",
    "payment.record": "Платіж записано",
    "payment.remove": "Платіж видалено",
    "payment.autoSendSkipped": "Автоматичне надсилання пропущено",
    "share.create": "Посилання для доступу створено",
    "share.revoke": "Посилання для доступу відкликано",
  },
  vi: {
    "document.create": "Đã tạo chứng từ",
    "document.discard": "Đã bỏ bản nháp",
    "document.edit": "Đã chỉnh sửa chứng từ",
    "document.issue": "Đã phát hành chứng từ",
    "document.send": "Đã gửi chứng từ",
    "document.lock": "Đã khóa chứng từ",
    "document.unlock": "Đã mở khóa chứng từ",
    "document.cancel": "Đã hủy chứng từ",
    "document.correct": "Đã phát hành bản điều chỉnh",
    "document.finalInvoice": "Đã phát hành hóa đơn quyết toán",
    "document.taxDocument": "Đã phát hành chứng từ thuế cho khoản thanh toán",
    "payment.record": "Đã ghi nhận thanh toán",
    "payment.remove": "Đã xóa khoản thanh toán",
    "payment.autoSendSkipped": "Đã bỏ qua gửi tự động",
    "share.create": "Đã tạo liên kết chia sẻ",
    "share.revoke": "Đã thu hồi liên kết chia sẻ",
  },
};

const FIELDS: Copy<FieldKey> = {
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
  pl: {
    number: "Numer",
    contactId: "Nabywca",
    contact: "Dane nabywcy",
    issuer: "Dane sprzedawcy",
    currency: "Waluta",
    language: "Język",
    paymentMethod: "Metoda płatności",
    note: "Uwagi",
    issuedOn: "Data wystawienia",
    taxableSupplyOn: "Data sprzedaży",
    dueOn: "Termin płatności",
    due: "Termin płatności",
    pricesIncludeVat: "Ceny zawierają VAT",
    variableSymbol: "Symbol zmienny",
    orderNumber: "Numer zamówienia",
    lines: "Pozycje",
    totals: "Sumy",
    fx: "Kurs wymiany",
    fxOverride: "Kurs wymiany",
    series: "Seria numeracji",
    bankAccount: "Rachunek bankowy",
    locked: "Zablokowany",
    status: "Status",
    cancelledOn: "Data anulowania",
    purpose: "Cel",
    reminder: "Przypomnienie",
  },
  sk: {
    number: "Číslo",
    contactId: "Odberateľ",
    contact: "Údaje odberateľa",
    issuer: "Údaje dodávateľa",
    currency: "Mena",
    language: "Jazyk",
    paymentMethod: "Spôsob úhrady",
    note: "Poznámka",
    issuedOn: "Dátum vystavenia",
    taxableSupplyOn: "Dátum dodania",
    dueOn: "Splatnosť",
    due: "Splatnosť",
    pricesIncludeVat: "Ceny s DPH",
    variableSymbol: "Variabilný symbol",
    orderNumber: "Číslo objednávky",
    lines: "Položky",
    totals: "Súčty",
    fx: "Kurz",
    fxOverride: "Kurz",
    series: "Číselný rad",
    bankAccount: "Bankový účet",
    locked: "Uzamknuté",
    status: "Stav",
    cancelledOn: "Stornované dňa",
    purpose: "Účel",
    reminder: "Upomienka",
  },
  uk: {
    number: "Номер",
    contactId: "Клієнт",
    contact: "Дані клієнта",
    issuer: "Дані постачальника",
    currency: "Валюта",
    language: "Мова",
    paymentMethod: "Спосіб оплати",
    note: "Примітка",
    issuedOn: "Дата виставлення",
    taxableSupplyOn: "Дата оподатковуваної поставки",
    dueOn: "Термін оплати",
    due: "Термін оплати",
    pricesIncludeVat: "Ціни з ПДВ",
    variableSymbol: "Варіабельний символ",
    orderNumber: "Номер замовлення",
    lines: "Позиції",
    totals: "Підсумки",
    fx: "Обмінний курс",
    fxOverride: "Обмінний курс",
    series: "Серія нумерації",
    bankAccount: "Банківський рахунок",
    locked: "Заблоковано",
    status: "Статус",
    cancelledOn: "Дата скасування",
    purpose: "Призначення",
    reminder: "Нагадування",
  },
  vi: {
    number: "Số",
    contactId: "Khách hàng",
    contact: "Thông tin khách hàng",
    issuer: "Thông tin bên bán",
    currency: "Tiền tệ",
    language: "Ngôn ngữ",
    paymentMethod: "Phương thức thanh toán",
    note: "Ghi chú",
    issuedOn: "Ngày phát hành",
    taxableSupplyOn: "Ngày chịu thuế",
    dueOn: "Hạn thanh toán",
    due: "Hạn thanh toán",
    pricesIncludeVat: "Giá đã bao gồm thuế GTGT",
    variableSymbol: "Ký hiệu biến số",
    orderNumber: "Số đơn đặt hàng",
    lines: "Các mục",
    totals: "Tổng tiền",
    fx: "Tỷ giá",
    fxOverride: "Tỷ giá",
    series: "Dãy đánh số",
    bankAccount: "Tài khoản ngân hàng",
    locked: "Đã khóa",
    status: "Trạng thái",
    cancelledOn: "Ngày hủy",
    purpose: "Mục đích",
    reminder: "Nhắc thanh toán",
  },
};

const WORDS: Copy<WordKey> = {
  en: { to: "To", empty: "—", yes: "yes", no: "no", changed: "changed" },
  cs: { to: "Komu", empty: "—", yes: "ano", no: "ne", changed: "změněno" },
  pl: {
    to: "Do",
    empty: "—",
    yes: "tak",
    no: "nie",
    changed: "zmieniono",
  },
  sk: {
    to: "Komu",
    empty: "—",
    yes: "áno",
    no: "nie",
    changed: "zmenené",
  },
  uk: {
    to: "Кому",
    empty: "—",
    yes: "так",
    no: "ні",
    changed: "змінено",
  },
  vi: {
    to: "Đến",
    empty: "—",
    yes: "có",
    no: "không",
    changed: "đã thay đổi",
  },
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

/** Audit keys are open-ended strings; an unknown one reads as itself. */
const lookup = (table: Table, key: string): string => table[key] ?? key;

const historyActionLabelImpl = (locale: Locale, action: string): string =>
  lookup(ACTIONS[locale], action);

export const historyActionLabel: {
  (action: string): (locale: Locale) => string;
  (locale: Locale, action: string): string;
} = Fn.dual(2, historyActionLabelImpl);

const fieldLabel = (locale: Locale, path: string): string => {
  const key = Str.startsWith("given.")(path) ? Str.slice(6)(path) : path;
  return lookup(FIELDS[locale], key);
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
  if (change.redacted === true) return `${label} ${WORDS[locale].changed}`;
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
