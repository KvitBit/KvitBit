import * as Arr from "effect/Array";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";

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
