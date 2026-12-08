import {
  byLocale,
  defaultDocumentEmailMessage,
  defaultReminderEmailMessage,
  type EmailPlaceholder,
  type EmailPurpose,
  emailGreeting,
  formatEmailDate,
  type Locale,
  type Localized,
  renderEmailCopy as substituteEmailCopy,
} from "@kvitbit/domain/contract";
import * as Str from "effect/String";

export interface EmailCopyPreviewModel {
  readonly purpose: EmailPurpose;
  readonly language: Locale;
  readonly subject: string;
  readonly body: string;
  readonly sample: Readonly<Record<EmailPlaceholder, string>>;
}

export const renderEmailCopy = (model: EmailCopyPreviewModel) => {
  const { subject, body, unknownPlaceholders } = substituteEmailCopy(model.sample)(model);
  return {
    subject,
    body: Str.trim(model.body) === "" ? defaultBody(model) : body,
    unknown: unknownPlaceholders,
  };
};

/**
 * The preview's sample document is an invoice: `object` follows the delivery verb (accusative
 * in cs, pl, sk, uk) and `of` follows "payment of" (genitive in cs, pl, sk, uk).
 */
const INVOICE_NOUN: Localized<{ readonly object: string; readonly of: string }> = {
  cs: { object: "fakturu", of: "faktury" },
  en: { object: "invoice", of: "invoice" },
  pl: { object: "fakturę", of: "faktury" },
  sk: { object: "faktúru", of: "faktúry" },
  uk: { object: "рахунок", of: "рахунку" },
  vi: { object: "hóa đơn", of: "hóa đơn" },
};

const defaultBody = ({ purpose, language, sample }: EmailCopyPreviewModel): string => {
  const noun = byLocale(language, INVOICE_NOUN);
  const greeting = emailGreeting(language);
  if (purpose === "document") {
    const message = defaultDocumentEmailMessage(language)({
      number: sample.number,
      object: noun.object,
      attached: true,
      payable: true,
    });
    return `${greeting}\n${message}`;
  }
  const due = formatEmailDate(language)(sample.dueOn);
  const { beforeNumber, afterNumber } = defaultReminderEmailMessage(language)({
    of: noun.of,
    due,
  });
  return `${greeting}\n${beforeNumber}${sample.number}${afterNumber}`;
};
