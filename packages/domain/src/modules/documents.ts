/** Documents module (core-ports section 4.4). Interface only. */
import type * as BigDecimal from "effect/BigDecimal";
import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type { Caller } from "../caller";
import { EmailTexts } from "../emailTexts";
import type { Conflict, CoreError, Forbidden, Invalid, NotFound, Unavailable } from "../errors";
import {
  BankAccountId,
  ContactId,
  DeliveryId,
  DocumentId,
  LineId,
  NumberingSeriesId,
  PriceListItemId,
  ScheduleId,
  WorkspaceId,
} from "../ids";
import type { RequestOptions } from "../ports";
import type { FileDownload } from "../shared";
import { StatutoryNote, VatBreakdown } from "../shared";
import type { Page, PageRequest, PdfTemplate } from "../vocabulary";
import {
  CurrencyCode,
  DeliveryPurpose,
  DocumentKind,
  DocumentSettlement,
  DocumentStatus,
  IsoDate,
  LineInput,
  Locale,
  Money,
  PaymentMethod,
  TaxRegime,
  VatTreatment,
} from "../vocabulary";
import type { AuditEntry } from "./audit";

/** Manual exchange rate, decision Q4: `quantity` units of the document currency = `rate` CZK. */
export const FxOverride = Schema.Struct({
  manual: Schema.Struct({ rate: Schema.BigDecimal, quantity: Schema.Int }),
});
export type FxOverride = typeof FxOverride.Type;

export const DueInput = Schema.Union([
  Schema.Struct({ on: IsoDate }),
  Schema.Struct({ inDays: Schema.Int }),
]);

export const DocumentInput = Schema.Struct({
  kind: Schema.Literals(["invoice", "proforma"]), // PTDs come from Payments; Credit Notes from correct/cancel
  contact: ContactId,
  lines: Schema.NonEmptyArray(LineInput),
  currency: Schema.optional(CurrencyCode), // default: Contact → Workspace (CZK)
  issuedOn: Schema.optional(IsoDate), // default: today (Prague)
  taxableSupplyOn: Schema.optional(IsoDate), // default: issuedOn; drives VAT rate and CNB fixing
  due: Schema.optional(DueInput), // default: Contact → Workspace
  language: Schema.optional(Locale), // default: Contact → Workspace
  series: Schema.optional(NumberingSeriesId), // default: Contact preferredSeriesByKind → Workspace default
  bankAccount: Schema.optional(BankAccountId), // default: Issuing Entity default for currency
  pricesIncludeVat: Schema.optional(Schema.Boolean), // default false; selects §37(b) top-down math
  variableSymbol: Schema.optional(Schema.String), // default: digits of the number
  orderNumber: Schema.optional(Schema.String),
  note: Schema.optional(Schema.String), // default: Contact → Workspace
  paymentMethod: Schema.optional(PaymentMethod), // default: Contact → Workspace
  fx: Schema.optional(FxOverride), // default: CNB fixing (rule D11); non-CZK only
  emailTexts: Schema.optional(EmailTexts), // default: Template → Contact → Workspace → built-in
});
export type DocumentInput = typeof DocumentInput.Type;

export const CreateDraftInput = Schema.Struct({
  ...DocumentInput.fields,
  id: Schema.optional(DocumentId),
});
export type CreateDraftInput = typeof CreateDraftInput.Type;

/** Historical document import input: preserves the source number without advancing a series counter. */
export const HistoricalDocumentInput = Schema.Struct({
  ...DocumentInput.fields,
  number: Schema.NonEmptyString,
  cancelled: Schema.optional(Schema.Boolean),
  cancellationReason: Schema.optional(Schema.String),
});
export type HistoricalDocumentInput = typeof HistoricalDocumentInput.Type;

