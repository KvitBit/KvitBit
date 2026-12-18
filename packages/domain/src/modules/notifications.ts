/**
 * Member Alerts (ADR-0009): topics, severities, channels and the versioned `params_json`
 * payloads. The literal lists mirror the `alert_severity`, `alert_event_status` and
 * `notification_channel` and `push_platform` enums of packages/db (domain-parity test).
 */
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

export const AlertSeverity = Schema.Literals(["info", "warning", "critical"]);
export type AlertSeverity = typeof AlertSeverity.Type;

export const AlertEventStatus = Schema.Literals(["pending", "fanning_out", "fanned_out", "failed"]);
export type AlertEventStatus = typeof AlertEventStatus.Type;

/** Personal recipient channels (excludes Workspace-level `"webhook"`). */
export const PersonalChannel = Schema.Literals(["in_app", "email", "push"]);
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
]);
export type AlertTopic = typeof AlertTopic.Type;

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
