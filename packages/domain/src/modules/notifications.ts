/**
 * Member Alerts (ADR-0009): topics, severities, channels and the versioned `params_json`
 * payloads. The literal lists mirror the `alert_severity`, `alert_event_status` and
 * `notification_channel` and `push_platform` enums of packages/db (domain-parity test).
 */
import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type { Invalid, NotFound, Unavailable } from "../errors";
import type { PushDeviceId, UserId } from "../ids";
import type { Locale } from "../vocabulary";

export const AlertSeverity = Schema.Literals(["info", "warning", "critical"]);
export type AlertSeverity = typeof AlertSeverity.Type;

export const AlertEventStatus = Schema.Literals(["pending", "fanning_out", "fanned_out", "failed"]);
export type AlertEventStatus = typeof AlertEventStatus.Type;

/** Personal recipient channels: in-app, email, push, and personal webhooks (ADR-0016). */
export const PersonalChannel = Schema.Literals(["in_app", "email", "push", "webhook"]);
export type PersonalChannel = typeof PersonalChannel.Type;

export const NotificationChannel = Schema.Literals(["in_app", "email", "push", "webhook"]);
export type NotificationChannel = typeof NotificationChannel.Type;

/**
 * Notification delivery rows share the `delivery_status` enum with document deliveries and
 * add `deferred` (quiet hours, ADR-0011): parked with `deliver_after`, invisible to OutboxReconcile.
 */
export const NotificationDeliveryStatus = Schema.Literals([
  "queued",
  "sending",
  "sent",
  "failed",
  "skipped",
  "deferred",
]);
export type NotificationDeliveryStatus = typeof NotificationDeliveryStatus.Type;

/** ADR-0011 email cadence; mirrors the `digest_mode` enum. Only email honours non-instant modes. */
export const DigestMode = Schema.Literals(["instant", "daily", "weekly", "off"]);
export type DigestMode = typeof DigestMode.Type;

/** ADR-0010 push transports; mirrors the `push_platform` enum. */
export const PushPlatform = Schema.Literals(["android_fcm", "ios_apns", "web_push"]);
export type PushPlatform = typeof PushPlatform.Type;

/** Topics; add one with a policy row in core and a params schema below. */
export const AlertTopic = Schema.Literals([
  "document.delivery_failed",
  "recurring.failed",
  "export.failed",
  "member.joined",
  "workspace.api_key_created",
  "carddav.server_unstable",
  "carddav.server_damaged",
  "bank_payment.matched",
  "bank_payment.unmatched",
  "bank_mail_feed.failed",
  "document.issued",
  "document.cancelled",
  "document.paid",
  "payment.recorded",
  "payment.removed",
  "expense.created",
  "expense.deleted",
  "contact.created",
  "contact.updated",
]);
export type AlertTopic = typeof AlertTopic.Type;

/**
 * Whether a topic is enabled by default for personal channels when no preference row exists
 * (ADR-0016): operational/security topics default on, the nine business topics opt in.
 */
export const TOPIC_DEFAULT_ENABLED: Readonly<Record<AlertTopic, boolean>> = {
  "document.delivery_failed": true,
  "recurring.failed": true,
  "export.failed": true,
  "member.joined": true,
  "workspace.api_key_created": true,
  "carddav.server_unstable": true,
  "carddav.server_damaged": true,
  "bank_payment.matched": true,
  "bank_payment.unmatched": true,
  "bank_mail_feed.failed": true,
  "document.issued": false,
  "document.cancelled": false,
  "document.paid": false,
  "payment.recorded": false,
  "payment.removed": false,
  "expense.created": false,
  "expense.deleted": false,
  "contact.created": false,
  "contact.updated": false,
};

export const topicDefaultEnabled = (topic: AlertTopic): boolean => TOPIC_DEFAULT_ENABLED[topic];

const v1 = <const T extends AlertTopic, F extends Schema.Struct.Fields>(topic: T, fields: F) =>
  Schema.Struct({ topic: Schema.Literal(topic), version: Schema.Literal(1), ...fields });

export const DocumentDeliveryFailedV1 = v1("document.delivery_failed", {
  documentId: Schema.String,
  deliveryId: Schema.String,
  documentNumber: Schema.NullOr(Schema.String),
  reason: Schema.NullOr(Schema.String),
});
export const RecurringFailedV1 = v1("recurring.failed", {
  scheduleId: Schema.String,
  occurrence: Schema.String,
  reason: Schema.NullOr(Schema.String),
});
export const ExportFailedV1 = v1("export.failed", { exportId: Schema.String });
export const MemberJoinedV1 = v1("member.joined", {
  userId: Schema.String,
  role: Schema.String,
});
export const ApiKeyCreatedV1 = v1("workspace.api_key_created", {
  apiKeyId: Schema.String,
  name: Schema.String,
});

