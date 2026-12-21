/** Expenses (core-ports 4.7) and Templates (core-ports 4.8). Interfaces only. */

import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type * as Stream from "effect/Stream";
import * as EffectString from "effect/String";
import * as Struct from "effect/Struct";
import { IssueCode } from "../action";
import type { Caller } from "../caller";
import type { Conflict, CoreError, Forbidden, Invalid, NotFound, Unavailable } from "../errors";
import {
  AttachmentId,
  ContactId,
  DeliveryId,
  DocumentId,
  ExpenseId,
  ScheduleId,
  TemplateId,
} from "../ids";
import type { RequestOptions } from "../ports";
import type { FileDownload, ScheduleRule } from "../shared";
import { VatBreakdown, VatBucket } from "../shared";
import type { Page } from "../vocabulary";
import { CurrencyCode, IsoDate, Money, PageRequest, VatTreatment } from "../vocabulary";
import type { DocumentPatch, DocumentView } from "./documents";
import { DocumentInput } from "./documents";

export const ExpenseStatus = Schema.Literals(["complete", "incomplete"]);
export type ExpenseStatus = typeof ExpenseStatus.Type;

// ISO 3166-1 alpha-2. An unknown code must not silently route a purchase to a third-country row.
const countries = new Set(
  EffectString.split(
    "AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO " +
      "BQ BR BS BT BV BW BY BZ CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ DE DJ " +
      "DK DM DO DZ EC EE EG EH ER ES ET FI FJ FK FM FO FR GA GB GD GE GF GG GH GI GL GM GN GP " +
      "GQ GR GS GT GU GW GY HK HM HN HR HT HU ID IE IL IM IN IO IQ IR IS IT JE JM JO JP KE KG " +
      "KH KI KM KN KP KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK ML " +
      "MM MN MO MP MQ MR MS MT MU MV MW MX MY MZ NA NC NE NF NG NI NL NO NP NR NU NZ OM PA PE " +
      "PF PG PH PK PL PM PN PR PS PT PW PY QA RE RO RS RU RW SA SB SC SD SE SG SH SI SJ SK SL " +
      "SM SN SO SR SS ST SV SX SY SZ TC TD TF TG TH TJ TK TL TM TN TO TR TT TV TW TZ UA UG UM " +
      "US UY UZ VA VC VE VG VI VN VU WF WS YE YT ZA ZM ZW",
    " ",
  ),
);
export const ExpenseSupplierCountry = Schema.String.pipe(
  Schema.check(
    Schema.isPattern(/^[A-Z]{2}$/),
    Schema.makeFilter((code) => countries.has(code), {
      expected: "an ISO 3166-1 alpha-2 country code",
    }),
  ),
).annotate({
  description:
    "Supplier country, ISO 3166-1 alpha-2 (e.g. US or IE). For a manual supplier without a VAT ID, set this to classify reverse-charge purchases.",
});

/** Supplier: a saved Contact, an IČO resolved to a supplier Contact, or typed by hand. */
export const ExpenseSupplierRef = Schema.Union([
  Schema.Struct({ contact: ContactId }),
  Schema.Struct({ ico: Schema.String }),
  Schema.Struct({
    manual: Schema.Struct({
      name: Schema.String,
      ico: Schema.String.pipe(Schema.NullOr, Schema.optional),
      dic: Schema.String.pipe(Schema.NullOr, Schema.optional),
      country: ExpenseSupplierCountry.pipe(Schema.NullOr, Schema.optional),
    }),
  }),
]);
export type ExpenseSupplierRef = typeof ExpenseSupplierRef.Type;

/** The rate a self-assessed line (reverse charge, intra-EU acquisition) is taxed at. */
export const SelfAssessedTreatment = Schema.Literals(["standard", "reduced"]);
export type SelfAssessedTreatment = typeof SelfAssessedTreatment.Type;

/** One line of the received document's VAT breakdown, as the supplier printed it. */
export const ExpenseVatLineInput = Schema.Struct({
  treatment: VatTreatment,
  base: Schema.BigDecimal,
  /** Supplier VAT. Must be 0 for non-rated treatments (reverse charge included). */
  vat: Schema.optional(Schema.BigDecimal),
  /** reverse_charge and exempt_intra_eu_goods only (self-assessed by the recipient); default "standard". */
  selfAssessed: Schema.optional(SelfAssessedTreatment),
});
export type ExpenseVatLineInput = typeof ExpenseVatLineInput.Type;

/** Input VAT deductibility: full, none, or a partial percentage (coefficient, §76). */
export const Deductibility = Schema.Union([
  Schema.Literals(["full", "none"]),
  Schema.Struct({
    partial: Schema.Int.pipe(Schema.check(Schema.isBetween({ minimum: 1, maximum: 99 }))),
  }),
]);
export type Deductibility = typeof Deductibility.Type;

