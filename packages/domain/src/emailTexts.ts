import * as Arr from "effect/Array";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";

import { byLocale, type Localized } from "./locale";
import { LOCALES, type Locale } from "./vocabulary";

/** Languages an EmailTexts override can hold: every Locale. */
export { LOCALES as EMAIL_LANGUAGES } from "./vocabulary";

export const EMAIL_SUBJECT_MAX = 200;
export const EMAIL_BODY_MAX = 4000;

export const EmailText = Schema.Struct({
  subject: Schema.String.pipe(Schema.NullOr, Schema.optional),
  body: Schema.String.pipe(Schema.NullOr, Schema.optional),
});
export type EmailText = typeof EmailText.Type;

const OptionalEmailText = Schema.optional(EmailText);

// Typed `Localized` so a new Locale fails typecheck here; Struct strips keys it does not list.
const LOCALIZED_EMAIL_TEXT_FIELDS: Localized<typeof OptionalEmailText> = {
  cs: OptionalEmailText,
  en: OptionalEmailText,
  pl: OptionalEmailText,
  sk: OptionalEmailText,
  uk: OptionalEmailText,
  vi: OptionalEmailText,
};

const LocalizedEmailText = Schema.Struct(LOCALIZED_EMAIL_TEXT_FIELDS);

export const EmailTexts = Schema.Struct({
  document: Schema.optional(LocalizedEmailText),
  reminder: Schema.optional(LocalizedEmailText),
});
export type EmailTexts = typeof EmailTexts.Type;
export type EmailPurpose = keyof EmailTexts;

export const EMAIL_PLACEHOLDERS = [
  "number",
  "amount",
  "dueOn",
  "link",
  "issuer",
  "contact",
] as const;
export type EmailPlaceholder = (typeof EMAIL_PLACEHOLDERS)[number];

const PLACEHOLDER_TOKEN = /(\{[^{}\r\n]+\})/;

export const renderEmailCopy =
  (sample: Readonly<Record<EmailPlaceholder, string>>) =>
  (copy: { readonly subject: string; readonly body: string }) => {
    const values = new Map<string, string>(
      Arr.map(EMAIL_PLACEHOLDERS, (key) => [`{${key}}`, sample[key]]),
    );
    const unknown = new Set<string>();
    const renderToken = (token: string, index: number) => {
      // The captured delimiters occupy the odd positions in the split.
      if (index % 2 === 0) return token;
      const value = values.get(token);
      if (value !== undefined) return value;
      unknown.add(token);
      return token;
    };
    const render = (text: string) =>
      Arr.join(Arr.map(Str.split(PLACEHOLDER_TOKEN)(text), renderToken), "");
    const subject = Str.replace(/[\r\n]+/g, " ")(render(copy.subject));
    const body = render(copy.body);
    return { subject, body, unknownPlaceholders: [...unknown] };
  };

export const EMAIL_PURPOSES = ["document", "reminder"] as const;
export const EMAIL_FIELDS = [
  ["subject", EMAIL_SUBJECT_MAX],
  ["body", EMAIL_BODY_MAX],
] as const;

const mergeCopy = (current: EmailText | undefined, patch: EmailText | undefined): EmailText => {
  const merged = { ...current };
  for (const [field] of EMAIL_FIELDS) {
    const value = patch?.[field];
    if (value !== undefined) merged[field] = Str.trim(value ?? "") || null;
  }
  return merged;
};

export const mergeEmailTexts =
  (patch: EmailTexts | undefined) =>
  (current: EmailTexts | null | undefined): EmailTexts | null => {
    if (patch === undefined) return current ?? null;
    const merged = { ...current };
    for (const purpose of EMAIL_PURPOSES) {
      const localized = patch[purpose];
      if (localized === undefined) continue;
      const copies = { ...current?.[purpose] };
      for (const language of LOCALES) {
        if (localized[language] !== undefined) {
          copies[language] = mergeCopy(copies[language], localized[language]);
        }
      }
      merged[purpose] = copies;
    }
    return merged;
  };

const firstNonEmpty = (...values: ReadonlyArray<string | null | undefined>): string | null => {
  for (const value of values) {
    if (value !== undefined && value !== null && Str.trim(value).length > 0) return value;
  }
  return null;
};

