/**
 * Projection helpers from closed `@kvitbit/domain/contract` views, plus Europe/Prague date and
 * decimal input helpers.
 */

import {
  type BankAccountId,
  type BankAccountView,
  type ContactId,
  type ContactSnapshot,
  type ContactView,
  CurrencyCode,
  type DocumentAddress,
  type DocumentKind,
  type DocumentSummary,
  IsoDate,
  type IssuerSnapshot,
  type LineView,
  Locale,
  type Money,
  type NumberingSeriesId,
  type PaymentId,
  type PaymentMethod,
  type PaymentView,
  type PriceListItemId,
  type PriceListItemView,
  type TaxRegime,
  type VatTreatment,
  type WorkspaceView,
} from "@kvitbit/domain/contract";
import { BUSINESS_TIME_ZONE } from "@kvitbit/ui-port/format";
import * as Arr from "effect/Array";
import * as BigDecimal from "effect/BigDecimal";
import * as DateTime from "effect/DateTime";
import * as Fn from "effect/Function";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";

// --- Decimal & address helpers ------------------------------------------------------------------

/** Parses user-typed decimal text (accepts `.` or `,`, ignores spaces). */
export const parseDecimalInput = (raw: string): BigDecimal.BigDecimal | null => {
  const normalized = Str.replace(",", ".")(Str.replace(/\s+/g, "")(raw));
  if (normalized === "" || normalized === "-" || normalized === "." || normalized === "-.") {
    return null;
  }
  const parsed = BigDecimal.fromString(normalized);
  return Option.isSome(parsed) ? parsed.value : null;
};

/** Formats a BigDecimal or numeric input into a plain editable string without scientific notation. */
export const decimalToInputString = (value: BigDecimal.BigDecimal | string | number): string => {
  const bd = BigDecimal.isBigDecimal(value)
    ? value
    : Option.getOrElse(BigDecimal.fromString(Str.trim(String(value))), () =>
        BigDecimal.fromBigInt(0n),
      );
  return bd.pipe(BigDecimal.normalize, BigDecimal.format);
};

export type AddressView = DocumentAddress;

export const formatAddress = (address: AddressView): string => {
  const cityLine = Arr.join(
    Arr.filter(
      [address.postalCode, address.city],
      (part): part is string => part !== null && part !== "",
    ),
    " ",
  );
  return Arr.join(
    Arr.filter(
      [address.street, cityLine, address.country],
      (part): part is string => part !== null && part !== "",
    ),
    ", ",
  );
};

// --- Concrete view projections ------------------------------------------------------------------

export type DocumentSummaryView = DocumentSummary;
export const parseDocumentSummary = (raw: DocumentSummary): DocumentSummaryView => raw;

export type ContactSnapshotView = ContactSnapshot;
export const parseContactSnapshot = (raw: ContactSnapshot): ContactSnapshotView => raw;

export interface IssuerSnapshotView {
  readonly name: string;
  readonly ico: string | null;
  readonly dic: string | null;
  readonly address: AddressView;
  readonly registerEntry: string | null;
  readonly email: string | null;
  readonly phone: string | null;
  readonly web: string | null;
  readonly regime: TaxRegime;
  readonly bankAccount: IssuerSnapshot["bankAccount"];
}
export const parseIssuerSnapshot = (raw: IssuerSnapshot): IssuerSnapshotView => raw;

export type LineItemView = LineView;
export const parseLineView = (raw: LineView): LineItemView => raw;

export interface PaymentRecordView {
  readonly id: PaymentId;
  readonly revision: number;
  readonly amount: Money;
  readonly paidOn: IsoDate;
  readonly method: PaymentMethod;
  readonly note: string | null;
  readonly taxDocument: PaymentView["taxDocument"];
  readonly createdAt: string;
}
export const parsePaymentView = (raw: PaymentView): PaymentRecordView => raw;

