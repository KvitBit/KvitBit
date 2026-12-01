/**
 * Built-in default email texts, placeholder interpolation, and plain-text-to-HTML
 * formatting for document and reminder deliveries.
 */
import type {
  DeliveryPurpose,
  DocumentKind,
  EmailTexts,
  EmailTextTemplate,
  Locale,
  ResolvedEmailText,
} from "@kvitbit/domain/contract";
import { resolveEmailText } from "@kvitbit/domain/contract";
import * as EffectArray from "effect/Array";
import * as BigDecimal from "effect/BigDecimal";
import * as Fn from "effect/Function";
import * as EffectRecord from "effect/Record";
import * as EffectString from "effect/String";
import type { DocumentRecord } from "../record";

export const KIND_TITLE: Readonly<Record<Locale, Readonly<Record<DocumentKind, string>>>> = {
  cs: {
    invoice: "Faktura",
    proforma: "Zálohová faktura",
    payment_tax_document: "Daňový doklad k přijaté platbě",
    credit_note: "Opravný daňový doklad",
  },
  en: {
    invoice: "Invoice",
    proforma: "Proforma invoice",
    payment_tax_document: "Tax document for a received payment",
    credit_note: "Credit note",
  },
};

export const REMINDER_PREFIX: Readonly<Record<Locale, string>> = {
  cs: "Upomínka",
  en: "Payment reminder",
};

const DEFAULT_BODY: Readonly<Record<Locale, Readonly<Record<DeliveryPurpose, string>>>> = {
  cs: {
    document:
      "Dobrý den,\n\nv příloze zasíláme {{kind}} č. {{number}} na částku {{total}} se splatností {{dueOn}}.\n\nS pozdravem,\n{{issuer}}",
    reminder:
      "Dobrý den,\n\ndovolujeme si připomenout úhradu dokladu {{kind}} č. {{number}} na částku {{total}} se splatností {{dueOn}}.\n\nS pozdravem,\n{{issuer}}",
  },
  en: {
    document:
      "Hello,\n\nPlease find attached {{kind}} {{number}} for {{total}}, due on {{dueOn}}.\n\nBest regards,\n{{issuer}}",
    reminder:
      "Hello,\n\nThis is a friendly reminder regarding {{kind}} {{number}} for {{total}}, due on {{dueOn}}.\n\nBest regards,\n{{issuer}}",
  },
};

/** Built-in default subject and body templates for a delivery purpose and language. */
export const defaultEmailText: {
  (language: Locale): (purpose: DeliveryPurpose) => ResolvedEmailText;
  (purpose: DeliveryPurpose, language: Locale): ResolvedEmailText;
} = Fn.dual(2, (purpose: DeliveryPurpose, language: Locale): ResolvedEmailText => {
  const baseSubject = "{{kind}} {{number}} – {{issuer}}";
  const subject =
    purpose === "reminder" ? `${REMINDER_PREFIX[language]}: ${baseSubject}` : baseSubject;
  return {
    subject,
    body: DEFAULT_BODY[language][purpose],
  };
});

export interface EmailTextDocument {
  readonly kind: DocumentKind;
  readonly number: string | null;
  readonly issuer: { readonly name: string };
  readonly contact: { readonly name: string };
  readonly dueOn: DocumentRecord["dueOn"];
  readonly issuedOn: DocumentRecord["issuedOn"];
  readonly totals: {
    readonly gross: DocumentRecord["totals"]["gross"];
  };
}

const placeholdersOf = (
  language: Locale,
  record: EmailTextDocument,
): Readonly<Record<string, string>> => ({
  kind: KIND_TITLE[language][record.kind],
  number: record.number ?? "",
  issuer: record.issuer.name,
  customer: record.contact.name,
  total: `${BigDecimal.format(record.totals.gross.amount)} ${record.totals.gross.currency}`,
  dueOn: record.dueOn,
  issuedOn: record.issuedOn,
});

/** Replaces `{{key}}` tokens with document values; unknown tokens are left intact. */
export const interpolateEmailText: {
  (values: Readonly<Record<string, string>>): (template: string) => string;
  (template: string, values: Readonly<Record<string, string>>): string;
} = Fn.dual(2, (template: string, values: Readonly<Record<string, string>>): string => {
  const rendered = EffectArray.reduce(
    EffectRecord.toEntries(values),
    template,
    (acc, [key, value]) => EffectString.replace(new RegExp(`\\{\\{${key}\\}\\}`, "g"), value)(acc),
  );
  return EffectString.trim(rendered);
});

const DASH_SPACES_RE = /\s+–\s+/g;
const CRLF_RE = /\r\n/g;
const PARAGRAPH_SPLIT_RE = /\n{2,}/;
const NEWLINE_RE = /\n/g;

/**
 * Resolves and interpolates the email subject and body across the cascade:
 * explicit send override -> document -> template -> contact -> workspace -> built-in default.
 */
export const renderEmailText = (input: {
  readonly purpose: DeliveryPurpose;
  readonly language: Locale;
  readonly record: EmailTextDocument;
  readonly send?: EmailTextTemplate | undefined;
  readonly document?: EmailTexts | undefined;
  readonly template?: EmailTexts | undefined;
  readonly contact?: EmailTexts | undefined;
  readonly workspace?: EmailTexts | undefined;
}): ResolvedEmailText => {
  const resolved = resolveEmailText({
    purpose: input.purpose,
    send: input.send,
    document: input.document,
    template: input.template,
    contact: input.contact,
    workspace: input.workspace,
    defaults: defaultEmailText(input.purpose, input.language),
  });
  const values = placeholdersOf(input.language, input.record);
  const subject = EffectString.replace(
    DASH_SPACES_RE,
    " – ",
  )(interpolateEmailText(resolved.subject, values));
  const body = interpolateEmailText(resolved.body, values);
  return { subject, body };
};

const ESCAPE_HTML = new Map([
  ["&", "&#38;"],
  ["<", "&#60;"],
  [">", "&#62;"],
  ['"', "&#34;"],
  ["'", "&#39;"],
]);

export const escapeHtml = (s: string): string =>
  EffectArray.join(
    EffectArray.map(
      EffectArray.fromIterable(s),
      (character) => ESCAPE_HTML.get(character) ?? character,
    ),
    "",
  );

/** Converts plain text (paragraphs separated by blank lines) into safe HTML paragraphs. */
export const bodyToHtml = (body: string): string => {
  const normalized = EffectString.replace(CRLF_RE, "\n")(body);
  const paragraphs = EffectArray.filter(
    EffectString.split(PARAGRAPH_SPLIT_RE)(normalized),
    (p) => EffectString.trim(p).length > 0,
  );
  if (paragraphs.length === 0) return "";
  return EffectArray.join(
    EffectArray.map(
      paragraphs,
      (p) => `<p>${EffectString.replace(NEWLINE_RE, "<br>")(escapeHtml(p))}</p>`,
    ),
    "\n",
  );
};
