/**
 * Outbound workspace webhook bodies (ADR-0011): one event schema per Alert topic, discriminated
 * by `topic`, plus the `webhook.test` body. Core encodes every delivery with these schemas;
 * `@kvitbit/api-contract` publishes them as JSON Schema and renders the webhooks guide from
 * their field annotations, so a description here is public documentation.
 */
import * as Arr from "effect/Array";
import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import * as Struct from "effect/Struct";
import type { Caller } from "../caller";
import type { Forbidden, Invalid, NotFound, Unavailable } from "../errors";
import type { WebhookId } from "../ids";
import {
  AlertSeverity,
  type AlertTopic,
  ApiKeyCreatedV1,
  BankMailFeedFailedV1,
  BankPaymentMatchedV1,
  BankPaymentUnmatchedV1,
  CarddavServerDamagedV1,
  CarddavServerUnstableV1,
  ContactCreatedV1,
  ContactUpdatedV1,
  DocumentCancelledV1,
  DocumentDeliveryFailedV1,
  DocumentIssuedV1,
  DocumentPaidV1,
  ExpenseCreatedV1,
  ExpenseDeletedV1,
  ExportFailedV1,
  MemberJoinedV1,
  PaymentRecordedV1,
  PaymentRemovedV1,
  RecurringFailedV1,
} from "./notifications";

const eventId = Schema.String.annotate({
  description:
    "Event id. Every attempt and every subscribed webhook get the same id, also sent in `x-kvitbit-event-id`: deduplicate on it.",
});
const workspaceId = Schema.String.annotate({ description: "The workspace the event belongs to." });
const createdAt = Schema.String.annotate({
  description: "When the event happened, an ISO 8601 UTC timestamp.",
});

const WebhookResource = Schema.NullOr(
  Schema.Struct({
    type: Schema.String.annotate({ description: "Kind of record, for example `Document`." }),
    id: Schema.NullOr(Schema.String).annotate({ description: "The record's id." }),
  }),
).annotate({ description: "The record the event is about, or `null` when it names none." });

const severity = AlertSeverity.annotate({
  description: "How urgent the event is for the workspace.",
});

