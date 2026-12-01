/** Member Alert email text in the recipient's locale (ADR-0009); unknown payloads render generically. */
import {
  type AlertParams,
  decodeAlertParams,
  type Locale,
  type UnknownAlertParams,
} from "@kvitbit/domain/contract";
import * as EffectArray from "effect/Array";

export interface RenderedAlert {
  readonly subject: string;
  readonly text: string;
  readonly html: string;
}

type Lines = { readonly [L in Locale]: string };

const describe = (p: AlertParams | UnknownAlertParams): Lines => {
  switch (p.topic) {
    case "document.delivery_failed":
      if (p.version === "unknown") break;
      return {
        cs: `Doklad ${"documentNumber" in p ? (p.documentNumber ?? "") : ""} se nepodařilo odeslat.`,
        en: `Document ${"documentNumber" in p ? (p.documentNumber ?? "") : ""} could not be sent.`,
      };
    case "recurring.failed":
      return { cs: "Opakovaná fakturace byla pozastavena.", en: "A recurring invoice was paused." };
    case "export.failed":
      return { cs: "Export dat se nezdařil.", en: "Your data export failed." };
    case "member.joined":
      return {
        cs: "Do pracovního prostoru se připojil nový člen.",
        en: "A new member joined the workspace.",
      };
    case "workspace.api_key_created":
      return { cs: "Byl vytvořen nový API klíč.", en: "A new API key was created." };
    case "carddav.server_unstable":
      if (p.version === "unknown" || !("serverName" in p)) break;
      return {
        cs: `Adresář ${p.serverName} je opakovaně nedostupný.`,
        en: `Address book ${p.serverName} keeps failing to respond.`,
      };
    case "carddav.server_damaged":
      if (p.version === "unknown" || !("serverName" in p)) break;
      return {
        cs: `Adresář ${p.serverName} je mimo provoz; navázaná opakovaná fakturace byla pozastavena.`,
        en: `Address book ${p.serverName} is down; recurring invoices that use it were paused.`,
      };
  }
  return { cs: "Nové upozornění v Kvitbitu.", en: "New alert in Kvitbit." };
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
};

const WARNING_TITLE: Lines = { cs: "Kvitbit: vyžaduje pozornost", en: "Kvitbit: needs attention" };

/**
 * The PII-free push text (ADR-0010): a fixed line per topic and severity. It never reads the
 * alert params, so amounts, contact names and document numbers cannot reach a lock screen.
 */
export const renderPush = (input: {
  readonly topic: string;
  readonly severity: string;
  readonly locale: Locale;
}): RenderedPush => {
  const body =
    input.topic === "document.delivery_failed"
      ? DELIVERY_FAILED_PUSH
      : describe({ topic: input.topic, version: "unknown", raw: null });
  const title = input.severity === "warning" ? WARNING_TITLE[input.locale] : "Kvitbit";
  return { title, body: body[input.locale] };
};

export type RenderedDigest = RenderedAlert;

const DIGEST_SUBJECT = {
  daily: { cs: "Kvitbit: denní souhrn upozornění", en: "Kvitbit: daily alert digest" },
  weekly: { cs: "Kvitbit: týdenní souhrn upozornění", en: "Kvitbit: weekly alert digest" },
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
