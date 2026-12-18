/** Member Alert email text in the recipient's locale (ADR-0009); unknown payloads render generically. */
import {
  type AlertParams,
  AlertTopic,
  decodeAlertParams,
  type Locale,
  type Localized,
  type UnknownAlertParams,
} from "@kvitbit/domain/contract";
import * as EffectArray from "effect/Array";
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

const bankPaymentMatched = (label: string, amount: string, currency: string): Lines => {
  const ref = label === "" ? "" : ` ${label}`;
  return {
    cs: `Bankovní platba ${amount} ${currency} byla automaticky spárována${ref}.`,
    en: `Bank payment ${amount} ${currency} was automatically matched${ref}.`,
    pl: `Płatność bankowa ${amount} ${currency} została automatycznie dopasowana${ref}.`,
    sk: `Banková platba ${amount} ${currency} bola automaticky spárovaná${ref}.`,
    uk: `Банківський платіж ${amount} ${currency} автоматично зіставлено${ref}.`,
    vi: `Khoản thanh toán ngân hàng ${amount} ${currency} đã được tự động khớp${ref}.`,
  };
};

const bankPaymentUnmatched = (
  amount: string | null,
  currency: string | null,
  reason: string,
): Lines => {
  if (reason === "auth_rejected") {
    return {
      cs: "Příchozí bankovní e-mail neprošel ověřením SPF/DKIM.",
      en: "An inbound bank email failed SPF/DKIM verification.",
      pl: "Przychodzący e-mail bankowy nie przeszedł weryfikacji SPF/DKIM.",
      sk: "Prichádzajúci bankový e-mail neprešiel overením SPF/DKIM.",
      uk: "Вхідний банківський лист не пройшов перевірку SPF/DKIM.",
      vi: "Email ngân hàng đến không vượt qua xác minh SPF/DKIM.",
    };
  }
  const value = amount !== null && currency !== null ? ` (${amount} ${currency})` : "";
  return {
    cs: `Bankovní pohyb${value} vyžaduje ruční kontrolu.`,
    en: `A bank movement${value} requires manual review.`,
    pl: `Operacja bankowa${value} wymaga ręcznej weryfikacji.`,
    sk: `Bankový pohyb${value} vyžaduje ručnú kontrolu.`,
    uk: `Банківська операція${value} потребує ручної перевірки.`,
    vi: `Giao dịch ngân hàng${value} cần được xem xét thủ công.`,
  };
};

const bankMailFeedFailed = (reason: "auth_rejected" | "unparseable"): Lines =>
  reason === "auth_rejected"
    ? {
        cs: "Příchozí bankovní e-mail neprošel ověřením SPF/DKIM.",
        en: "An inbound bank email failed SPF/DKIM verification.",
        pl: "Przychodzący e-mail bankowy nie przeszedł weryfikacji SPF/DKIM.",
        sk: "Prichádzajúci bankový e-mail neprešiel overením SPF/DKIM.",
        uk: "Вхідний банківський лист не пройшов перевірку SPF/DKIM.",
        vi: "Email ngân hàng đến không vượt qua xác minh SPF/DKIM.",
      }
    : {
        cs: "Příchozí bankovní e-mail se nepodařilo zpracovat.",
        en: "An inbound bank email could not be parsed.",
        pl: "Nie udało się przetworzyć przychodzącego e-maila bankowego.",
        sk: "Prichádzajúci bankový e-mail sa nepodarilo spracovať.",
        uk: "Не вдалося обробити вхідний банківський лист.",
        vi: "Không thể phân tích email ngân hàng đến.",
      };

const GENERIC_ALERT: Lines = {
  cs: "Nové upozornění v Kvitbitu.",
  en: "New alert in Kvitbit.",
  pl: "Nowe powiadomienie w Kvitbit.",
  sk: "Nové upozornenie v Kvitbite.",
  uk: "Нове сповіщення в Kvitbit.",
  vi: "Có cảnh báo mới trong Kvitbit.",
};

const describe = (p: AlertParams | UnknownAlertParams): Lines => {
  switch (p.topic) {
    case "document.delivery_failed":
      if (p.version === "unknown") break;
      return deliveryFailed("documentNumber" in p ? (p.documentNumber ?? "") : "");
    case "recurring.failed":
      return RECURRING_FAILED;
    case "export.failed":
      return EXPORT_FAILED;
    case "member.joined":
      return MEMBER_JOINED;
    case "workspace.api_key_created":
      return API_KEY_CREATED;
    case "carddav.server_unstable":
      if (p.version === "unknown" || !("serverName" in p)) break;
      return serverUnstable(p.serverName);
    case "carddav.server_damaged":
      if (p.version === "unknown" || !("serverName" in p)) break;
      return serverDamaged(p.serverName);
    case "bank_payment.matched":
      if (p.version === "unknown" || !("amount" in p)) break;
      return bankPaymentMatched(p.targetLabel ?? "", p.amount, p.currency);
    case "bank_payment.unmatched":
      if (p.version === "unknown" || !("reason" in p)) break;
      return bankPaymentUnmatched(p.amount, p.currency, p.reason);
    case "bank_mail_feed.failed":
      if (p.version === "unknown" || !("reason" in p)) break;
      return bankMailFeedFailed(p.reason);
  }
  return GENERIC_ALERT;
};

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