/**
 * Resolves the effective EmailText template for `purpose` and `language` across the cascade:
 * explicit send override -> document -> template -> contact -> workspace -> null (built-in default).
 */
export const resolveEmailText = (input: {
  readonly purpose: EmailPurpose;
  readonly language: Locale;
  readonly send?: EmailText | undefined;
  readonly document?: EmailTexts | null | undefined;
  readonly template?: EmailTexts | null | undefined;
  readonly contact?: EmailTexts | null | undefined;
  readonly workspace?: EmailTexts | null | undefined;
}): EmailText | undefined => {
  const { purpose, language } = input;
  const doc = input.document?.[purpose]?.[language];
  const tpl = input.template?.[purpose]?.[language];
  const ct = input.contact?.[purpose]?.[language];
  const ws = input.workspace?.[purpose]?.[language];
  const subject = firstNonEmpty(
    input.send?.subject,
    doc?.subject,
    tpl?.subject,
    ct?.subject,
    ws?.subject,
  );
  const body = firstNonEmpty(input.send?.body, doc?.body, tpl?.body, ct?.body, ws?.body);
  if (subject === null && body === null) return undefined;
  return { subject, body };
};

type PaymentQr = "spayd" | "epc" | undefined;

/** Lines in order: with a payment QR code, with payment details only, without either. */
interface PreviewLines {
  readonly qr: string;
  readonly payable: string;
  readonly plain: string;
}

const DELIVERY_PREVIEW: Localized<PreviewLines> = {
  cs: {
    qr: "Online náhled včetně QR kódu pro platbu je dostupný na odkazu níže.",
    payable: "Online náhled s platebními údaji je dostupný na odkazu níže.",
    plain: "Online náhled je dostupný na odkazu níže.",
  },
  en: {
    qr: "You can also view payment details and the QR code online:",
    payable: "You can also view payment details online:",
    plain: "You can also view it online:",
  },
  pl: {
    qr: "Podgląd online wraz z kodem QR do płatności jest dostępny pod linkiem poniżej.",
    payable: "Podgląd online z danymi do płatności jest dostępny pod linkiem poniżej.",
    plain: "Podgląd online jest dostępny pod linkiem poniżej.",
  },
  sk: {
    qr: "Online náhľad vrátane QR kódu na platbu je dostupný na odkaze nižšie.",
    payable: "Online náhľad s platobnými údajmi je dostupný na odkaze nižšie.",
    plain: "Online náhľad je dostupný na odkaze nižšie.",
  },
  uk: {
    qr: "Онлайн-перегляд разом із QR-кодом для оплати доступний за посиланням нижче.",
    payable: "Онлайн-перегляд із платіжними реквізитами доступний за посиланням нижче.",
    plain: "Онлайн-перегляд доступний за посиланням нижче.",
  },
  vi: {
    qr: "Quý khách có thể xem bản trực tuyến kèm mã QR thanh toán qua liên kết bên dưới.",
    payable: "Quý khách có thể xem bản trực tuyến kèm thông tin thanh toán qua liên kết bên dưới.",
    plain: "Quý khách có thể xem bản trực tuyến qua liên kết bên dưới.",
  },
};

// Czech has a named QR Platba (SPAYD) scheme; every other wording shares one QR line.
const SPAYD_PREVIEW_CS = "Online náhled včetně QR Platby je dostupný na odkazu níže.";

const deliveryPreview = (locale: Locale, qr: PaymentQr, payable: boolean): string => {
  if (locale === "cs" && qr === "spayd") return SPAYD_PREVIEW_CS;
  const lines = DELIVERY_PREVIEW[locale];
  if (qr !== undefined) return lines.qr;
  return payable ? lines.payable : lines.plain;
};

/** Opening words before "<object> <number>.", when the document is attached and when not. */
const DELIVERY_OPENING: Localized<{ readonly attached: string; readonly linked: string }> = {
  cs: { attached: "v příloze zasíláme", linked: "zasíláme" },
  en: { attached: "Please find attached your", linked: "Here is your" },
  pl: { attached: "w załączniku przesyłamy", linked: "przesyłamy" },
  sk: { attached: "v prílohe zasielame", linked: "zasielame" },
  uk: { attached: "У додатку надсилаємо", linked: "Надсилаємо" },
  vi: { attached: "Chúng tôi xin gửi kèm", linked: "Chúng tôi xin gửi" },
};