/** `serverId` is the BYO address book id (design carddav §5.1); `reason` is a failure code. */
export const CarddavServerUnstableV1 = v1("carddav.server_unstable", {
  serverId: Schema.String,
  serverName: Schema.String,
  consecutiveFailures: Schema.Int,
  reason: Schema.String,
});
export const CarddavServerDamagedV1 = v1("carddav.server_damaged", {
  serverId: Schema.String,
  serverName: Schema.String,
  pausedScheduleCount: Schema.Int,
  reason: Schema.String,
});
export const BankPaymentMatchedV1 = v1("bank_payment.matched", {
  movementId: Schema.String,
  bankAccountId: Schema.String,
  targetKind: Schema.Literals(["document", "expense"]),
  targetId: Schema.String,
  targetLabel: Schema.NullOr(Schema.String),
  amount: Schema.String,
  currency: Schema.String,
});
export const BankPaymentUnmatchedV1 = v1("bank_payment.unmatched", {
  bankAccountId: Schema.String,
  movementId: Schema.NullOr(Schema.String),
  inboundLogId: Schema.NullOr(Schema.String),
  reason: Schema.String,
  amount: Schema.NullOr(Schema.String),
  currency: Schema.NullOr(Schema.String),
  variableSymbol: Schema.NullOr(Schema.String),
});
export const BankMailFeedFailedV1 = v1("bank_mail_feed.failed", {
  bankAccountId: Schema.String,
  inboundLogId: Schema.NullOr(Schema.String),
  reason: Schema.Literals(["auth_rejected", "unparseable"]),
});

export const DocumentIssuedV1 = v1("document.issued", {
  documentId: Schema.String,
  kind: Schema.String,
  documentNumber: Schema.String,
  currency: Schema.String,
  grossAmount: Schema.String,
  contactName: Schema.NullOr(Schema.String),
});
export const DocumentCancelledV1 = v1("document.cancelled", {
  documentId: Schema.String,
  kind: Schema.String,
  documentNumber: Schema.NullOr(Schema.String),
  creditNoteId: Schema.NullOr(Schema.String),
});
export const DocumentPaidV1 = v1("document.paid", {
  documentId: Schema.String,
  kind: Schema.String,
  documentNumber: Schema.NullOr(Schema.String),
  currency: Schema.String,
  grossAmount: Schema.String,
  paidAmount: Schema.String,
  settlement: Schema.String,
});
export const PaymentRecordedV1 = v1("payment.recorded", {
  paymentId: Schema.String,
  targetKind: Schema.Literals(["document", "expense"]),
  targetId: Schema.String,
  documentNumber: Schema.NullOr(Schema.String),
  currency: Schema.String,
  amount: Schema.String,
  method: Schema.String,
});
export const PaymentRemovedV1 = v1("payment.removed", {
  paymentId: Schema.String,
  targetKind: Schema.Literals(["document", "expense"]),
  targetId: Schema.String,
  documentNumber: Schema.NullOr(Schema.String),
  currency: Schema.String,
  amount: Schema.String,
});
export const ExpenseCreatedV1 = v1("expense.created", {
  expenseId: Schema.String,
  description: Schema.NullOr(Schema.String),
  currency: Schema.NullOr(Schema.String),
  amount: Schema.NullOr(Schema.String),
  supplierName: Schema.NullOr(Schema.String),
});
export const ExpenseDeletedV1 = v1("expense.deleted", {
  expenseId: Schema.String,
  description: Schema.NullOr(Schema.String),
  currency: Schema.NullOr(Schema.String),
  amount: Schema.NullOr(Schema.String),
});
export const ContactCreatedV1 = v1("contact.created", {
  contactId: Schema.String,
  name: Schema.String,
  ico: Schema.NullOr(Schema.String),
});
export const ContactUpdatedV1 = v1("contact.updated", {
  contactId: Schema.String,
  name: Schema.String,
  ico: Schema.NullOr(Schema.String),
});