const optionalNullable = <S extends Schema.Top>(schema: S) =>
  schema.pipe(Schema.NullOr, Schema.optional);

/** Supplier, dates, VAT breakdown, category, tags; `status?: ExpenseStatus` (default "complete"). */
export const ExpenseInput = Schema.Struct({
  id: Schema.optional(ExpenseId),
  status: Schema.optional(ExpenseStatus),
  supplier: optionalNullable(ExpenseSupplierRef),
  supplierDocumentNumber: optionalNullable(Schema.String),
  variableSymbol: optionalNullable(Schema.String),
  issuedOn: optionalNullable(IsoDate),
  taxableSupplyOn: optionalNullable(IsoDate),
  dueOn: optionalNullable(IsoDate),
  currency: optionalNullable(CurrencyCode),
  /** Gross amount of the received document in `currency`. */
  total: optionalNullable(Schema.BigDecimal),
  /** Absent or null: a receipt with a single total and no VAT lines. */
  vat: ExpenseVatLineInput.pipe(Schema.Array, optionalNullable),
  deductibility: Schema.optional(Deductibility),
  category: optionalNullable(Schema.String),
  tags: Schema.String.pipe(Schema.Array, Schema.optional),
  note: optionalNullable(Schema.String),
});
export type ExpenseInput = typeof ExpenseInput.Type;

/** `status?: ExpenseStatus`; "complete" runs the full validation. */
export const ExpensePatch = ExpenseInput;
export type ExpensePatch = typeof ExpensePatch.Type;

export const ExpenseSupplierView = Schema.Struct({
  contactId: Schema.NullOr(ContactId),
  name: Schema.NullOr(Schema.String),
  ico: Schema.NullOr(Schema.String),
  dic: Schema.NullOr(Schema.String),
  country: ExpenseSupplierCountry.pipe(Schema.NullOr, Schema.optional),
});
export type ExpenseSupplierView = typeof ExpenseSupplierView.Type;

export const ExpenseVatLineView = Schema.Struct({
  treatment: VatTreatment,
  base: Schema.BigDecimal,
  vat: Schema.BigDecimal,
  selfAssessed: Schema.NullOr(SelfAssessedTreatment),
});
export type ExpenseVatLineView = typeof ExpenseVatLineView.Type;

export const ExpenseFxView = Schema.Struct({
  rate: Schema.BigDecimal,
  quantity: Schema.Int,
  fixingDate: Schema.NullOr(IsoDate),
  source: Schema.Literals(["cnb", "manual"]),
});
export type ExpenseFxView = typeof ExpenseFxView.Type;

export const ExpenseSettlement = Schema.Literals(["unpaid", "partially_paid", "paid", "overpaid"]);
export type ExpenseSettlement = typeof ExpenseSettlement.Type;

export const AttachmentView = Schema.Struct({
  id: AttachmentId,
  expenseId: ExpenseId,
  name: Schema.String,
  contentType: Schema.String,
  bytes: Schema.Finite,
  sha256: Schema.String,
  createdAt: Schema.String,
  /** Set on `attach` responses (attach bumps the Expense revision). */
  expenseRevision: Schema.optionalKey(Schema.Int),
});
export type AttachmentView = typeof AttachmentView.Type;

const NullableMoney = Schema.NullOr(Money);