/** Operational and security topic params with public field descriptions. */
const OPERATIONAL_TOPIC_PARAMS = {
  "document.delivery_failed": DocumentDeliveryFailedV1.mapFields(
    Struct.evolve({
      documentId: (s) => s.annotate({ description: "The document that could not be sent." }),
      deliveryId: (s) => s.annotate({ description: "The failed delivery of that document." }),
      documentNumber: (s) =>
        s.annotate({ description: "The document's number, or `null` when it has none." }),
      reason: (s) =>
        s.annotate({
          description: "Failure reason reported by the mail provider, or `null` when unknown.",
        }),
    }),
  ),
  "recurring.failed": RecurringFailedV1.mapFields(
    Struct.evolve({
      scheduleId: (s) => s.annotate({ description: "The recurring schedule." }),
      occurrence: (s) => s.annotate({ description: "The occurrence that could not be issued." }),
      reason: (s) => s.annotate({ description: "Failure reason, or `null` when unknown." }),
    }),
  ),
  "export.failed": ExportFailedV1.mapFields(
    Struct.evolve({ exportId: (s) => s.annotate({ description: "The data export that failed." }) }),
  ),
  "member.joined": MemberJoinedV1.mapFields(
    Struct.evolve({
      userId: (s) => s.annotate({ description: "The user who joined." }),
      role: (s) => s.annotate({ description: "Their workspace role." }),
    }),
  ),
  "workspace.api_key_created": ApiKeyCreatedV1.mapFields(
    Struct.evolve({
      apiKeyId: (s) => s.annotate({ description: "The new API key's id." }),
      name: (s) => s.annotate({ description: "The key's name." }),
    }),
  ),
  "carddav.server_unstable": CarddavServerUnstableV1.mapFields(
    Struct.evolve({
      serverId: (s) => s.annotate({ description: "The connected CardDAV address book." }),
      serverName: (s) => s.annotate({ description: "Its display name." }),
      consecutiveFailures: (s) => s.annotate({ description: "Failed sync runs in a row." }),
      reason: (s) => s.annotate({ description: "Failure code of the latest run." }),
    }),
  ),
  "carddav.server_damaged": CarddavServerDamagedV1.mapFields(
    Struct.evolve({
      serverId: (s) => s.annotate({ description: "The connected CardDAV address book." }),
      serverName: (s) => s.annotate({ description: "Its display name." }),
      pausedScheduleCount: (s) =>
        s.annotate({ description: "Sync schedules paused until the server is fixed." }),
      reason: (s) => s.annotate({ description: "Failure code of the latest run." }),
    }),
  ),
  "bank_payment.matched": BankPaymentMatchedV1.mapFields(
    Struct.evolve({
      movementId: (s) => s.annotate({ description: "The matched Bank Movement id." }),
      bankAccountId: (s) => s.annotate({ description: "The receiving Bank Account id." }),
      targetKind: (s) =>
        s.annotate({ description: "Whether the payment settled a document or an expense." }),
      targetId: (s) => s.annotate({ description: "The settled document or expense id." }),
      targetLabel: (s) =>
        s.annotate({ description: "Human-readable document or expense number, if available." }),
      amount: (s) => s.annotate({ description: "Matched payment amount as a decimal string." }),
      currency: (s) => s.annotate({ description: "ISO 4217 currency code." }),
    }),
  ),
  "bank_payment.unmatched": BankPaymentUnmatchedV1.mapFields(
    Struct.evolve({
      bankAccountId: (s) =>
        s.annotate({ description: "The Bank Account whose feed received mail." }),
      movementId: (s) =>
        s.annotate({
          description: "The Bank Movement id awaiting review, or `null` on auth/parse failure.",
        }),
      inboundLogId: (s) =>
        s.annotate({ description: "The 14-day inbound log entry id, if recorded." }),
      reason: (s) => s.annotate({ description: "Why automatic matching did not complete." }),
      amount: (s) => s.annotate({ description: "Movement amount as a decimal string, if parsed." }),
      currency: (s) => s.annotate({ description: "ISO 4217 currency code, if parsed." }),
      variableSymbol: (s) => s.annotate({ description: "Parsed variable symbol, if present." }),
    }),
  ),
  "bank_mail_feed.failed": BankMailFeedFailedV1.mapFields(
    Struct.evolve({
      bankAccountId: (s) =>
        s.annotate({ description: "The Bank Account whose Bank Mail Feed received the email." }),
      inboundLogId: (s) =>
        s.annotate({ description: "The 14-day inbound log entry id, if recorded." }),
      reason: (s) =>
        s.annotate({
          description: "Why the inbound bank email failed (`auth_rejected` or `unparseable`).",
        }),
    }),
  ),
} as const;

/** Document and payment business topic params (ADR-0016). */
const DOCUMENT_PAYMENT_TOPIC_PARAMS = {
  "document.issued": DocumentIssuedV1.mapFields(
    Struct.evolve({
      documentId: (s) => s.annotate({ description: "The issued document's id." }),
      kind: (s) =>
        s.annotate({
          description: "Document kind, such as `invoice`, `proforma`, or `credit_note`.",
        }),
      documentNumber: (s) => s.annotate({ description: "The assigned document number." }),
      currency: (s) => s.annotate({ description: "ISO 4217 currency code of the document." }),
      grossAmount: (s) =>
        s.annotate({ description: "Total gross amount formatted as a decimal string." }),
      contactName: (s) =>
        s.annotate({ description: "Buyer display name, or `null` when unavailable." }),
    }),
  ),
  "document.cancelled": DocumentCancelledV1.mapFields(
    Struct.evolve({
      documentId: (s) => s.annotate({ description: "The cancelled document's id." }),
      kind: (s) => s.annotate({ description: "The document's kind." }),
      documentNumber: (s) =>
        s.annotate({ description: "The document's number, or `null` when it had none." }),
      creditNoteId: (s) =>
        s.annotate({
          description:
            "The full credit note id created to cancel a tax document, or `null` for non-tax cancellations.",
        }),
    }),
  ),
  "document.paid": DocumentPaidV1.mapFields(
    Struct.evolve({
      documentId: (s) => s.annotate({ description: "The settled document's id." }),
      kind: (s) => s.annotate({ description: "The document's kind." }),
      documentNumber: (s) =>
        s.annotate({ description: "The document's number, or `null` when it has none." }),
      currency: (s) => s.annotate({ description: "ISO 4217 currency code of the document." }),
      grossAmount: (s) =>
        s.annotate({ description: "Total gross amount formatted as a decimal string." }),
      paidAmount: (s) =>
        s.annotate({ description: "Total paid amount formatted as a decimal string." }),
      settlement: (s) =>
        s.annotate({ description: "Resulting settlement state (`paid` or `overpaid`)." }),
    }),
  ),
  "payment.recorded": PaymentRecordedV1.mapFields(
    Struct.evolve({
      paymentId: (s) => s.annotate({ description: "The recorded payment's id." }),
      targetKind: (s) =>
        s.annotate({
          description: "Whether the payment was recorded on a `document` or `expense`.",
        }),
      targetId: (s) => s.annotate({ description: "The target document or expense id." }),
      documentNumber: (s) =>
        s.annotate({
          description:
            "The target document's number, or `null` for expenses or unnumbered records.",
        }),
      currency: (s) => s.annotate({ description: "ISO 4217 currency code of the payment." }),
      amount: (s) => s.annotate({ description: "Payment amount formatted as a decimal string." }),
      method: (s) => s.annotate({ description: "Payment method, such as `bank_transfer`." }),
    }),
  ),
  "payment.removed": PaymentRemovedV1.mapFields(
    Struct.evolve({
      paymentId: (s) => s.annotate({ description: "The removed payment's id." }),
      targetKind: (s) =>
        s.annotate({ description: "Whether the payment belonged to a `document` or `expense`." }),
      targetId: (s) => s.annotate({ description: "The target document or expense id." }),
      documentNumber: (s) =>
        s.annotate({
          description:
            "The target document's number, or `null` for expenses or unnumbered records.",
        }),
      currency: (s) => s.annotate({ description: "ISO 4217 currency code of the payment." }),
      amount: (s) => s.annotate({ description: "Removed payment amount as a decimal string." }),
    }),
  ),
} as const;

