import * as Arr from "effect/Array";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";

import type { Locale } from "./vocabulary";

export const EMAIL_SUBJECT_MAX = 200;
export const EMAIL_BODY_MAX = 4000;

export const EmailText = Schema.Struct({
  subject: Schema.String.pipe(Schema.NullOr, Schema.optional),
  body: Schema.String.pipe(Schema.NullOr, Schema.optional),
});
export type EmailText = typeof EmailText.Type;

const LocalizedEmailText = Schema.Struct({
  cs: Schema.optional(EmailText),
  en: Schema.optional(EmailText),
});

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

export const EMAIL_LANGUAGES = ["cs", "en"] as const;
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
      for (const language of EMAIL_LANGUAGES) {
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

const deliveryPreviewCs = (qr: PaymentQr, payable: boolean): string => {
  if (qr === "spayd") return "Online náhled včetně QR Platby je dostupný na odkazu níže.";
  if (qr === "epc") return "Online náhled včetně QR kódu pro platbu je dostupný na odkazu níže.";
  if (payable) return "Online náhled s platebními údaji je dostupný na odkazu níže.";
  return "Online náhled je dostupný na odkazu níže.";
};

const deliveryPreviewEn = (qr: PaymentQr, payable: boolean): string => {
  if (qr !== undefined) return "You can also view payment details and the QR code online:";
  if (payable) return "You can also view payment details online:";
  return "You can also view it online:";
};

export const emailGreeting = (locale: Locale): string =>
  locale === "cs" ? "Dobrý den," : "Hello,";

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
  }): string =>
    locale === "cs"
      ? `${attached ? "v příloze zasíláme" : "zasíláme"} ${object} ${number}. ${deliveryPreviewCs(paymentQr, payable)}`
      : `${attached ? "Please find attached your" : "Here is your"} ${object} ${number}. ${deliveryPreviewEn(paymentQr, payable)}`;

/** Text around the document number, which the reminder renders in monospace. */
export const defaultReminderEmailMessage =
  (locale: Locale) =>
  ({ of, due }: { readonly of: string; readonly due: string }) =>
    locale === "cs"
      ? {
          beforeNumber: `zatím jsme nezaznamenali úhradu ${of} `,
          afterNumber: ` se splatností ${due}. Pokud jste platbu již odeslali, považujte prosím tento e-mail za bezpředmětný.`,
        }
      : {
          beforeNumber: `We have not yet received payment for ${of} `,
          afterNumber: ` (due ${due}). If you already sent the payment, please disregard this reminder.`,
        };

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

/** Calendar date in recipient-facing email, with nonbreaking spaces. */
export const formatEmailDate =
  (locale: Locale) =>
  (date: string): string => {
    const [year, month = "", day = ""] = Str.split(date, "-");
    const d = Number(day);
    const m = Number(month);
    return locale === "cs" ? `${d}. ${m}. ${year}` : `${d} ${EN_MONTHS[m - 1] ?? month} ${year}`;
  };
