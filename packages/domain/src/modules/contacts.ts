/** Contacts (core-ports 4.2) and PriceList (core-ports 4.3). Interfaces only. */

import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type { Caller } from "../caller";
import { ContactDefaults } from "../contact";
import type { Conflict, Forbidden, Invalid, NotFound, Unavailable } from "../errors";
import { ContactId, PriceListItemId } from "../ids";
import type { RequestOptions } from "../ports";
import type { Page } from "../vocabulary";
import { CurrencyCode, VatTreatment } from "../vocabulary";

export const ContactRole = Schema.Literals(["customer", "supplier"]);
export type ContactRole = typeof ContactRole.Type;

const OptionalText = Schema.NullOr(Schema.String);
/** A trimmed, non-empty name. */
const Name = Schema.Trimmed.pipe(Schema.check(Schema.isMinLength(1)));
const Email = Schema.String.pipe(Schema.check(Schema.isPattern(/^[^\s@]+@[^\s@]+\.[^\s@]+$/)));
/** ISO 3166-1 alpha-2. */
const Country = Schema.String.pipe(Schema.check(Schema.isPattern(/^[A-Z]{2}$/)));

export const ContactAddress = Schema.Struct({
  street: OptionalText,
  city: OptionalText,
  postalCode: OptionalText,
  country: Country,
});
export type ContactAddress = typeof ContactAddress.Type;

/** Particulars and overrides, as stored and as echoed by the view. */
const ContactFields = {
  roles: Schema.NonEmptyArray(ContactRole),
  name: Name,
  ico: OptionalText,
  /** DIČ (VAT ID) as given; never read as proof of VAT-payer status. */
  dic: OptionalText,
  legalForm: OptionalText,
  address: ContactAddress,
  billingEmails: Schema.Array(Email),
  phone: OptionalText,
  note: OptionalText,
  defaults: ContactDefaults,
  /** When particulars were last taken from the company registry (`fromIco`). */
  registryFetchedAt: OptionalText,
};

/**
 * Contact save input. Every field is optional: on create an absent field takes its default
 * (`roles` `["customer"]`, `country` `"CZ"`, others empty) and `name` is required; on an existing
 * Contact an absent field keeps its stored value, `null` clears it, and `defaults`, when given,
 * replaces the whole override set.
 */
export const ContactInput = Schema.Struct({
  id: Schema.optional(ContactId),
  roles: ContactRole.pipe(Schema.NonEmptyArray, Schema.optional),
  name: Schema.optional(Name),
  ico: Schema.optional(OptionalText),
  dic: Schema.optional(OptionalText),
  legalForm: Schema.optional(OptionalText),
  address: Schema.optional(
    Schema.Struct({
      street: Schema.optional(OptionalText),
      city: Schema.optional(OptionalText),
      postalCode: Schema.optional(OptionalText),
      country: Schema.optional(Country),
    }),
  ),
  billingEmails: Email.pipe(Schema.Array, Schema.optional),
  phone: Schema.optional(OptionalText),
  note: Schema.optional(OptionalText),
  defaults: Schema.optional(ContactDefaults), // billing overrides, Document → Contact → Workspace
});
export type ContactInput = typeof ContactInput.Type;

/** Stored particulars and overrides (rule C4) plus `revision`. */
export const ContactView = Schema.Struct({
  id: ContactId,
  ...ContactFields,
  /** Present on a BYO anchor: its particulars are read-only (carddav-design §6). */
  remote: Schema.optionalKey(
    Schema.Struct({
      bookId: Schema.String,
      uid: Schema.String,
      uidSynthetic: Schema.Boolean,
      particularsAt: OptionalText,
      missingAt: OptionalText,
    }),
  ),
  archived: Schema.Boolean,
  revision: Schema.Int, // save (existing) takes expectedRevision (rule C2)
});
export type ContactView = typeof ContactView.Type;