/** Carries `status: ExpenseStatus` and `revision` (edit and remove take expectedRevision, rule C2). */
export const ExpenseView = Schema.Struct({
  id: ExpenseId,
  revision: Schema.Int,
  status: ExpenseStatus,
  supplier: Schema.NullOr(ExpenseSupplierView),
  supplierDocumentNumber: Schema.NullOr(Schema.String),
  variableSymbol: Schema.NullOr(Schema.String),
  issuedOn: Schema.NullOr(IsoDate),
  taxableSupplyOn: Schema.NullOr(IsoDate),
  dueOn: Schema.NullOr(IsoDate),
  currency: Schema.NullOr(CurrencyCode),
  /** As entered; shown even before a currency is chosen (incomplete). */
  total: Schema.NullOr(Schema.BigDecimal),
  vat: ExpenseVatLineView.pipe(Schema.Array, Schema.NullOr),
  totals: Schema.NullOr(VatBreakdown),
  selfAssessed: Schema.Array(VatBucket),
  fx: Schema.NullOr(ExpenseFxView),
  totalCzk: Schema.NullOr(Schema.BigDecimal),
  deductibility: Deductibility,
  deductibleVat: NullableMoney,
  deductibleVatCzk: Schema.NullOr(Schema.BigDecimal),
  category: Schema.NullOr(Schema.String),
  tags: Schema.Array(Schema.String),
  note: Schema.NullOr(Schema.String),
  attachments: Schema.Array(AttachmentView),
  payment: Schema.Struct({
    settlement: ExpenseSettlement,
    paid: NullableMoney,
    payments: Schema.Int,
  }),
  createdAt: Schema.String,
  updatedAt: Schema.String,
});
export type ExpenseView = typeof ExpenseView.Type;
/** Carries `status: ExpenseStatus` and `supplierContactId: ContactId | null`. */
export const ExpenseSummary = Schema.Struct({
  id: ExpenseId,
  revision: Schema.Int,
  status: ExpenseStatus,
  supplierContactId: Schema.NullOr(ContactId),
  supplierName: Schema.NullOr(Schema.String),
  supplierDocumentNumber: Schema.NullOr(Schema.String),
  variableSymbol: Schema.NullOr(Schema.String),
  issuedOn: Schema.NullOr(IsoDate),
  /** As entered; shown even before a currency is chosen (incomplete). */
  total: Schema.NullOr(Schema.BigDecimal),
  currency: Schema.NullOr(CurrencyCode),
  category: Schema.NullOr(Schema.String),
  tags: Schema.Array(Schema.String),
  attachments: Schema.Int,
  settlement: ExpenseSettlement,
});
export type ExpenseSummary = typeof ExpenseSummary.Type;

/** `incomplete?: boolean`, `supplierContactId?: ContactId`, plus cursor and limit (PageRequest). */
export const ExpenseQuery = Schema.Struct({
  incomplete: Schema.optional(Schema.Boolean), // true lists only incomplete Expenses
  supplierContactId: Schema.optional(ContactId),
  ...PageRequest.fields,
});
export type ExpenseQuery = typeof ExpenseQuery.Type;

export class Expenses extends Context.Service<
  Expenses,
  {
    /** Supplier is a Contact, an IČO or a manual supplier. */
    readonly record: (
      caller: Caller,
      input: ExpenseInput,
      opts?: RequestOptions,
    ) => Effect.Effect<ExpenseView, Invalid | NotFound | Conflict | Unavailable | Forbidden>;
    readonly edit: (
      caller: Caller,
      id: ExpenseId,
      patch: ExpensePatch,
      expectedRevision: number,
    ) => Effect.Effect<ExpenseView, NotFound | Invalid | Conflict | Unavailable | Forbidden>;
    readonly remove: (
      caller: Caller,
      id: ExpenseId,
      expectedRevision: number,
    ) => Effect.Effect<void, NotFound | Conflict | Unavailable | Forbidden>;
    readonly attach: <E = never>(
      caller: Caller,
      id: ExpenseId,
      file: {
        readonly name: string;
        readonly contentType: string;
        readonly bytes: Stream.Stream<Uint8Array, E>;
      },
    ) => Effect.Effect<AttachmentView, NotFound | Invalid | Unavailable | Forbidden | E>;
    readonly detach: (
      caller: Caller,
      id: ExpenseId,
      attachment: AttachmentId,
    ) => Effect.Effect<void, NotFound | Unavailable | Forbidden>;
    readonly attachment: (
      caller: Caller,
      id: ExpenseId,
      attachment: AttachmentId,
    ) => Effect.Effect<FileDownload, NotFound | Unavailable | Forbidden>;
    readonly get: (
      caller: Caller,
      id: ExpenseId,
    ) => Effect.Effect<ExpenseView, NotFound | Unavailable | Forbidden>;
    readonly list: (
      caller: Caller,
      q: ExpenseQuery,
    ) => Effect.Effect<Page<ExpenseSummary>, Invalid | Unavailable | Forbidden>;
  }
>()("@kvitbit/domain/modules/expenses") {}

/** DocumentInput without issuedOn/taxableSupplyOn plus name and a relative due (inDays). */
export const TemplateInput = Schema.Struct({
  ...Struct.omit(DocumentInput.fields, ["issuedOn", "taxableSupplyOn", "due"]),
  name: Schema.String,
  due: Schema.optional(Schema.Struct({ inDays: Schema.Int })),
});
export type TemplateInput = typeof TemplateInput.Type;
/** Template creation payload: accepts an optional client-minted UUIDv7 `id`. */
export const TemplateCreateInput = Schema.Struct({
  ...TemplateInput.fields,
  id: Schema.optional(TemplateId),
});
export type TemplateCreateInput = typeof TemplateCreateInput.Type;

