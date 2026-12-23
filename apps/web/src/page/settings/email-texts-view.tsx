/** @jsxImportSource @kvitbit/effect-ui-jsx */
import {
  byLocale,
  EMAIL_PLACEHOLDERS,
  type EmailPurpose,
  type EmailTexts,
  type Locale,
  type Localized,
} from "@kvitbit/domain/contract";
import type { Send } from "@kvitbit/effect-ui-jsx/runtime";
import { I18n, renderEmailCopy } from "@kvitbit/ui-port";
import * as Arr from "effect/Array";
import * as Str from "effect/String";
import type { Markup } from "../../ui/html";
import { Button, TextArea, TextField } from "../../ui/kit";
import { cn, ui } from "../../ui/styles";
import { sCopy } from "./copy";
import { Message } from "./state";

interface EmailTextsEditorOptions {
  readonly purpose: EmailPurpose;
  readonly locale: Locale;
  readonly texts: EmailTexts;
  readonly editable: boolean;
  readonly send: Send<Message>;
}

type Sample = Readonly<Record<(typeof EMAIL_PLACEHOLDERS)[number], string>>;

const sample = (amount: string, issuer: string, contact: string): Sample => ({
  number: "2026-0042",
  amount,
  dueOn: "2026-12-15",
  link: "https://example.com/s/example",
  issuer,
  contact,
});

const samples: Localized<Sample> = {
  cs: sample("1 250,00 Kč", "Ateliér Novák", "Studio Lípa"),
  en: sample("€1,250.00", "Oak Studio", "Maple Design"),
  pl: sample("1 250,00 €", "Pracownia Nowak", "Studio Lipa"),
  sk: sample("1 250,00 €", "Ateliér Kováč", "Štúdio Lipa"),
  uk: sample("1 250,00 €", "Майстерня Коваль", "Студія «Липа»"),
  vi: sample("1.250,00 €", "Xưởng Nguyễn", "Studio Hoa Sen"),
};

// Mirrors the invoice title and reminder prefix in core `engines/statutory.ts`, which builds the
// subject the server sends when a workspace leaves it blank.
const defaultSubject: Readonly<Record<EmailPurpose, Localized<string>>> = {
  document: {
    cs: "Faktura",
    en: "Invoice",
    pl: "Faktura",
    sk: "Faktúra",
    uk: "Рахунок-фактура",
    vi: "Hóa đơn",
  },
  reminder: {
    cs: "Upomínka: Faktura",
    en: "Payment reminder: Invoice",
    pl: "Przypomnienie o płatności: Faktura",
    sk: "Upomienka: Faktúra",
    uk: "Нагадування про оплату: Рахунок-фактура",
    vi: "Nhắc thanh toán: Hóa đơn",
  },
};

const EmailTextFields = (o: EmailTextsEditorOptions & { readonly language: Locale }): Markup => {
  const { purpose, locale, language, send } = o;
  const id = `kb-email-${purpose}-${language}`;
  const value = o.texts[purpose]?.[language];
  const example = byLocale(language, samples);
  const fallback = `${byLocale(language, defaultSubject[purpose])} ${example.number} – ${example.issuer}`;
  const preview = renderEmailCopy({
    purpose,
    language,
    sample: example,
    subject: Str.trim(value?.subject ?? "") || fallback,
    body: Str.trim(value?.body ?? ""),
  });
  return (
    <fieldset class="flex min-w-0 flex-col gap-3">
      <legend>{sCopy(locale, `email.${language}`)}</legend>
      <TextField
        id={`${id}-subject`}
        label={sCopy(locale, "email.subject")}
        nativeLabel
        value={value?.subject ?? ""}
        disabled={!o.editable}
        onInput={(subject) =>
          send(Message.EditedEmailText({ purpose, language, patch: { subject } }))
        }
      />
      <TextArea
        id={`${id}-body`}
        label={sCopy(locale, "email.body")}
        nativeLabel
        value={value?.body ?? ""}
        disabled={!o.editable}
        onInput={(body) => send(Message.EditedEmailText({ purpose, language, patch: { body } }))}
      />
      <div role="status" class={cn(ui.small, ui.muted)}>
        {preview.unknown.length !== 0 && [
          sCopy(locale, "email.unknown"),
          ": ",
          Arr.join(preview.unknown, ", "),
        ]}
      </div>
      <div class="min-w-0 break-words">
        <p class={cn(ui.small, ui.muted)}>{sCopy(locale, "email.preview")}</p>
        <p>{preview.subject}</p>
        <p class="whitespace-pre-wrap">{preview.body}</p>
      </div>
      <div>
        <Button
          variant="secondary"
          disabled={!o.editable}
          label={sCopy(locale, "email.reset")}
          onClick={send(
            Message.EditedEmailText({ purpose, language, patch: { subject: null, body: null } }),
          )}
        />
      </div>
    </fieldset>
  );
};

export const EmailTextsEditor = (o: EmailTextsEditorOptions): Markup => (
  <section class="flex flex-col gap-4">
    <h3>{sCopy(o.locale, "email.title")}</h3>
    <p class={cn(ui.small, ui.muted)}>
      {sCopy(o.locale, "email.placeholders")}:{" "}
      {Arr.join(
        Arr.map(EMAIL_PLACEHOLDERS, (name) => `{${name}}`),
        ", ",
      )}
    </p>
    <div class="grid gap-4 md:grid-cols-2">
      {Arr.map(I18n.LOCALES, (language) => (
        <EmailTextFields {...o} language={language} />
      ))}
    </div>
  </section>
);