/** Current params schema keyed by topic. */
export const TOPIC_SCHEMAS = {
  "document.delivery_failed": DocumentDeliveryFailedV1,
  "recurring.failed": RecurringFailedV1,
  "export.failed": ExportFailedV1,
  "member.joined": MemberJoinedV1,
  "workspace.api_key_created": ApiKeyCreatedV1,
  "carddav.server_unstable": CarddavServerUnstableV1,
  "carddav.server_damaged": CarddavServerDamagedV1,
  "bank_payment.matched": BankPaymentMatchedV1,
  "bank_payment.unmatched": BankPaymentUnmatchedV1,
  "bank_mail_feed.failed": BankMailFeedFailedV1,
  "document.issued": DocumentIssuedV1,
  "document.cancelled": DocumentCancelledV1,
  "document.paid": DocumentPaidV1,
  "payment.recorded": PaymentRecordedV1,
  "payment.removed": PaymentRemovedV1,
  "expense.created": ExpenseCreatedV1,
  "expense.deleted": ExpenseDeletedV1,
  "contact.created": ContactCreatedV1,
  "contact.updated": ContactUpdatedV1,
} as const satisfies { readonly [T in AlertTopic]: Schema.Top };

/** Every params version this build renders. */
export const AlertParams = Schema.Union([
  DocumentDeliveryFailedV1,
  RecurringFailedV1,
  ExportFailedV1,
  MemberJoinedV1,
  ApiKeyCreatedV1,
  CarddavServerUnstableV1,
  CarddavServerDamagedV1,
  BankPaymentMatchedV1,
  BankPaymentUnmatchedV1,
  BankMailFeedFailedV1,
  DocumentIssuedV1,
  DocumentCancelledV1,
  DocumentPaidV1,
  PaymentRecordedV1,
  PaymentRemovedV1,
  ExpenseCreatedV1,
  ExpenseDeletedV1,
  ContactCreatedV1,
  ContactUpdatedV1,
]);
export type AlertParams = typeof AlertParams.Type;

/** A stored payload whose topic or version this build does not know: rendered generically, never dropped. */
export interface UnknownAlertParams {
  readonly topic: string;
  readonly version: "unknown";
  readonly raw: unknown;
}

const decodeKnown = Schema.decodeUnknownOption(AlertParams);

/** Decodes stored `params_json`, falling back to `UnknownAlertParams`. */
export const decodeAlertParams = (stored: {
  readonly topic: string;
  readonly params: unknown;
}): AlertParams | UnknownAlertParams =>
  Option.getOrElse(
    decodeKnown(stored.params),
    (): UnknownAlertParams => ({ topic: stored.topic, version: "unknown", raw: stored.params }),
  );

export interface PushDeviceRecord {
  readonly id: PushDeviceId;
  readonly userId: UserId;
  readonly platform: PushPlatform;
  readonly tokenCiphertext: string;
  readonly tokenHash: string;
  readonly deviceLabel: string;
  readonly lastSeenAt: string;
  readonly revokedAt: string | null;
  readonly createdAt: string;
}

export interface PushDeviceRegistration {
  readonly platform: PushPlatform;
  readonly token: string;
  readonly deviceLabel: string;
}

export interface PushTestResult {
  readonly sent: boolean;
}

/**
 * `PushDevices` (ADR-0010): the signed-in user's push endpoints. Tokens are encrypted at rest
 * and deduplicated by their SHA-256 hash; they never leave this service in clear. A test push
 * is PII-free and a dead token found by it revokes the device.
 */
export class PushDevices extends Context.Service<
  PushDevices,
  {
    /** Active devices, newest `lastSeenAt` first. */
    readonly list: (userId: UserId) => Effect.Effect<ReadonlyArray<PushDeviceRecord>, Unavailable>;
    /**
     * Registers or refreshes (same token hash) a device and reactivates it if revoked.
     * `Invalid` while push is disabled.
     */
    readonly register: (
      userId: UserId,
      input: PushDeviceRegistration,
    ) => Effect.Effect<PushDeviceRecord, Invalid | Unavailable>;
    /** `NotFound` unless the device is the user's own and still active. */
    readonly revoke: (
      userId: UserId,
      id: PushDeviceId,
    ) => Effect.Effect<void, NotFound | Unavailable>;
    /** `sent: false` when push is off, the provider refused, or the token was dead (revoked). */
    readonly sendTest: (
      userId: UserId,
      id: PushDeviceId,
      locale: Locale,
    ) => Effect.Effect<PushTestResult, NotFound | Unavailable>;
  }
>()("@kvitbit/domain/modules/notifications/PushDevices") {}