/** Expense and contact business topic params (ADR-0016). */
const EXPENSE_CONTACT_TOPIC_PARAMS = {
  "expense.created": ExpenseCreatedV1.mapFields(
    Struct.evolve({
      expenseId: (s) => s.annotate({ description: "The recorded expense's id." }),
      description: (s) =>
        s.annotate({ description: "Expense description, or `null` if not yet entered." }),
      currency: (s) =>
        s.annotate({ description: "ISO 4217 currency code, or `null` when incomplete." }),
      amount: (s) =>
        s.annotate({
          description: "Expense amount formatted as a decimal string, or `null` when incomplete.",
        }),
      supplierName: (s) =>
        s.annotate({ description: "Supplier display name, or `null` when unset." }),
    }),
  ),
  "expense.deleted": ExpenseDeletedV1.mapFields(
    Struct.evolve({
      expenseId: (s) => s.annotate({ description: "The deleted expense's id." }),
      description: (s) =>
        s.annotate({ description: "Expense description, or `null` if it had none." }),
      currency: (s) => s.annotate({ description: "ISO 4217 currency code, or `null` when unset." }),
      amount: (s) =>
        s.annotate({
          description: "Expense amount formatted as a decimal string, or `null` when unset.",
        }),
    }),
  ),
  "contact.created": ContactCreatedV1.mapFields(
    Struct.evolve({
      contactId: (s) => s.annotate({ description: "The new contact's id." }),
      name: (s) => s.annotate({ description: "The contact's display name." }),
      ico: (s) => s.annotate({ description: "Company registration number (IČO), or `null`." }),
    }),
  ),
  "contact.updated": ContactUpdatedV1.mapFields(
    Struct.evolve({
      contactId: (s) => s.annotate({ description: "The updated contact's id." }),
      name: (s) => s.annotate({ description: "The contact's current display name." }),
      ico: (s) => s.annotate({ description: "Company registration number (IČO), or `null`." }),
    }),
  ),
} as const;

/** Each topic's params with public field descriptions; `evolve` keys are the domain fields. */
const TOPIC_PARAMS = {
  ...OPERATIONAL_TOPIC_PARAMS,
  ...DOCUMENT_PAYMENT_TOPIC_PARAMS,
  ...EXPENSE_CONTACT_TOPIC_PARAMS,
} as const;

