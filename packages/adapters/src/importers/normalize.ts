/**
 * Shared normalization helpers for mapping external provider fields to Kvitbit domain types.
 */

import type { Locale, PaymentMethod, VatTreatment } from "@kvitbit/domain/contract";
import { CurrencyCode, IsoDate, parseLocale as parseLanguageTag } from "@kvitbit/domain/contract";
import * as EffectString from "effect/String";
import type { ImportWarning } from "./types";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const EMAIL_SPLIT_RE = /[,;\s]+/;
const COUNTRY_RE = /^[A-Z]{2}$/;
const CURRENCY_RE = /^[A-Z]{3}$/;
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export const parseCurrency = (raw: string | null | undefined): CurrencyCode => {
  if (raw === null || raw === undefined) {
    return CurrencyCode.make("CZK");
  }
  const cleaned = EffectString.toUpperCase(EffectString.trim(raw));
  return CURRENCY_RE.test(cleaned) ? CurrencyCode.make(cleaned) : CurrencyCode.make("CZK");
};

export const parseCountry = (raw: string | null | undefined): string => {
  if (raw === null || raw === undefined) {
    return "CZ";
  }
  const cleaned = EffectString.toUpperCase(EffectString.trim(raw));
  return COUNTRY_RE.test(cleaned) ? cleaned : "CZ";
};

export const parseIsoDate = (raw: string | null | undefined): IsoDate | null => {
  if (raw === null || raw === undefined) {
    return null;
  }
  const cleaned = EffectString.slice(0, 10)(EffectString.trim(raw));
  return ISO_DATE_RE.test(cleaned) ? IsoDate.make(cleaned) : null;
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
  const rate = Number(rateRaw ?? "0");
  if (rate === 21) {
    return "standard";
  }
  if (rate === 12) {
    return "reduced";
  }
  if (rate === 15 || rate === 10) {
    warnings.push({
      entity,
      externalId,
      code: "vat.historical_rate",
      message: `Historical VAT rate ${rate}% mapped to reduced rate.`,
    });
    return "reduced";
  }
  return "outside_scope";
};
