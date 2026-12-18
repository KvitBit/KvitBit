/** Member Alert email, digest and PII-free push text in every Locale (ADR-0009, ADR-0010, ADR-0016). */
import {
  type AlertParams,
  AlertTopic,
  decodeAlertParams,
  type Locale,
  type Localized,
  type UnknownAlertParams,
} from "@kvitbit/domain/contract";
import * as EffectArray from "effect/Array";
import * as Match from "effect/Match";
import * as Schema from "effect/Schema";

export interface RenderedAlert {
  readonly subject: string;
  readonly text: string;
  readonly html: string;
}

type Lines = Localized<string>;

const deliveryFailed = (number: string): Lines => ({
  cs: `Doklad ${number} se nepodařilo odeslat.`,
  en: `Document ${number} could not be sent.`,
  pl: `Nie udało się wysłać dokumentu ${number}.`,
  sk: `Doklad ${number} sa nepodarilo odoslať.`,
  uk: `Не вдалося надіслати документ ${number}.`,
  vi: `Không thể gửi chứng từ ${number}.`,
});

const serverUnstable = (server: string): Lines => ({
  cs: `Adresář ${server} je opakovaně nedostupný.`,
  en: `Address book ${server} keeps failing to respond.`,
  pl: `Książka adresowa ${server} wielokrotnie nie odpowiada.`,
  sk: `Adresár ${server} je opakovane nedostupný.`,
  uk: `Адресна книга ${server} неодноразово не відповідає.`,
  vi: `Sổ địa chỉ ${server} liên tục không phản hồi.`,
});

const serverDamaged = (server: string): Lines => ({
  cs: `Adresář ${server} je mimo provoz; navázaná opakovaná fakturace byla pozastavena.`,
  en: `Address book ${server} is down; recurring invoices that use it were paused.`,
  pl: `Książka adresowa ${server} nie działa; powiązane faktury cykliczne zostały wstrzymane.`,
  sk: `Adresár ${server} je mimo prevádzky; naviazaná opakovaná fakturácia bola pozastavená.`,
  uk: `Адресна книга ${server} не працює; пов’язані регулярні рахунки призупинено.`,
  vi: `Sổ địa chỉ ${server} không hoạt động; các hóa đơn định kỳ liên quan đã bị tạm dừng.`,
});

const documentIssued = (number: string): Lines => ({
  cs: `Doklad ${number} byl vystaven.`,
  en: `Document ${number} was issued.`,
  pl: `Wystawiono dokument ${number}.`,
  sk: `Doklad ${number} bol vystavený.`,
  uk: `Документ ${number} виставлено.`,
  vi: `Chứng từ ${number} đã được phát hành.`,
});

const documentCancelled = (number: string): Lines => ({
  cs: `Doklad ${number} byl stornován.`,
  en: `Document ${number} was cancelled.`,
  pl: `Anulowano dokument ${number}.`,
  sk: `Doklad ${number} bol stornovaný.`,
  uk: `Документ ${number} скасовано.`,
  vi: `Chứng từ ${number} đã bị hủy.`,
});

const documentPaid = (number: string): Lines => ({
  cs: `Doklad ${number} byl uhrazen.`,
  en: `Document ${number} was paid.`,
  pl: `Opłacono dokument ${number}.`,
  sk: `Doklad ${number} bol uhradený.`,
  uk: `Документ ${number} оплачено.`,
  vi: `Chứng từ ${number} đã được thanh toán.`,
});

const paymentRecorded = (amount: string, currency: string): Lines => ({
  cs: `Zaznamenána platba ${amount} ${currency}.`,
  en: `Payment of ${amount} ${currency} was recorded.`,
  pl: `Zarejestrowano płatność ${amount} ${currency}.`,
  sk: `Zaznamenaná platba ${amount} ${currency}.`,
  uk: `Зареєстровано платіж ${amount} ${currency}.`,
  vi: `Đã ghi nhận khoản thanh toán ${amount} ${currency}.`,
});

const paymentRemoved = (amount: string, currency: string): Lines => ({
  cs: `Odebrána platba ${amount} ${currency}.`,
  en: `Payment of ${amount} ${currency} was removed.`,
  pl: `Usunięto płatność ${amount} ${currency}.`,
  sk: `Odstránená platba ${amount} ${currency}.`,
  uk: `Видалено платіж ${amount} ${currency}.`,
  vi: `Đã xóa khoản thanh toán ${amount} ${currency}.`,
});

