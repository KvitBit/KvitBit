import {
  type EmailPlaceholder,
  type EmailPurpose,
  type Locale,
  renderEmailCopy as substituteEmailCopy,
} from "@kvitbit/domain/contract";

export interface EmailCopyPreviewModel {
  readonly purpose: EmailPurpose;
  readonly language: Locale;
  readonly subject: string;
  readonly body: string;
  readonly sample: Readonly<Record<EmailPlaceholder, string>>;
}

export const renderEmailCopy = (model: EmailCopyPreviewModel) => {
  const { subject, body, unknownPlaceholders } = substituteEmailCopy(model.sample)(model);
  return { subject, body, unknown: unknownPlaceholders };
};