export const emailGreeting = (locale: Locale): string =>
  byLocale(locale, {
    cs: "Dobrý den,",
    en: "Hello,",
    pl: "Dzień dobry,",
    sk: "Dobrý deň,",
    uk: "Добрий день,",
    vi: "Xin chào,",
  });

/**
 * The default delivery message. `object` is the document noun as the locale's grammar needs it
 * after the opening verb (accusative in Czech, Polish, Slovak and Ukrainian, e.g. "fakturu").
 */
export const defaultDocumentEmailMessage =
  (locale: Locale) =>
  ({
    number,
    object,
    attached,
    payable,
    paymentQr,
  }: {
    readonly number: string;
    readonly object: string;
    readonly attached: boolean;
    readonly payable: boolean;
    readonly paymentQr?: PaymentQr;
  }): string => {
    const opening = DELIVERY_OPENING[locale];
    return `${attached ? opening.attached : opening.linked} ${object} ${number}. ${deliveryPreview(locale, paymentQr, payable)}`;
  };

interface ReminderText {
  readonly beforeNumber: string;
  readonly afterNumber: string;
}

/**
 * Text around the document number, which the reminder renders in monospace. `of` is the
 * document noun in the genitive where the locale has one (e.g. Czech "faktury").
 */
export const defaultReminderEmailMessage =
  (locale: Locale) =>
  ({ of, due }: { readonly of: string; readonly due: string }): ReminderText =>
    byLocale(locale, {
      cs: {
        beforeNumber: `zatím jsme nezaznamenali úhradu ${of} `,
        afterNumber: ` se splatností ${due}. Pokud jste platbu již odeslali, považujte prosím tento e-mail za bezpředmětný.`,
      },
      en: {
        beforeNumber: `We have not yet received payment for ${of} `,
        afterNumber: ` (due ${due}). If you already sent the payment, please disregard this reminder.`,
      },
      pl: {
        beforeNumber: `nie odnotowaliśmy jeszcze uregulowania ${of} `,
        afterNumber: ` z terminem płatności ${due}. Jeśli płatność została już wysłana, prosimy potraktować tę wiadomość jako nieaktualną.`,
      },
      sk: {
        beforeNumber: `zatiaľ sme nezaznamenali úhradu ${of} `,
        afterNumber: ` so splatnosťou ${due}. Ak ste platbu už odoslali, považujte, prosím, tento e-mail za bezpredmetný.`,
      },
      uk: {
        beforeNumber: `Ми ще не отримали оплату ${of} `,
        afterNumber: ` зі строком оплати до ${due}. Якщо ви вже здійснили платіж, просимо не зважати на цей лист.`,
      },
      vi: {
        beforeNumber: `Chúng tôi chưa nhận được khoản thanh toán cho ${of} `,
        afterNumber: ` (hạn thanh toán ${due}). Nếu Quý khách đã thanh toán, vui lòng bỏ qua email nhắc nhở này.`,
      },
    });

const EN_MONTHS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
] as const;

interface DateParts {
  readonly year: string;
  readonly month: string;
  readonly day: string;
}

const twoDigits = (value: string): string => Str.padStart(2, "0")(String(Number(value)));

/** Each Locale's common numeric or short-month date, with nonbreaking spaces. */
const EMAIL_DATE: Localized<(parts: DateParts) => string> = {
  cs: ({ year, month, day }) => `${Number(day)}. ${Number(month)}. ${year}`,
  en: ({ year, month, day }) => `${Number(day)} ${EN_MONTHS[Number(month) - 1] ?? month} ${year}`,
  pl: ({ year, month, day }) => `${twoDigits(day)}.${twoDigits(month)}.${year}`,
  sk: ({ year, month, day }) => `${Number(day)}. ${Number(month)}. ${year}`,
  uk: ({ year, month, day }) => `${twoDigits(day)}.${twoDigits(month)}.${year}`,
  vi: ({ year, month, day }) => `${twoDigits(day)}/${twoDigits(month)}/${year}`,
};

/** Calendar date (`YYYY-MM-DD`) in recipient-facing email. */
export const formatEmailDate =
  (locale: Locale) =>
  (date: string): string => {
    const [year = "", month = "", day = ""] = Str.split(date, "-");
    return EMAIL_DATE[locale]({ year, month, day });
  };