const DELIVERY_FAILED_PUSH: Lines = {
  cs: "Doklad se nepodařilo odeslat.",
  en: "A document could not be sent.",
  pl: "Nie udało się wysłać dokumentu.",
  sk: "Doklad sa nepodarilo odoslať.",
  uk: "Не вдалося надіслати документ.",
  vi: "Không thể gửi chứng từ.",
};

const BANK_PAYMENT_MATCHED_PUSH: Lines = {
  cs: "Bankovní platba byla spárována.",
  en: "A bank payment was matched.",
  pl: "Dopasowano płatność bankową.",
  sk: "Banková platba bola spárovaná.",
  uk: "Банківський платіж зіставлено.",
  vi: "Đã khớp một khoản thanh toán ngân hàng.",
};

const BANK_PAYMENT_UNMATCHED_PUSH: Lines = {
  cs: "Bankovní pohyb vyžaduje kontrolu.",
  en: "A bank movement needs review.",
  pl: "Operacja bankowa wymaga weryfikacji.",
  sk: "Bankový pohyb vyžaduje kontrolu.",
  uk: "Банківська операція потребує перевірки.",
  vi: "Một giao dịch ngân hàng cần xem xét.",
};

const CARDDAV_UNSTABLE_PUSH: Lines = {
  cs: "Adresář je opakovaně nedostupný.",
  en: "An address book keeps failing to respond.",
  pl: "Książka adresowa wielokrotnie nie odpowiada.",
  sk: "Adresár je opakovane nedostupný.",
  uk: "Адресна книга неодноразово не відповідає.",
  vi: "Sổ địa chỉ liên tục không phản hồi.",
};

const CARDDAV_DAMAGED_PUSH: Lines = {
  cs: "Adresář je mimo provoz; navázaná opakovaná fakturace byla pozastavena.",
  en: "An address book is down; recurring invoices that use it were paused.",
  pl: "Książka adresowa nie działa; powiązane faktury cykliczne zostały wstrzymane.",
  sk: "Adresár je mimo prevádzky; naviazaná opakovaná fakturácia bola pozastavená.",
  uk: "Адресна книга не працює; пов’язані регулярні рахунки призупинено.",
  vi: "Sổ địa chỉ không hoạt động; các hóa đơn định kỳ liên quan đã bị tạm dừng.",
};

const BANK_MAIL_FEED_FAILED_PUSH: Lines = {
  cs: "Příchozí bankovní e-mail vyžaduje kontrolu.",
  en: "An inbound bank email needs attention.",
  pl: "Przychodzący e-mail bankowy wymaga uwagi.",
  sk: "Prichádzajúci bankový e-mail vyžaduje kontrolu.",
  uk: "Вхідний банківський лист потребує уваги.",
  vi: "Email ngân hàng đến cần được chú ý.",
};

/**
 * Exhaustive PII-free push copy per topic (ADR-0010). Adding an AlertTopic fails typecheck
 * until its lock-screen-safe copy is added here.
 */
const PUSH_BODY = {
  "document.delivery_failed": DELIVERY_FAILED_PUSH,
  "recurring.failed": RECURRING_FAILED,
  "export.failed": EXPORT_FAILED,
  "member.joined": MEMBER_JOINED,
  "workspace.api_key_created": API_KEY_CREATED,
  "carddav.server_unstable": CARDDAV_UNSTABLE_PUSH,
  "carddav.server_damaged": CARDDAV_DAMAGED_PUSH,
  "bank_payment.matched": BANK_PAYMENT_MATCHED_PUSH,
  "bank_payment.unmatched": BANK_PAYMENT_UNMATCHED_PUSH,
  "bank_mail_feed.failed": BANK_MAIL_FEED_FAILED_PUSH,
} satisfies { readonly [T in AlertTopic]: Lines };

const isAlertTopic = Schema.is(AlertTopic);

const WARNING_TITLE: Lines = {
  cs: "Kvitbit: vyžaduje pozornost",
  en: "Kvitbit: needs attention",
  pl: "Kvitbit: wymaga uwagi",
  sk: "Kvitbit: vyžaduje pozornosť",
  uk: "Kvitbit: потребує уваги",
  vi: "Kvitbit: cần chú ý",
};

/**
 * The PII-free push text (ADR-0010): a fixed line per topic and severity. It never reads the
 * alert params, so amounts, contact names and document numbers cannot reach a lock screen.
 */
export const renderPush = (input: {
  readonly topic: string;
  readonly severity: string;
  readonly locale: Locale;
}): RenderedPush => {
  const body = isAlertTopic(input.topic) ? PUSH_BODY[input.topic] : GENERIC_ALERT;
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