export class Contacts extends Context.Service<
  Contacts,
  {
    /** IČO in, saved Contact out: checksum, CompanyRegistry lookup, cache, upsert by IČO. */
    readonly fromIco: (
      caller: Caller,
      ico: string,
      opts?: { readonly role?: ContactRole },
    ) => Effect.Effect<ContactView, Invalid | NotFound | Unavailable | Forbidden>;
    readonly save: (
      caller: Caller,
      input: ContactInput & {
        readonly id?: ContactId | undefined;
        readonly expectedRevision?: number | undefined;
      },
      opts?: RequestOptions & { readonly create?: boolean },
    ) => Effect.Effect<ContactView, Invalid | NotFound | Conflict | Unavailable | Forbidden>;
    readonly archive: (
      caller: Caller,
      id: ContactId,
    ) => Effect.Effect<void, NotFound | Unavailable | Forbidden>;
    readonly get: (
      caller: Caller,
      id: ContactId,
    ) => Effect.Effect<ContactView, NotFound | Unavailable | Forbidden>;
    /** Exact active-Contact lookup by normalized IČO (whitespace stripped). Null when absent. */
    readonly findByIco: (
      caller: Caller,
      ico: string,
    ) => Effect.Effect<ContactView | null, Unavailable | Forbidden>;
    readonly search: (
      caller: Caller,
      q: {
        readonly text?: string;
        readonly ico?: string;
        readonly role?: ContactRole;
        readonly cursor?: string;
        readonly limit?: number; // 1 to 100, default 50
      },
    ) => Effect.Effect<Page<ContactView>, Invalid | Unavailable | Forbidden>;
  }
>()("@kvitbit/domain/modules/contacts") {}

/** A plain decimal string (`"1500"`, `"-12.50"`); `""` and exponents are rejected. */
const DecimalString = Schema.String.pipe(
  Schema.check(Schema.isPattern(/^-?\d+(\.\d+)?$/)),
  Schema.decodeTo(Schema.BigDecimalFromString),
);

/**
 * Price List Item save input. On create `name`, `unitPrice` and `currency` are required and the
 * rest default to null; on an existing item an absent field keeps its value and `null` clears
 * a nullable one.
 */
export const PriceListItemInput = Schema.Struct({
  id: Schema.optional(PriceListItemId),
  name: Schema.optional(Name),
  description: Schema.optional(OptionalText),
  unit: Schema.optional(OptionalText),
  unitPrice: Schema.optional(DecimalString),
  currency: Schema.optional(CurrencyCode),
  vat: VatTreatment.pipe(Schema.NullOr, Schema.optional),
});
export type PriceListItemInput = typeof PriceListItemInput.Type;

export const PriceListItemView = Schema.Struct({
  id: PriceListItemId,
  name: Name,
  description: OptionalText,
  unit: OptionalText,
  /** Excl. VAT, in `currency`; copied onto a line when a document is drafted. */
  unitPrice: Schema.BigDecimal,
  currency: CurrencyCode,
  /** Default VAT treatment of the line; null leaves it to the Tax Regime and Contact (D9). */
  vat: Schema.NullOr(VatTreatment),
  archived: Schema.Boolean,
  revision: Schema.Int,
});
export type PriceListItemView = typeof PriceListItemView.Type;

/** A Price List Item only supplies defaults; lines copy its values when a document is drafted. */
export class PriceList extends Context.Service<
  PriceList,
  {
    readonly save: (
      caller: Caller,
      input: PriceListItemInput & {
        readonly id?: PriceListItemId | undefined;
        readonly expectedRevision?: number | undefined;
      },
      opts?: RequestOptions & { readonly create?: boolean },
    ) => Effect.Effect<PriceListItemView, Invalid | NotFound | Conflict | Unavailable | Forbidden>;
    readonly archive: (
      caller: Caller,
      id: PriceListItemId,
    ) => Effect.Effect<void, NotFound | Unavailable | Forbidden>;
    readonly list: (
      caller: Caller,
      q?: {
        readonly text?: string;
        readonly includeArchived?: boolean;
      },
    ) => Effect.Effect<ReadonlyArray<PriceListItemView>, Unavailable | Forbidden>;
  }
>()("@kvitbit/domain/modules/contacts/PriceList") {}