/** Every DocumentInput field except kind, each optional, plus two edit-only fields. */
export const DocumentPatch = Schema.Struct({
  contact: Schema.optional(ContactId),
  lines: LineInput.pipe(Schema.NonEmptyArray, Schema.optional),
  currency: Schema.optional(CurrencyCode),
  issuedOn: Schema.optional(IsoDate),
  taxableSupplyOn: Schema.optional(IsoDate),
  due: Schema.optional(DueInput),
  language: Schema.optional(Locale),
  series: Schema.optional(NumberingSeriesId), // drafts only
  bankAccount: Schema.optional(BankAccountId),
  pricesIncludeVat: Schema.optional(Schema.Boolean),
  variableSymbol: Schema.optional(Schema.String),
  orderNumber: Schema.optional(Schema.String),
  note: Schema.optional(Schema.String),
  paymentMethod: Schema.optional(PaymentMethod),
  fx: FxOverride.pipe(Schema.NullOr, Schema.optional), // null returns to the CNB fixing (rule D11)
  emailTexts: EmailTexts.pipe(Schema.NullOr, Schema.optional), // null clears document-level override
  number: Schema.optional(Schema.String), // issued only; owner/admin; unique (rule D4)
  refreshParties: Schema.optional(Schema.Boolean), // re-snapshot Contact and Issuing Entity (rule D10)
});
export type DocumentPatch = typeof DocumentPatch.Type;

const NullableText = Schema.NullOr(Schema.String);

/** Postal address as printed (contacts' and the Issuing Entity's shape). */
export const DocumentAddress = Schema.Struct({
  street: NullableText,
  city: NullableText,
  postalCode: NullableText,
  /** ISO 3166-1 alpha-2. */
  country: Schema.String,
});
export type DocumentAddress = typeof DocumentAddress.Type;

/** Buyer particulars as printed (`DocumentView.contact`). Frozen at issue (rule D10). */
export const ContactSnapshot = Schema.Struct({
  contactId: ContactId,
  name: Schema.String,
  ico: NullableText,
  dic: NullableText,
  legalForm: NullableText,
  address: DocumentAddress,
  billingEmails: Schema.Array(Schema.String),
});
export type ContactSnapshot = typeof ContactSnapshot.Type;

export const IssuerBankAccount = Schema.Struct({
  id: BankAccountId,
  name: NullableText,
  currency: CurrencyCode,
  accountNumber: NullableText,
  iban: NullableText,
  bic: NullableText,
});
export type IssuerBankAccount = typeof IssuerBankAccount.Type;

/** Issuing Entity particulars, §435 register entry, bank account. Frozen at issue (rule D10). */
export const IssuerSnapshot = Schema.Struct({
  workspaceId: WorkspaceId,
  name: Schema.String,
  ico: NullableText,
  dic: NullableText,
  address: DocumentAddress,
  /** §435 commercial register line, verbatim. */
  registerEntry: NullableText,
  email: NullableText,
  phone: NullableText,
  web: NullableText,
  /** Tax Regime in force on the tax point. */
  regime: TaxRegime,
  /** The account payments go to; null when the Workspace has none in the document currency. */
  bankAccount: Schema.NullOr(IssuerBankAccount),
});
export type IssuerSnapshot = typeof IssuerSnapshot.Type;

/** A line with its resolved VatTreatment and rate %. */
export const LineView = Schema.Struct({
  id: LineId,
  item: Schema.NullOr(PriceListItemId),
  description: Schema.String,
  quantity: Schema.NullOr(Schema.BigDecimal),
  unit: Schema.NullOr(Schema.String),
  unitPrice: Schema.BigDecimal,
  treatment: VatTreatment,
  ratePercent: Schema.BigDecimal,
  /** quantity x unitPrice, full precision. */
  amount: Schema.BigDecimal,
  /** Final Invoice deduction line: the deducted Payment Tax Document (relation "deducts"). */
  deducts: Schema.NullOr(DocumentId),
  /** Frozen negative VAT of a deducted PTD bucket, so PDFs compute the exact gross advance deducted. */
  deductedVat: Schema.BigDecimal.pipe(Schema.NullOr, Schema.optional),
});
export type LineView = typeof LineView.Type;

