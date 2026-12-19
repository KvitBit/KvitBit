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
import type { AttachmentId } from "../ids";
import { ContactId, DeliveryId, DocumentId, ExpenseId, TemplateId } from "../ids";
import type { RequestOptions } from "../ports";
import type { FileDownload, ScheduleRule } from "../shared";
import { OpenStruct } from "../shared";
import type { Page } from "../vocabulary";
import { IsoDate, PageRequest } from "../vocabulary";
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

/** Supplier, dates, VAT breakdown, category, tags; `status?: ExpenseStatus` (default "complete"). */
export const ExpenseInput = OpenStruct({
  id: Schema.optional(ExpenseId),
  status: Schema.optional(ExpenseStatus), // default "complete"
});
export type ExpenseInput = typeof ExpenseInput.Type;
/** `status?: ExpenseStatus`; "complete" runs the full validation. */
export const ExpensePatch = OpenStruct({
  status: Schema.optional(ExpenseStatus),
});
export type ExpensePatch = typeof ExpensePatch.Type;
/** Carries `status: ExpenseStatus`. */
export const ExpenseView = OpenStruct({
  status: ExpenseStatus,
  revision: Schema.Int, // edit and remove take expectedRevision (rule C2)
});
export type ExpenseView = typeof ExpenseView.Type;
/** Carries `status: ExpenseStatus` and `supplierContactId: ContactId | null`. */
export const ExpenseSummary = OpenStruct({
  status: ExpenseStatus,
  supplierContactId: Schema.NullOr(ContactId),
});
export type ExpenseSummary = typeof ExpenseSummary.Type;
/** `incomplete?: boolean`, `supplierContactId?: ContactId`, plus cursor and limit (PageRequest). */
export const ExpenseQuery = OpenStruct({
  incomplete: Schema.optional(Schema.Boolean), // true lists only incomplete Expenses
  supplierContactId: Schema.optional(ContactId),
  ...PageRequest.fields,
});
export type ExpenseQuery = typeof ExpenseQuery.Type;
export const AttachmentView = Schema.Unknown.pipe(Schema.brand("AttachmentView"));
export type AttachmentView = typeof AttachmentView.Type;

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
/** Partly specified: revision and schedule.pausedReason (open). */
export const TemplateView = OpenStruct({
  revision: Schema.Int, // save (existing) and schedule take expectedRevision (rule C2)
  /** The Recurring Schedule, null when none is attached. Other schedule fields are open. */
  schedule: Schema.NullOr(
    OpenStruct({
      pausedReason: Schema.NullOr(IssueCode), // set when a failed occurrence paused the schedule
    }),
  ),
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