const contactCreated = (name: string): Lines => ({
  cs: `Vytvořen kontakt ${name}.`,
  en: `Contact ${name} was created.`,
  pl: `Utworzono kontakt ${name}.`,
  sk: `Vytvorený kontakt ${name}.`,
  uk: `Створено контакт ${name}.`,
  vi: `Đã tạo liên hệ ${name}.`,
});

const contactUpdated = (name: string): Lines => ({
  cs: `Kontakt ${name} byl upraven.`,
  en: `Contact ${name} was updated.`,
  pl: `Zaktualizowano kontakt ${name}.`,
  sk: `Kontakt ${name} bol upravený.`,
  uk: `Контакт ${name} оновлено.`,
  vi: `Đã cập nhật liên hệ ${name}.`,
});

const RECURRING_FAILED: Lines = {
  cs: "Opakovaná fakturace byla pozastavena.",
  en: "A recurring invoice was paused.",
  pl: "Faktura cykliczna została wstrzymana.",
  sk: "Opakovaná fakturácia bola pozastavená.",
  uk: "Регулярне виставлення рахунків призупинено.",
  vi: "Hóa đơn định kỳ đã bị tạm dừng.",
};

const EXPORT_FAILED: Lines = {
  cs: "Export dat se nezdařil.",
  en: "Your data export failed.",
  pl: "Eksport danych nie powiódł się.",
  sk: "Export údajov zlyhal.",
  uk: "Не вдалося експортувати дані.",
  vi: "Xuất dữ liệu không thành công.",
};

const MEMBER_JOINED: Lines = {
  cs: "Do pracovního prostoru se připojil nový člen.",
  en: "A new member joined the workspace.",
  pl: "Do obszaru roboczego dołączył nowy członek.",
  sk: "Do pracovného priestoru sa pripojil nový člen.",
  uk: "До робочого простору приєднався новий учасник.",
  vi: "Một thành viên mới đã tham gia không gian làm việc.",
};

const API_KEY_CREATED: Lines = {
  cs: "Byl vytvořen nový API klíč.",
  en: "A new API key was created.",
  pl: "Utworzono nowy klucz API.",
  sk: "Bol vytvorený nový API kľúč.",
  uk: "Створено новий ключ API.",
  vi: "Một khóa API mới đã được tạo.",
};

const DELIVERY_FAILED_PUSH: Lines = {
  cs: "Doklad se nepodařilo odeslat.",
  en: "A document could not be sent.",
  pl: "Nie udało się wysłać dokumentu.",
  sk: "Doklad sa nepodarilo odoslať.",
  uk: "Не вдалося надіслати документ.",
  vi: "Không thể gửi chứng từ.",
};

const DOCUMENT_ISSUED_GENERIC: Lines = {
  cs: "Byl vystaven nový doklad.",
  en: "A new document was issued.",
  pl: "Wystawiono nowy dokument.",
  sk: "Bol vystavený nový doklad.",
  uk: "Виставлено новий документ.",
  vi: "Một chứng từ mới đã được phát hành.",
};

const DOCUMENT_CANCELLED_GENERIC: Lines = {
  cs: "Doklad byl stornován.",
  en: "A document was cancelled.",
  pl: "Dokument został anulowany.",
  sk: "Doklad bol stornovaný.",
  uk: "Документ скасовано.",
  vi: "Một chứng từ đã bị hủy.",
};

const DOCUMENT_PAID_GENERIC: Lines = {
  cs: "Doklad byl uhrazen.",
  en: "A document was paid.",
  pl: "Dokument został opłacony.",
  sk: "Doklad bol uhradený.",
  uk: "Документ оплачено.",
  vi: "Một chứng từ đã được thanh toán.",
};

const PAYMENT_RECORDED_GENERIC: Lines = {
  cs: "Byla zaznamenána nová platba.",
  en: "A new payment was recorded.",
  pl: "Zarejestrowano nową płatność.",
  sk: "Bola zaznamenaná nová platba.",
  uk: "Зареєстровано новий платіж.",
  vi: "Một khoản thanh toán mới đã được ghi nhận.",
};

const PAYMENT_REMOVED_GENERIC: Lines = {
  cs: "Platba byla odebrána.",
  en: "A payment was removed.",
  pl: "Płatność została usunięta.",
  sk: "Platba bola odstránená.",
  uk: "Платіж видалено.",
  vi: "Một khoản thanh toán đã bị xóa.",
};

