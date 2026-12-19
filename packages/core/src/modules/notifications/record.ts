/**
 * Stored Member Alert rows (ADR-0009): `alert_events` (the intent row, J1), `notifications`
 * (inbox) and `notification_deliveries` (external sends, mirroring `deliveries`). `revision` is
 * kept for the shared row conventions; the SQL tables without one report 1.
 */
import {
  AlertEventId,
  AlertEventStatus,
  AlertSeverity,
  NotificationDeliveryId,
  NotificationDeliveryStatus,
  NotificationId,
  PersonalWebhookId,
  PushDeviceId,
  UserId,
  WorkspaceId,
} from "@kvitbit/domain/contract";
import * as Schema from "effect/Schema";
import { defineCollection } from "../../store/tables";

export const AlertEventRecord = Schema.Struct({
  id: AlertEventId,
  workspaceId: WorkspaceId,
  revision: Schema.Finite,
  /** A string, not `AlertTopic`: a row from a newer build still loads (ADR-0009). */
  topic: Schema.String,
  severity: AlertSeverity,
  actorUserId: Schema.NullOr(UserId),
  params: Schema.Unknown,
  resourceType: Schema.NullOr(Schema.String),
  resourceId: Schema.NullOr(Schema.String),
  dedupeKey: Schema.String,
  status: AlertEventStatus,
  workflowAttempt: Schema.Int,
  updatedAt: Schema.String,
  createdAt: Schema.String,
});
export type AlertEventRecord = typeof AlertEventRecord.Type;

export const NotificationRecord = Schema.Struct({
  id: NotificationId,
  workspaceId: WorkspaceId,
  revision: Schema.Finite,
  alertEventId: AlertEventId,
  userId: UserId,
  topic: Schema.String,
  severity: AlertSeverity,
  params: Schema.Unknown,
  resourceType: Schema.NullOr(Schema.String),
  resourceId: Schema.NullOr(Schema.String),
  readAt: Schema.NullOr(Schema.String),
  archivedAt: Schema.NullOr(Schema.String),
  /** Explicit in-app visibility separate from user archival (`archivedAt`). */
  inAppVisible: Schema.Boolean,
  /** Explicit digest inclusion stamp; null until listed in a daily/weekly digest. */
  digestedAt: Schema.NullOr(Schema.String),
  createdAt: Schema.String,
});
export type NotificationRecord = typeof NotificationRecord.Type;

export const EmailDeliveryTarget = Schema.TaggedStruct("Email", {
  address: Schema.String,
});
export type EmailDeliveryTarget = typeof EmailDeliveryTarget.Type;

export const PushDeviceDeliveryTarget = Schema.TaggedStruct("PushDevice", {
  deviceId: PushDeviceId,
});
export type PushDeviceDeliveryTarget = typeof PushDeviceDeliveryTarget.Type;

export const PersonalWebhookDeliveryTarget = Schema.TaggedStruct("PersonalWebhook", {
  webhookId: PersonalWebhookId,
});
export type PersonalWebhookDeliveryTarget = typeof PersonalWebhookDeliveryTarget.Type;

/** Typed external delivery target: email address, push device id, or personal webhook id (never a `"digest"` sentinel). */
export const NotificationDeliveryTarget = Schema.Union([
  EmailDeliveryTarget,
  PushDeviceDeliveryTarget,
  PersonalWebhookDeliveryTarget,
]);
export type NotificationDeliveryTarget = typeof NotificationDeliveryTarget.Type;

export const deliveryChannel = (
  target: NotificationDeliveryTarget,
): "email" | "push" | "webhook" => {
  switch (target._tag) {
    case "Email":
      return "email";
    case "PushDevice":
      return "push";
    case "PersonalWebhook":
      return "webhook";
  }
};

export const deliveryTargetKey = (target: NotificationDeliveryTarget): string => {
  switch (target._tag) {
    case "Email":
      return target.address;
    case "PushDevice":
      return target.deviceId;
    case "PersonalWebhook":
      return target.webhookId;
  }
};

export const NotificationDeliveryRecord = Schema.Struct({
  id: NotificationDeliveryId,
  workspaceId: WorkspaceId,
  revision: Schema.Finite,
  notificationId: NotificationId,
  /** External delivery target (email address, push device id, or personal webhook id). */
  target: NotificationDeliveryTarget,
  status: NotificationDeliveryStatus,
  /** Quiet hours (ADR-0011): a `deferred` row is released to `queued` at this instant. */
  deliverAfter: Schema.NullOr(Schema.String),
  workflowAttempt: Schema.Int,
  idempotencyKey: Schema.String,
  attempts: Schema.Int,
  lastError: Schema.NullOr(Schema.String),
  sentAt: Schema.NullOr(Schema.String),
  updatedAt: Schema.String,
  createdAt: Schema.String,
});
export type NotificationDeliveryRecord = typeof NotificationDeliveryRecord.Type;

export const ALERT_EVENTS_DEDUPE = "alert_events_dedupe_unique";
export const NOTIFICATIONS_USER_EVENT = "notifications_user_event_unique";
export const NOTIFICATION_DELIVERIES_CHANNEL = "notification_deliveries_channel_unique";

export const AlertEventsTable = defineCollection<AlertEventRecord>({
  name: "alert_events",
  entity: "Notification",
  schema: AlertEventRecord,
  unique: [{ name: ALERT_EVENTS_DEDUPE, scope: "workspace", key: (row) => [row.dedupeKey] }],
});

export const NotificationsTable = defineCollection<NotificationRecord>({
  name: "notifications",
  entity: "Notification",
  schema: NotificationRecord,
  view: true,
  unique: [
    {
      name: NOTIFICATIONS_USER_EVENT,
      scope: "global",
      key: (row) => [row.userId, row.alertEventId],
    },
  ],
});

export const NotificationDeliveriesTable = defineCollection<NotificationDeliveryRecord>({
  name: "notification_deliveries",
  entity: "Notification",
  schema: NotificationDeliveryRecord,
  unique: [
    {
      name: NOTIFICATION_DELIVERIES_CHANNEL,
      scope: "global",
      key: (row) => [
        row.notificationId,
        deliveryChannel(row.target),
        deliveryTargetKey(row.target),
      ],
    },
  ],
});