/** When each topic is sent; the event schema's description. */
const TOPIC_DESCRIPTIONS = {
  "document.delivery_failed": "Emailing a document to its recipient failed.",
  "recurring.failed": "A recurring schedule could not issue a document.",
  "export.failed": "A data export failed.",
  "member.joined": "A user joined the workspace.",
  "workspace.api_key_created": "Someone created an API key in the workspace.",
  "carddav.server_unstable": "Syncing a connected CardDAV address book keeps failing.",
  "carddav.server_damaged":
    "A connected CardDAV address book has failed long enough that its sync schedules are paused.",
  "bank_payment.matched": "A Bank Movement was automatically matched and recorded as a Payment.",
  "bank_payment.unmatched": "A Bank Movement requires manual review.",
  "bank_mail_feed.failed": "An inbound bank email failed authentication or could not be parsed.",
  "document.issued": "A document was issued in the workspace.",
  "document.cancelled": "An issued document was cancelled.",
  "document.paid": "A document transitioned into a paid or overpaid settlement state.",
  "payment.recorded": "A payment was recorded against a document or expense.",
  "payment.removed": "A recorded payment was removed from a document or expense.",
  "expense.created": "An expense was recorded in the workspace.",
  "expense.deleted": "An expense was deleted from the workspace.",
  "contact.created": "A contact was created in the workspace.",
  "contact.updated": "An existing contact was updated in the workspace.",
} as const satisfies { readonly [T in AlertTopic]: string };

const WORD_SEPARATOR = /[._]/;

const pascal = (topic: string): string =>
  Arr.join(Arr.map(Str.split(topic, WORD_SEPARATOR), Str.capitalize), "");

const eventOf = <T extends AlertTopic, P extends Schema.Top>(topic: T, params: P) =>
  Schema.Struct({
    eventId,
    workspaceId,
    topic: Schema.Literal(topic).annotate({ description: "The event topic." }),
    severity,
    params: params.annotate({
      identifier: `${pascal(topic)}ParamsV1`,
      title: `${topic} params, version 1`,
      description: "Topic data. `params.version` changes when a field changes meaning.",
    }),
    resource: WebhookResource,
    createdAt,
  }).annotate({
    identifier: `${pascal(topic)}Event`,
    title: `${topic} event`,
    description: TOPIC_DESCRIPTIONS[topic],
  });

/** One event schema per topic. */
export const WEBHOOK_TOPIC_EVENTS = {
  "document.delivery_failed": eventOf(
    "document.delivery_failed",
    TOPIC_PARAMS["document.delivery_failed"],
  ),
  "recurring.failed": eventOf("recurring.failed", TOPIC_PARAMS["recurring.failed"]),
  "export.failed": eventOf("export.failed", TOPIC_PARAMS["export.failed"]),
  "member.joined": eventOf("member.joined", TOPIC_PARAMS["member.joined"]),
  "workspace.api_key_created": eventOf(
    "workspace.api_key_created",
    TOPIC_PARAMS["workspace.api_key_created"],
  ),
  "carddav.server_unstable": eventOf(
    "carddav.server_unstable",
    TOPIC_PARAMS["carddav.server_unstable"],
  ),
  "carddav.server_damaged": eventOf(
    "carddav.server_damaged",
    TOPIC_PARAMS["carddav.server_damaged"],
  ),
  "bank_payment.matched": eventOf("bank_payment.matched", TOPIC_PARAMS["bank_payment.matched"]),
  "bank_payment.unmatched": eventOf(
    "bank_payment.unmatched",
    TOPIC_PARAMS["bank_payment.unmatched"],
  ),
  "bank_mail_feed.failed": eventOf("bank_mail_feed.failed", TOPIC_PARAMS["bank_mail_feed.failed"]),
  "document.issued": eventOf("document.issued", TOPIC_PARAMS["document.issued"]),
  "document.cancelled": eventOf("document.cancelled", TOPIC_PARAMS["document.cancelled"]),
  "document.paid": eventOf("document.paid", TOPIC_PARAMS["document.paid"]),
  "payment.recorded": eventOf("payment.recorded", TOPIC_PARAMS["payment.recorded"]),
  "payment.removed": eventOf("payment.removed", TOPIC_PARAMS["payment.removed"]),
  "expense.created": eventOf("expense.created", TOPIC_PARAMS["expense.created"]),
  "expense.deleted": eventOf("expense.deleted", TOPIC_PARAMS["expense.deleted"]),
  "contact.created": eventOf("contact.created", TOPIC_PARAMS["contact.created"]),
  "contact.updated": eventOf("contact.updated", TOPIC_PARAMS["contact.updated"]),
} as const satisfies { readonly [T in AlertTopic]: Schema.Top };

