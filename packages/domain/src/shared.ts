/** Types shared by several modules: downloads, VAT breakdown views, schedule rules. */

import * as Schema from "effect/Schema";
import type * as Stream from "effect/Stream";
import type { Unavailable } from "./errors";
import type { BlobUnavailable } from "./ports";
import { IsoDate, Money, VatTreatment } from "./vocabulary";

export interface FileDownload {
  readonly filename: string;
  readonly contentType: string;
  readonly bytes: Stream.Stream<Uint8Array, BlobUnavailable | Unavailable>;
  readonly sha256?: string | undefined;
  readonly sizeBytes?: number | undefined;
}

/** core-ports 5.1. One bucket per (treatment, ratePercent). */
export const VatBucket = Schema.Struct({
  treatment: VatTreatment,
  ratePercent: Schema.BigDecimal, // 0 for non-rated treatments
  base: Schema.BigDecimal,
  vat: Schema.BigDecimal,
  gross: Schema.BigDecimal,
  vatCzk: Schema.NullOr(Schema.BigDecimal), // null for CZK documents
});
export type VatBucket = typeof VatBucket.Type;

export const VatBreakdown = Schema.Struct({
  buckets: Schema.Array(VatBucket),
  net: Money,
  vat: Money,
  roundingAdjustment: Money, // whole-unit payment rounding, outside the tax base (§36(5))
  gross: Money, // amount to pay
  vatCzk: Schema.NullOr(Money),
});
export type VatBreakdown = typeof VatBreakdown.Type;

/** Statutory note codes (core-ports 5.4). */
export const STATUTORY_CODES = [
  "proforma_not_tax_document",
  "not_vat_payer",
  "identified_person",
  "reverse_charge",
  "exempt_intra_eu_goods",
  "commercial_register",
] as const;
export const StatutoryCode = Schema.Literals(STATUTORY_CODES);
export type StatutoryCode = typeof StatutoryCode.Type;
export const StatutoryNote = Schema.Struct({ code: StatutoryCode, text: Schema.String });
export type StatutoryNote = typeof StatutoryNote.Type;

/** Recurring cadence (core-ports 5.6). Occurrence k is startOn + k × every on the Prague calendar. */
export const ScheduleRule = Schema.Struct({
  every: Schema.Union([
    Schema.Struct({ weeks: Schema.Int }),
    Schema.Struct({ months: Schema.Int }),
    Schema.Struct({ years: Schema.Int }),
  ]),
  startOn: IsoDate,
  endOn: Schema.optional(IsoDate),
});
export type ScheduleRule = typeof ScheduleRule.Type;