/** List row: number or draft, contact, dates, total, badges (ui-port notes). */
export const DocumentSummary = Schema.Struct({
  id: DocumentId,
  kind: DocumentKind,
  number: Schema.NullOr(Schema.String),
  status: DocumentStatus,
  locked: Schema.Boolean,
  settlement: DocumentSettlement,
  overdue: Schema.Boolean,
  revision: Schema.Int,
  contact: Schema.Struct({ id: ContactId, name: Schema.String }),
  issuedOn: IsoDate,
  dueOn: IsoDate,
  total: Money,
});
export type DocumentSummary = typeof DocumentSummary.Type;

/**
 * List filter: kind, status, settlement, overdue, contact, period, text (ui-port 8.9). Flat so
 * HTTP can spread `.fields` into a query string; the period is `from`/`to` (implementer choice,
 * the spec names the filter but not its encoding). Paging (cursor, limit) is added by callers.
 */
export const DocumentQuery = Schema.Struct({
  kind: Schema.optional(DocumentKind),
  status: Schema.optional(DocumentStatus),
  settlement: Schema.optional(DocumentSettlement),
  overdue: Schema.optional(Schema.Boolean),
  contact: Schema.optional(ContactId),
  from: Schema.optional(IsoDate),
  to: Schema.optional(IsoDate),
  text: Schema.optional(Schema.String),
});
export type DocumentQuery = typeof DocumentQuery.Type;

export const DeliveryStatus = Schema.Literals(["queued", "sending", "sent", "failed", "skipped"]);
export type DeliveryStatus = typeof DeliveryStatus.Type;
export const DocumentRelation = Schema.Literals([
  "corrects",
  "corrected_by",
  "advance_of",
  "tax_document_for",
  "final_invoice_for",
  "deducts",
]);
export type DocumentRelation = typeof DocumentRelation.Type;

/**
 * Typed advance deduction carried on a Final Invoice (kind `"invoice"` with `advanceDeductions`,
 * rule D8 / §37a). Amounts are negative (deducted from the supply).
 */
export const AdvanceDeduction = Schema.Struct({
  documentId: DocumentId,
  treatment: VatTreatment,
  ratePercent: Schema.BigDecimal,
  base: Schema.BigDecimal,
  vat: Schema.BigDecimal,
  gross: Schema.BigDecimal,
  vatCzk: Schema.NullOr(Schema.BigDecimal),
});
export type AdvanceDeduction = typeof AdvanceDeduction.Type;

/**
 * Self-contained document content snapshot (editable terms, payment instructions, lines, totals,
 * parties, and optional Final Invoice `advanceDeductions`), excluding owner-only activity
 * (`share`, `deliveries`).
 */
export const DocumentSnapshot = Schema.Struct({
  id: DocumentId,
  kind: DocumentKind,
  number: Schema.NullOr(Schema.String), // null while draft
  status: DocumentStatus,
  locked: Schema.Boolean,
  settlement: DocumentSettlement, // derived at read
  overdue: Schema.Boolean, // derived at read
  revision: Schema.Int,
  taxDocument: Schema.Boolean, // true when the document is a VAT tax document
  pricesIncludeVat: Schema.optional(Schema.Boolean), // true when line prices and amounts include VAT
  language: Schema.optional(Locale),
  series: NumberingSeriesId.pipe(Schema.NullOr, Schema.optional),
  bankAccount: BankAccountId.pipe(Schema.NullOr, Schema.optional),
  variableSymbol: Schema.optional(Schema.String), // stored symbol; absent on a draft without one
  orderNumber: Schema.String.pipe(Schema.NullOr, Schema.optional),
  note: Schema.String.pipe(Schema.NullOr, Schema.optional),
  amountDue: Schema.optional(Money),
  advanceDeductions: AdvanceDeduction.pipe(Schema.Array, Schema.optional),
  contact: ContactSnapshot,
  issuer: IssuerSnapshot,
  dates: Schema.Struct({
    issuedOn: IsoDate,
    taxableSupplyOn: Schema.NullOr(IsoDate),
    dueOn: IsoDate,
  }),
  paymentMethod: PaymentMethod, // resolved Document → Contact → Workspace
  lines: Schema.Array(LineView),
  totals: VatBreakdown,
  fx: Schema.NullOr(
    Schema.Struct({
      rate: Schema.BigDecimal,
      quantity: Schema.Int,
      fixingDate: Schema.NullOr(IsoDate), // null for manual
      source: Schema.Literals(["cnb", "manual"]),
    }),
  ),
  statutoryNotes: Schema.Array(StatutoryNote),
  paymentQr: Schema.NullOr(
    Schema.Struct({ format: Schema.Literals(["spayd", "epc"]), payload: Schema.String }),
  ),
  related: Schema.Array(
    Schema.Struct({
      relation: DocumentRelation,
      id: DocumentId,
      kind: DocumentKind,
      number: Schema.String,
    }),
  ),
});
export type DocumentSnapshot = typeof DocumentSnapshot.Type;