export const ScheduleView = Schema.Struct({
  id: ScheduleId,
  every: Schema.Union([
    Schema.Struct({ weeks: Schema.Int }),
    Schema.Struct({ months: Schema.Int }),
    Schema.Struct({ years: Schema.Int }),
  ]),
  startOn: IsoDate,
  endOn: Schema.NullOr(IsoDate),
  issueAs: Schema.Literals(["invoice", "proforma"]),
  autoSend: Schema.Boolean,
  /** The occurrence the next sweep issues; null when the schedule has ended. */
  nextOccurrence: Schema.NullOr(IsoDate),
  paused: Schema.Boolean,
  pausedReason: Schema.NullOr(IssueCode), // set when a failed occurrence paused the schedule
  /** Set when no IssueCode names the pausing error, e.g. `NotFound:Contact`. */
  pausedError: Schema.NullOr(Schema.String),
});
export type ScheduleView = typeof ScheduleView.Type;

export const TemplateView = Schema.Struct({
  id: TemplateId,
  name: Schema.String,
  revision: Schema.Int, // save (existing) and schedule take expectedRevision (rule C2)
  archived: Schema.Boolean,
  input: TemplateInput,
  /** The Recurring Schedule, null when none is attached. */
  schedule: Schema.NullOr(ScheduleView),
});
export type TemplateView = typeof TemplateView.Type;

/** The `schedule` argument: a ScheduleRule plus issueAs and autoSend. */
export interface TemplateSchedule extends ScheduleRule {
  readonly issueAs: "invoice" | "proforma";
  readonly autoSend: boolean;
}

export const RecurringRunView = Schema.Struct({
  occurrence: IsoDate,
  outcome: Schema.Literals(["issued", "failed", "skipped_missed"]), // skipped_missed: paused by the catch-up cap
  at: Schema.String, // when the run finished
  document: Schema.NullOr(Schema.Struct({ id: DocumentId, number: Schema.String })),
  delivery: Schema.NullOr(
    Schema.Struct({
      id: DeliveryId,
      status: Schema.Literals(["queued", "sending", "sent", "failed", "skipped"]),
    }),
  ),
  failure: Schema.NullOr(IssueCode), // why the run paused the schedule
});
export type RecurringRunView = typeof RecurringRunView.Type;

/** Owns Invoice Templates and their Recurring Schedules. */
export class Templates extends Context.Service<
  Templates,
  {
    readonly save: (
      caller: Caller,
      input: TemplateInput & {
        readonly id?: TemplateId | undefined;
        readonly expectedRevision?: number | undefined;
      },
      opts?: RequestOptions & { readonly create?: boolean },
    ) => Effect.Effect<TemplateView, Invalid | NotFound | Conflict | Unavailable | Forbidden>;
    readonly archive: (
      caller: Caller,
      id: TemplateId,
    ) => Effect.Effect<void, NotFound | Unavailable | Forbidden>;
    /** Attach, change, or detach (null) the Recurring Schedule. Durable once this returns. */
    readonly schedule: (
      caller: Caller,
      template: TemplateId,
      schedule: TemplateSchedule | null,
      expectedRevision: number,
    ) => Effect.Effect<TemplateView, Invalid | NotFound | Conflict | Unavailable | Forbidden>;
    /** Clears a failure pause; the next sweep issues due occurrences. */
    readonly resume: (
      caller: Caller,
      template: TemplateId,
    ) => Effect.Effect<TemplateView, NotFound | Conflict | Unavailable | Forbidden>;
    /** Manual use: delegates to Documents.createDraft or Documents.issue with template values as defaults. */
    readonly use: (
      caller: Caller,
      template: TemplateId,
      input?: { readonly as?: "draft" | "issued"; readonly patch?: DocumentPatch },
      opts?: RequestOptions,
    ) => Effect.Effect<DocumentView, CoreError>;
    /** Resolves the template and optional patch into a draft DocumentInput seed without persisting. */
    readonly previewUse: (
      caller: Caller,
      template: TemplateId,
      input?: { readonly patch?: DocumentPatch },
    ) => Effect.Effect<DocumentInput, NotFound | Conflict | Invalid | Unavailable | Forbidden>;
    readonly get: (
      caller: Caller,
      id: TemplateId,
    ) => Effect.Effect<TemplateView, NotFound | Unavailable | Forbidden>;
    readonly list: (
      caller: Caller,
    ) => Effect.Effect<ReadonlyArray<TemplateView>, Unavailable | Forbidden>;
    /** Run history of the template's Recurring Schedule, newest occurrence first. */
    readonly runs: (
      caller: Caller,
      template: TemplateId,
      page?: PageRequest,
    ) => Effect.Effect<Page<RecurringRunView>, Invalid | NotFound | Unavailable | Forbidden>;
  }
>()("@kvitbit/domain/modules/expenses/Templates") {}
