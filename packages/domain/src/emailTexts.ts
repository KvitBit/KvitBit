/**
 * Customizable email subject and body templates across the 5-level override chain:
 * default -> workspace -> contact -> template -> document (and per-send override).
 */
import * as Schema from "effect/Schema";
import * as EffectString from "effect/String";
import type { DeliveryPurpose } from "./vocabulary";

export const EmailTextTemplate = Schema.Struct({
  subject: Schema.optional(Schema.String),
  body: Schema.optional(Schema.String),
});
export type EmailTextTemplate = typeof EmailTextTemplate.Type;

export const EmailTexts = Schema.Struct({
  document: Schema.optional(EmailTextTemplate),
  reminder: Schema.optional(EmailTextTemplate),
});
export type EmailTexts = typeof EmailTexts.Type;

export interface ResolvedEmailText {
  readonly subject: string;
  readonly body: string;
}

const firstDefined = (...values: ReadonlyArray<string | undefined>): string | undefined => {
  for (const value of values) {
    if (value !== undefined && EffectString.trim(value).length > 0) return value;
  }
  return undefined;
};

/**
 * Resolves the effective subject and body templates for `purpose` across the cascade:
 * explicit send override -> document -> template -> contact -> workspace -> built-in default.
 */
export const resolveEmailText = (input: {
  readonly purpose: DeliveryPurpose;
  readonly send?: EmailTextTemplate | undefined;
  readonly document?: EmailTexts | undefined;
  readonly template?: EmailTexts | undefined;
  readonly contact?: EmailTexts | undefined;
  readonly workspace?: EmailTexts | undefined;
  readonly defaults: ResolvedEmailText;
}): ResolvedEmailText => {
  const { purpose, defaults } = input;
  const doc = input.document?.[purpose];
  const tpl = input.template?.[purpose];
  const ct = input.contact?.[purpose];
  const ws = input.workspace?.[purpose];
  return {
    subject:
      firstDefined(input.send?.subject, doc?.subject, tpl?.subject, ct?.subject, ws?.subject) ??
      defaults.subject,
    body: firstDefined(input.send?.body, doc?.body, tpl?.body, ct?.body, ws?.body) ?? defaults.body,
  };
};
