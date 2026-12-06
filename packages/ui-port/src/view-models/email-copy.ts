import {
  defaultDocumentEmailMessage,
  defaultReminderEmailMessage,
  type EmailPlaceholder,
  type EmailPurpose,
  emailGreeting,
  formatEmailDate,
  type Locale,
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

const defaultBody = ({ purpose, language, sample }: EmailCopyPreviewModel): string => {
  const cs = language === "cs";
  const greeting = emailGreeting(language);
  if (purpose === "document") {
    const message = defaultDocumentEmailMessage(language)({
      number: sample.number,
      object: cs ? "fakturu" : "invoice",
      attached: true,
      payable: true,
    });
    return `${greeting}\n${message}`;
  }
  const due = formatEmailDate(language)(sample.dueOn);
  const { beforeNumber, afterNumber } = defaultReminderEmailMessage(language)({
    of: cs ? "faktury" : "invoice",
    due,
  });
  return `${greeting}\n${beforeNumber}${sample.number}${afterNumber}`;
};