const EXPENSE_CREATED_GENERIC: Lines = {
  cs: "Byl zaznamenán nový náklad.",
  en: "A new expense was recorded.",
  pl: "Zarejestrowano nowy wydatek.",
  sk: "Bol zaznamenaný nový náklad.",
  uk: "Зареєстровано нову витрату.",
  vi: "Một khoản chi phí mới đã được ghi nhận.",
};

const EXPENSE_DELETED_GENERIC: Lines = {
  cs: "Náklad byl smazán.",
  en: "An expense was deleted.",
  pl: "Wydatek został usunięty.",
  sk: "Náklad bol zmazaný.",
  uk: "Витрату видалено.",
  vi: "Một khoản chi phí đã bị xóa.",
};

const CONTACT_CREATED_GENERIC: Lines = {
  cs: "Byl vytvořen nový kontakt.",
  en: "A new contact was created.",
  pl: "Utworzono nowy kontakt.",
  sk: "Bol vytvorený nový kontakt.",
  uk: "Створено новий контакт.",
  vi: "Một liên hệ mới đã được tạo.",
};

const CONTACT_UPDATED_GENERIC: Lines = {
  cs: "Kontakt byl upraven.",
  en: "A contact was updated.",
  pl: "Kontakt został zaktualizowany.",
  sk: "Kontakt bol upravený.",
  uk: "Контакт оновлено.",
  vi: "Một liên hệ đã được cập nhật.",
};

const GENERIC_ALERT: Lines = {
  cs: "Nové upozornění v Kvitbitu.",
  en: "New alert in Kvitbit.",
  pl: "Nowe powiadomienie w Kvitbit.",
  sk: "Nové upozornenie v Kvitbite.",
  uk: "Нове сповіщення в Kvitbit.",
  vi: "Có cảnh báo mới trong Kvitbit.",
};

/** Fixed PII-free lines per topic (used by OS push and as fallback when params omit optional fields). */
const PUSH_LINES: Readonly<Record<AlertTopic, Lines>> = {
  "document.delivery_failed": DELIVERY_FAILED_PUSH,
  "recurring.failed": RECURRING_FAILED,
  "export.failed": EXPORT_FAILED,
  "member.joined": MEMBER_JOINED,
  "workspace.api_key_created": API_KEY_CREATED,
  "carddav.server_unstable": GENERIC_ALERT,
  "carddav.server_damaged": GENERIC_ALERT,
  "document.issued": DOCUMENT_ISSUED_GENERIC,
  "document.cancelled": DOCUMENT_CANCELLED_GENERIC,
  "document.paid": DOCUMENT_PAID_GENERIC,
  "payment.recorded": PAYMENT_RECORDED_GENERIC,
  "payment.removed": PAYMENT_REMOVED_GENERIC,
  "expense.created": EXPENSE_CREATED_GENERIC,
  "expense.deleted": EXPENSE_DELETED_GENERIC,
  "contact.created": CONTACT_CREATED_GENERIC,
  "contact.updated": CONTACT_UPDATED_GENERIC,
};

const describeKnown = Match.type<AlertParams>().pipe(
  Match.discriminatorsExhaustive("topic")({
    "document.delivery_failed": (p) => deliveryFailed(p.documentNumber ?? ""),
    "recurring.failed": () => RECURRING_FAILED,
    "export.failed": () => EXPORT_FAILED,
    "member.joined": () => MEMBER_JOINED,
    "workspace.api_key_created": () => API_KEY_CREATED,
    "carddav.server_unstable": (p) => serverUnstable(p.serverName),
    "carddav.server_damaged": (p) => serverDamaged(p.serverName),
    "document.issued": (p) =>
      p.documentNumber === "" ? DOCUMENT_ISSUED_GENERIC : documentIssued(p.documentNumber),
    "document.cancelled": (p) =>
      p.documentNumber === null ? DOCUMENT_CANCELLED_GENERIC : documentCancelled(p.documentNumber),
    "document.paid": (p) =>
      p.documentNumber === null ? DOCUMENT_PAID_GENERIC : documentPaid(p.documentNumber),
    "payment.recorded": (p) => paymentRecorded(p.amount, p.currency),
    "payment.removed": (p) => paymentRemoved(p.amount, p.currency),
    "expense.created": () => EXPENSE_CREATED_GENERIC,
    "expense.deleted": () => EXPENSE_DELETED_GENERIC,
    "contact.created": (p) => contactCreated(p.name),
    "contact.updated": (p) => contactUpdated(p.name),
  }),
);