/** Owner-facing document view: `DocumentSnapshot` plus owner-only `share` and `deliveries`. */
export const DocumentDetailView = Schema.Struct({
  ...DocumentSnapshot.fields,
  share: Schema.NullOr(
    Schema.Struct({
      url: Schema.String,
      views: Schema.Int,
      lastViewedAt: Schema.NullOr(Schema.String),
    }),
  ),
  deliveries: Schema.Array(
    Schema.Struct({
      id: DeliveryId,
      to: Schema.Array(Schema.String),
      purpose: DeliveryPurpose,
      status: DeliveryStatus,
      at: Schema.String,
    }),
  ),
});
export type DocumentDetailView = typeof DocumentDetailView.Type;

export { DocumentDetailView as DocumentView };

export interface CorrectionInput {
  readonly reason: string;
  readonly lines:
    | "full"
    | ReadonlyArray<{
        readonly line: LineId;
        readonly quantity?: BigDecimal.BigDecimal;
        readonly unitPrice?: BigDecimal.BigDecimal;
      }>;
  readonly correctedOn?: IsoDate;
}

export const RecurringOrigin = Schema.Struct({
  scheduleId: ScheduleId,
  occurrence: IsoDate,
});
export type RecurringOrigin = typeof RecurringOrigin.Type;

export interface SendOptions {
  readonly to?: ReadonlyArray<string>; // default: Contact invoicing email
  readonly language?: Locale;
  readonly reminders?: boolean; // default: effective reminder policy (rule D16); ignored for "reminder"
  readonly purpose?: DeliveryPurpose; // default "document"
  readonly subject?: string; // overrides resolved email subject template
  readonly body?: string; // overrides resolved email body template
}

export interface SendPreview {
  readonly purpose: DeliveryPurpose;
  readonly to: ReadonlyArray<string>;
  readonly language: Locale;
  readonly subject: string;
  readonly body?: string | null;
  readonly attachments: ReadonlyArray<{ readonly filename: string; readonly contentType: string }>;
  readonly armsReminders: boolean;
}

