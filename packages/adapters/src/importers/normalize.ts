/**
 * Shared normalization helpers for mapping external provider fields to Kvitbit domain types.
 */

import type { Locale, PaymentMethod, VatTreatment } from "@kvitbit/domain/contract";
import { CurrencyCode, IsoDate, parseLocale as parseLanguageTag } from "@kvitbit/domain/contract";
import * as Fn from "effect/Function";
import * as Schema from "effect/Schema";
import * as EffectString from "effect/String";
import { countryCode } from "../vcard";
import type { ImportWarning } from "./types";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const EMAIL_SPLIT_RE = /[,;\s]+/;
const COUNTRY_RE = /^[A-Z]{2}$/;
const CURRENCY_RE = /^[A-Z]{3}$/;
/** Also rejects impossible days such as 2026-11-31. */
const isIsoDate = Schema.is(IsoDate);

export interface WarningSink {
  readonly entity: ImportWarning["entity"];
  readonly externalId: string;
  readonly documentNumber?: string | undefined;
  readonly contactName?: string | undefined;
  readonly warnings: Array<ImportWarning>;
}

const pushWarning = (sink: WarningSink | undefined, code: string, message: string): void => {
  if (sink === undefined) return;
  sink.warnings.push({
    entity: sink.entity,
    externalId: sink.externalId,
    ...(sink.documentNumber !== undefined && { documentNumber: sink.documentNumber }),
    ...(sink.contactName !== undefined && { contactName: sink.contactName }),
    code,
    message,
  });
};

export const parseCurrency: {
  (sink: WarningSink): (raw: string | null | undefined) => CurrencyCode;
  (raw: string | null | undefined, sink: WarningSink): CurrencyCode;
} = Fn.dual(2, (raw: string | null | undefined, sink: WarningSink): CurrencyCode => {
  const trimmed = raw === null || raw === undefined ? "" : EffectString.trim(raw);
  if (trimmed === "") {
    pushWarning(sink, "currency.defaulted", "Missing currency defaulted to CZK.");
    return CurrencyCode.make("CZK");
  }
  const cleaned = EffectString.toUpperCase(trimmed);
  if (CURRENCY_RE.test(cleaned)) {
    return CurrencyCode.make(cleaned);
  }
  pushWarning(
    sink,
    "currency.unrecognized",
    `Unrecognized currency "${trimmed}" defaulted to CZK.`,
  );
  return CurrencyCode.make("CZK");
});

export const parseCountry: {
  (sink: WarningSink): (raw: string | null | undefined) => string;
  (raw: string | null | undefined, sink: WarningSink): string;
} = Fn.dual(2, (raw: string | null | undefined, sink: WarningSink): string => {
  const trimmed = raw === null || raw === undefined ? "" : EffectString.trim(raw);
  if (trimmed === "") {
    pushWarning(sink, "country.defaulted", "Missing country defaulted to CZ.");
    return "CZ";
  }
  const resolved = countryCode(trimmed);
  if (COUNTRY_RE.test(resolved)) {
    return resolved;
  }
  pushWarning(sink, "country.unrecognized", `Unrecognized country "${trimmed}" defaulted to CZ.`);
  return "CZ";
});

export const parseIsoDate = (raw: string | null | undefined): IsoDate | null => {
  if (raw === null || raw === undefined) {
    return null;
  }
  const cleaned = EffectString.slice(0, 10)(EffectString.trim(raw));
  return isIsoDate(cleaned) ? cleaned : null;
};

export const parseLocale = (raw: string | null | undefined): Locale | undefined => {
  if (raw === null || raw === undefined) {
    return undefined;
  }
  // Fakturoid exports Czech as the country code `cz`, which the domain parser rejects.
  return EffectString.toLowerCase(EffectString.trim(raw)) === "cz" ? "cs" : parseLanguageTag(raw);
};

export const parsePaymentMethod = (raw: string | null | undefined): PaymentMethod | undefined => {
  if (raw === null || raw === undefined) {
    return undefined;
  }
  const lower = EffectString.toLowerCase(EffectString.trim(raw));
  if (lower.length === 0) {
    return undefined;
  }
  if (lower === "bank" || lower === "draft" || lower === "bank_transfer" || lower === "42") {
    return "bank_transfer";
  }
  if (lower === "cash" || lower === "10") {
    return "cash";
  }
  if (lower === "card" || lower === "creditcard" || lower === "48") {
    return "card";
  }
  return "other";
};

export const parseEmails = (
  raw: ReadonlyArray<string | null | undefined>,
): ReadonlyArray<string> => {
  const out = new Set<string>();
  for (const field of raw) {
    if (field === null || field === undefined) {
      continue;
    }
    for (const part of EffectString.split(EMAIL_SPLIT_RE)(field)) {
      const candidate = EffectString.trim(part);
      if (EMAIL_RE.test(candidate)) {
        out.add(candidate);
      }
    }
  }
  return [...out];
};

export const mapVatRate = ({
  rateRaw,
  reverseCharge,
  entity,
  externalId,
  warnings,
}: {
  readonly rateRaw: string | null | undefined;
  readonly reverseCharge: boolean;
  readonly entity: ImportWarning["entity"];
  readonly externalId: string;
  readonly warnings: Array<ImportWarning>;
}): VatTreatment => {
  if (reverseCharge) {
    return "reverse_charge";
  }
  const trimmed = rateRaw === null || rateRaw === undefined ? "" : EffectString.trim(rateRaw);
  if (trimmed === "") {
    warnings.push({
      entity,
      externalId,
      code: "vat.rate_missing",
      message: "Missing VAT rate mapped to outside_scope.",
    });
    return "outside_scope";
  }
  const rate = Number(trimmed);
  if (rate === 21) return "standard";
  if (rate === 12) return "reduced";
  if (rate === 0) return "outside_scope";
  if (rate === 15 || rate === 10) {
    warnings.push({
      entity,
      externalId,
      code: "vat.historical_rate",
      message: `Historical VAT rate ${rate}% mapped to reduced rate (12%).`,
    });
    return "reduced";
  }
  warnings.push({
    entity,
    externalId,
    code: "vat.rate_unrecognized",
    message: `Unrecognized VAT rate "${trimmed}" mapped to outside_scope.`,
  });
  return "outside_scope";
};