const isAlertTopic = Schema.is(AlertTopic);

const describeUnknown = (topic: string): Lines =>
  topic === "document.delivery_failed" ||
  topic === "carddav.server_unstable" ||
  topic === "carddav.server_damaged"
    ? GENERIC_ALERT
    : isAlertTopic(topic)
      ? PUSH_LINES[topic]
      : GENERIC_ALERT;

const describe = (p: AlertParams | UnknownAlertParams): Lines =>
  p.version === "unknown" ? describeUnknown(p.topic) : describeKnown(p);

const ESCAPE = new Map([
  ["&", "&#38;"],
  ["<", "&#60;"],
  [">", "&#62;"],
  ['"', "&#34;"],
  ["'", "&#39;"],
]);

const escapeHtml = (s: string) =>
  EffectArray.join(
    EffectArray.map(EffectArray.fromIterable(s), (c) => ESCAPE.get(c) ?? c),
    "",
  );

export const renderAlert = (input: {
  readonly topic: string;
  readonly params: unknown;
  readonly locale: Locale;
}): RenderedAlert => {
  const line = describe(decodeAlertParams(input))[input.locale];
  return { subject: line, text: line, html: `<p>${escapeHtml(line)}</p>` };
};

export interface RenderedPush {
  readonly title: string;
  readonly body: string;
}

const WARNING_TITLE: Lines = {
  cs: "Kvitbit: vyžaduje pozornost",
  en: "Kvitbit: needs attention",
  pl: "Kvitbit: wymaga uwagi",
  sk: "Kvitbit: vyžaduje pozornosť",
  uk: "Kvitbit: потребує уваги",
  vi: "Kvitbit: cần chú ý",
};

/**
 * The PII-free push text (ADR-0010, ADR-0016): a fixed line per topic and severity. It never reads
 * alert params, so amounts, contact names and document numbers cannot reach a lock screen.
 */
export const renderPush = (input: {
  readonly topic: string;
  readonly severity: string;
  readonly locale: Locale;
}): RenderedPush => {
  const body = isAlertTopic(input.topic) ? PUSH_LINES[input.topic] : GENERIC_ALERT;
  const title = input.severity === "warning" ? WARNING_TITLE[input.locale] : "Kvitbit";
  return { title, body: body[input.locale] };
};

export type RenderedDigest = RenderedAlert;

const DIGEST_SUBJECT = {
  daily: {
    cs: "Kvitbit: denní souhrn upozornění",
    en: "Kvitbit: daily alert digest",
    pl: "Kvitbit: dzienne podsumowanie powiadomień",
    sk: "Kvitbit: denný súhrn upozornení",
    uk: "Kvitbit: щоденний підсумок сповіщень",
    vi: "Kvitbit: tóm tắt cảnh báo hằng ngày",
  },
  weekly: {
    cs: "Kvitbit: týdenní souhrn upozornění",
    en: "Kvitbit: weekly alert digest",
    pl: "Kvitbit: tygodniowe podsumowanie powiadomień",
    sk: "Kvitbit: týždenný súhrn upozornení",
    uk: "Kvitbit: щотижневий підсумок сповіщень",
    vi: "Kvitbit: tóm tắt cảnh báo hằng tuần",
  },
} satisfies { readonly [K in "daily" | "weekly"]: Lines };

/** The digest email (ADR-0011): one line per notification, oldest first, in `locale`. */
export const renderDigest = (input: {
  readonly kind: "daily" | "weekly";
  readonly locale: Locale;
  readonly items: ReadonlyArray<{ readonly topic: string; readonly params: unknown }>;
}): RenderedDigest => {
  const lines = EffectArray.map(
    input.items,
    (item) => describe(decodeAlertParams(item))[input.locale],
  );
  return {
    subject: DIGEST_SUBJECT[input.kind][input.locale],
    text: EffectArray.join(
      EffectArray.map(lines, (l) => `- ${l}`),
      "\n",
    ),
    html: `<ul>${EffectArray.join(
      EffectArray.map(lines, (l) => `<li>${escapeHtml(l)}</li>`),
      "",
    )}</ul>`,
  };
};