/** A workspace event delivery, discriminated by `topic`. */
export const WebhookEvent = Schema.Union([
  WEBHOOK_TOPIC_EVENTS["document.delivery_failed"],
  WEBHOOK_TOPIC_EVENTS["recurring.failed"],
  WEBHOOK_TOPIC_EVENTS["export.failed"],
  WEBHOOK_TOPIC_EVENTS["member.joined"],
  WEBHOOK_TOPIC_EVENTS["workspace.api_key_created"],
  WEBHOOK_TOPIC_EVENTS["carddav.server_unstable"],
  WEBHOOK_TOPIC_EVENTS["carddav.server_damaged"],
  WEBHOOK_TOPIC_EVENTS["bank_payment.matched"],
  WEBHOOK_TOPIC_EVENTS["bank_payment.unmatched"],
  WEBHOOK_TOPIC_EVENTS["bank_mail_feed.failed"],
  WEBHOOK_TOPIC_EVENTS["document.issued"],
  WEBHOOK_TOPIC_EVENTS["document.cancelled"],
  WEBHOOK_TOPIC_EVENTS["document.paid"],
  WEBHOOK_TOPIC_EVENTS["payment.recorded"],
  WEBHOOK_TOPIC_EVENTS["payment.removed"],
  WEBHOOK_TOPIC_EVENTS["expense.created"],
  WEBHOOK_TOPIC_EVENTS["expense.deleted"],
  WEBHOOK_TOPIC_EVENTS["contact.created"],
  WEBHOOK_TOPIC_EVENTS["contact.updated"],
]).annotate({ identifier: "WebhookEvent", title: "Workspace event" });
export type WebhookEvent = typeof WebhookEvent.Type;

export const WEBHOOK_TEST_TOPIC = "webhook.test";

/** The body of a test delivery: no severity, params or resource. */
export const WebhookTestEvent = Schema.Struct({
  eventId,
  workspaceId,
  topic: Schema.Literal(WEBHOOK_TEST_TOPIC).annotate({ description: "Always `webhook.test`." }),
  createdAt,
}).annotate({ identifier: "WebhookTestEvent", title: "Test event" });
export type WebhookTestEvent = typeof WebhookTestEvent.Type;

/** Any request body Kvitbit POSTs to a webhook. */
export const WebhookPayload = Schema.Union([WebhookEvent, WebhookTestEvent]).annotate({
  identifier: "WebhookPayload",
  title: "Kvitbit webhook payload",
});

export interface WebhookView {
  readonly id: WebhookId;
  readonly name: string;
  readonly url: string;
  readonly topics: ReadonlyArray<AlertTopic>;
  readonly enabled: boolean;
  readonly lastDeliveredAt: string | null;
  readonly lastError: string | null;
  readonly createdAt: string;
}

export interface WebhookCreateInput {
  readonly name: string;
  readonly url: string;
  readonly topics: ReadonlyArray<AlertTopic>;
}

export interface WebhookPatchInput {
  readonly name?: string | undefined;
  readonly url?: string | undefined;
  readonly topics?: ReadonlyArray<AlertTopic> | undefined;
  readonly enabled?: boolean | undefined;
}

export interface WebhookTestResult {
  readonly delivered: boolean;
  readonly status: number | null;
  readonly error: string | null;
}

type WebhookFail = Unavailable | Forbidden;

/**
 * `Webhooks` (ADR-0011): Workspace webhook configuration. Owners and admins only; every
 * create, update, delete and test writes an AuditEntry without the secret. The secret is
 * generated in core, stored encrypted and returned only by `create`.
 */
export class Webhooks extends Context.Service<
  Webhooks,
  {
    readonly list: (caller: Caller) => Effect.Effect<ReadonlyArray<WebhookView>, WebhookFail>;
    readonly create: (
      caller: Caller,
      input: WebhookCreateInput,
    ) => Effect.Effect<
      { readonly webhook: WebhookView; readonly secret: string },
      Invalid | WebhookFail
    >;
    readonly update: (
      caller: Caller,
      id: WebhookId,
      patch: WebhookPatchInput,
    ) => Effect.Effect<WebhookView, Invalid | NotFound | WebhookFail>;
    readonly remove: (caller: Caller, id: WebhookId) => Effect.Effect<void, NotFound | WebhookFail>;
    readonly test: (
      caller: Caller,
      id: WebhookId,
    ) => Effect.Effect<WebhookTestResult, NotFound | WebhookFail>;
  }
>()("@kvitbit/domain/modules/webhooks") {}