export interface ContactOption {
  readonly id: ContactId;
  readonly name: string;
  readonly ico: string | null;
  readonly dic: string | null;
  readonly billingEmails: ReadonlyArray<string>;
  readonly archived: boolean;
  readonly defaults: ContactView["defaults"];
}
export const parseContactOption = (raw: ContactView): ContactOption => raw;

export interface PriceListOption {
  readonly id: PriceListItemId;
  readonly name: string;
  readonly description: string | null;
  readonly unit: string | null;
  readonly unitPrice: BigDecimal.BigDecimal;
  readonly currency: CurrencyCode;
  readonly vat: VatTreatment | null;
  readonly archived: boolean;
}
export const parsePriceListOption = (raw: PriceListItemView): PriceListOption => raw;

export interface BankAccountOption {
  readonly id: BankAccountId;
  readonly name: string | null;
  readonly iban: string;
  readonly bic: string | null;
  readonly currency: CurrencyCode;
  readonly isDefault: boolean;
}
export const parseBankAccountOption = (raw: BankAccountView): BankAccountOption => raw;

export interface WorkspaceDefaultsView {
  readonly taxRegime: TaxRegime;
  readonly currency: CurrencyCode;
  readonly language: Locale;
  readonly dueDays: number;
  readonly paymentMethod: PaymentMethod;
  readonly paymentRounding: "none" | "whole_unit";
  readonly note: string | null;
  readonly preferredSeriesByKind: Readonly<Partial<Record<DocumentKind, NumberingSeriesId>>>;
}

const DEFAULT_CURRENCY = CurrencyCode.make("CZK");

export const parseWorkspaceDefaults: {
  (raw: WorkspaceView | null, fallbackRegime: TaxRegime): WorkspaceDefaultsView;
  (fallbackRegime: TaxRegime): (raw: WorkspaceView | null) => WorkspaceDefaultsView;
} = Fn.dual(2, (raw: WorkspaceView | null, fallbackRegime: TaxRegime): WorkspaceDefaultsView => {
  if (raw === null) {
    return {
      taxRegime: fallbackRegime,
      currency: DEFAULT_CURRENCY,
      language: "cs",
      dueDays: 14,
      paymentMethod: "bank_transfer",
      paymentRounding: "none",
      note: null,
      preferredSeriesByKind: {},
    };
  }
  const { defaults } = raw;
  return {
    taxRegime: raw.taxRegime,
    currency: defaults.currency,
    language: Schema.is(Locale)(defaults.language) ? defaults.language : "cs",
    dueDays: defaults.dueDays,
    paymentMethod: defaults.paymentMethod,
    paymentRounding: defaults.paymentRounding,
    note: defaults.defaultNote,
    preferredSeriesByKind: defaults.preferredSeriesByKind,
  };
});

// --- Europe/Prague date helpers -----------------------------------------------------------------

/** Current calendar date in Europe/Prague (`YYYY-MM-DD`). */
export const todayIsoPrague = (now?: Date): IsoDate =>
  (now === undefined ? DateTime.nowUnsafe() : DateTime.makeUnsafe(now)).pipe(
    DateTime.setZoneNamedUnsafe(BUSINESS_TIME_ZONE),
    DateTime.formatIsoDate,
    IsoDate.make,
  );

/** Adds `days` calendar days to an ISO date (`YYYY-MM-DD`). */
export const addDaysIso: {
  (iso: string, days: number): IsoDate;
  (days: number): (iso: string) => IsoDate;
} = Fn.dual(2, (iso: string, days: number): IsoDate => {
  const parsed = Schema.decodeOption(IsoDate)(iso);
  if (Option.isNone(parsed)) return todayIsoPrague();
  return DateTime.makeUnsafe(`${parsed.value}T00:00:00Z`).pipe(
    DateTime.add({ days }),
    DateTime.formatIsoDateUtc,
    IsoDate.make,
  );
});