export class Documents extends Context.Service<
  Documents,
  {
    /** Live totals for an editor. Same code path as issue; nothing is stored or numbered. */
    readonly preview: (
      caller: Caller,
      input: DocumentInput,
    ) => Effect.Effect<DocumentDetailView, Invalid | NotFound | Unavailable | Forbidden>;
    readonly createDraft: (
      caller: Caller,
      input: CreateDraftInput,
      opts?: RequestOptions,
    ) => Effect.Effect<DocumentDetailView, Invalid | NotFound | Conflict | Unavailable | Forbidden>;
    /** Drafts only. Hard delete. */
    readonly discardDraft: (
      caller: Caller,
      id: DocumentId,
      expectedRevision: number,
    ) => Effect.Effect<void, NotFound | Conflict | Unavailable | Forbidden>;
    /** From an existing draft or straight from input. Assigns the number. */
    readonly issue: (
      caller: Caller,
      from:
        | { readonly draft: DocumentId; readonly expectedRevision: number }
        | { readonly input: DocumentInput; readonly importNumber?: string },
      opts?: RequestOptions & {
        readonly send?: SendOptions;
        readonly origin?: RecurringOrigin;
      },
    ) => Effect.Effect<DocumentDetailView, CoreError>;
    /** Import a historical document preserving its source number without advancing any series counter (`import.run`). */
    readonly importHistorical: (
      caller: Caller,
      input: HistoricalDocumentInput,
      opts?: RequestOptions,
    ) => Effect.Effect<DocumentDetailView, CoreError>;
    /** Drafts and unlocked issued documents. Issued edits are audited field by field. */
    readonly edit: (
      caller: Caller,
      id: DocumentId,
      patch: DocumentPatch,
      expectedRevision: number,
    ) => Effect.Effect<DocumentDetailView, CoreError>;
    readonly lock: (
      caller: Caller,
      id: DocumentId,
    ) => Effect.Effect<DocumentDetailView, NotFound | Conflict | Unavailable | Forbidden>;
    readonly unlock: (
      caller: Caller,
      id: DocumentId,
      reason: string,
    ) => Effect.Effect<DocumentDetailView, NotFound | Conflict | Invalid | Unavailable | Forbidden>;
    /** Void an issued document without deleting it (rule D6). */
    readonly cancel: (
      caller: Caller,
      id: DocumentId,
      input: { readonly reason: string; readonly on?: IsoDate },
      opts?: RequestOptions,
    ) => Effect.Effect<
      { readonly document: DocumentDetailView; readonly creditNote: DocumentDetailView | null },
      CoreError
    >;
    /** Credit Note against an issued Invoice or Payment Tax Document. */
    readonly correct: (
      caller: Caller,
      id: DocumentId,
      input: CorrectionInput,
      opts?: RequestOptions,
    ) => Effect.Effect<DocumentDetailView, CoreError>;
    /** The Final Invoice for a paid Proforma, deducting the advance (§37a). Explicit; once per Proforma. */
    readonly issueFinalInvoice: (
      caller: Caller,
      proforma: DocumentId,
      input?: { readonly patch?: DocumentPatch },
      opts?: RequestOptions,
    ) => Effect.Effect<DocumentDetailView, CoreError>;
    /**
     * Queue email delivery. Never fails on provider outage. purpose "document" arms payment
     * reminders unless disabled; purpose "reminder" sends one manual reminder and never re-arms
     * the schedule (rule D14).
     */
    readonly send: (
      caller: Caller,
      id: DocumentId,
      input?: SendOptions,
      opts?: RequestOptions,
    ) => Effect.Effect<
      { readonly deliveryId: DeliveryId; readonly status: "queued" },
      NotFound | Conflict | Invalid | Unavailable | Forbidden
    >;

    // Dry runs for MCP two-step confirmation (rule D15). Nothing is stored.
    /** Recipients, language, subject and attachments that send(id, input) would use now. */
    readonly previewSend: (
      caller: Caller,
      id: DocumentId,
      input?: SendOptions,
    ) => Effect.Effect<SendPreview, NotFound | Conflict | Invalid | Unavailable | Forbidden>;
    /** The Final Invoice issueFinalInvoice would produce, with deductions, unnumbered. */
    readonly previewFinalInvoice: (
      caller: Caller,
      proforma: DocumentId,
      input?: { readonly patch?: DocumentPatch },
    ) => Effect.Effect<DocumentDetailView, CoreError>;
    /** The Credit Note correct(id, input) would produce, unnumbered. */
    readonly previewCorrection: (
      caller: Caller,
      id: DocumentId,
      input: CorrectionInput,
    ) => Effect.Effect<DocumentDetailView, CoreError>;

    readonly pdf: (
      caller: Caller,
      id: DocumentId,
      opts?: { readonly template?: PdfTemplate; readonly language?: Locale },
    ) => Effect.Effect<FileDownload, NotFound | Unavailable | Forbidden>;
    readonly get: (
      caller: Caller,
      id: DocumentId,
    ) => Effect.Effect<DocumentDetailView, NotFound | Unavailable | Forbidden>;
    /** Filter plus paging (cursor, limit 1 to 100, default 50). */
    readonly list: (
      caller: Caller,
      q: DocumentQuery & PageRequest,
    ) => Effect.Effect<Page<DocumentSummary>, Invalid | Unavailable | Forbidden>;
    readonly history: (
      caller: Caller,
      id: DocumentId,
    ) => Effect.Effect<ReadonlyArray<AuditEntry>, NotFound | Unavailable | Forbidden>;
  }
>()("@kvitbit/domain/modules/documents") {}
