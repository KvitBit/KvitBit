import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  unique,
  uuid,
} from "drizzle-orm/pg-core";
import { user } from "./auth-user";
import { createdAt, id, instant, revision, updatedAt, workspaceIdColumn } from "./columns";
import {
  alertEventStatus,
  alertSeverity,
  deliveryStatus,
  notificationChannel,
  pushPlatform,
} from "./enums";
import { workspaces } from "./workspaces";

/**
 * Member Alerts (ADR-0009). Operational state with a 90-day TTL, excluded from EXPORT_TABLES.
 * One row per logical event; retried writes use ON CONFLICT (workspace_id, dedupe_key) DO NOTHING.
 */
export const alertEvents = pgTable(
  "alert_events",
  {
    id: id(),
    workspaceId: workspaceIdColumn().references(() => workspaces.id, { onDelete: "cascade" }),
    topic: text("topic").notNull(),
    severity: alertSeverity("severity").notNull(),
    actorUserId: text("actor_user_id").references(() => user.id, { onDelete: "set null" }),
    paramsJson: jsonb("params_json").notNull(),
    resourceType: text("resource_type"),
    resourceId: text("resource_id"),
    dedupeKey: text("dedupe_key").notNull(),
    status: alertEventStatus("status").notNull().default("pending"),
    workflowAttempt: integer("workflow_attempt").notNull().default(0),
    updatedAt: updatedAt(),
    createdAt: createdAt(),
  },
  (t) => [
    unique("alert_events_workspace_id_id_unique").on(t.workspaceId, t.id),
    unique("alert_events_dedupe_unique").on(t.workspaceId, t.dedupeKey),
    index("alert_events_pending_idx")
      .on(t.status, t.updatedAt)
      .where(sql`${t.status} in ('pending', 'fanning_out')`),
    index("alert_events_created_idx").on(t.createdAt),
    check("alert_events_workflow_attempt_nonnegative", sql`${t.workflowAttempt} >= 0`),
  ],
);

/** Per-recipient inbox rows; the event row carries the dedupe identity (ADR-0009 "Inbox uniqueness"). */
export const notifications = pgTable(
  "notifications",
  {
    id: id(),
    workspaceId: workspaceIdColumn().references(() => workspaces.id, { onDelete: "cascade" }),
    alertEventId: uuid("alert_event_id").notNull(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    topic: text("topic").notNull(),
    severity: alertSeverity("severity").notNull(),
    paramsJson: jsonb("params_json").notNull(),
    resourceType: text("resource_type"),
    resourceId: text("resource_id"),
    readAt: instant("read_at"),
    archivedAt: instant("archived_at"),
    createdAt: createdAt(),
  },
  (t) => [
    unique("notifications_workspace_id_id_unique").on(t.workspaceId, t.id),
    unique("notifications_user_event_unique").on(t.userId, t.alertEventId),
    index("notifications_inbox_idx").on(t.userId, t.archivedAt, t.createdAt),
    index("notifications_created_idx").on(t.createdAt),
    foreignKey({
      name: "notifications_alert_event_fk",
      columns: [t.workspaceId, t.alertEventId],
      foreignColumns: [alertEvents.workspaceId, alertEvents.id],
    }).onDelete("cascade"),
  ],
);

/** One row per external channel per notification; mirrors `deliveries` (updated_at, revision, workflow_attempt). */
export const notificationDeliveries = pgTable(
  "notification_deliveries",
  {
    id: id(),
    workspaceId: workspaceIdColumn().references(() => workspaces.id, { onDelete: "cascade" }),
    notificationId: uuid("notification_id").notNull(),
    channel: notificationChannel("channel").notNull(),
    targetAddress: text("target_address").notNull(),
    status: deliveryStatus("status").notNull().default("queued"),
    revision: revision(),
    workflowAttempt: integer("workflow_attempt").notNull().default(0),
    idempotencyKey: text("idempotency_key").notNull(),
    attempts: integer("attempts").notNull().default(0),
    lastError: text("last_error"),
    sentAt: instant("sent_at"),
    updatedAt: updatedAt(),
    createdAt: createdAt(),
  },
  (t) => [
    unique("notification_deliveries_workspace_id_id_unique").on(t.workspaceId, t.id),
    // Push gets one row per device: `target_address` holds the push_devices id (ADR-0010).
    unique("notification_deliveries_channel_unique").on(
      t.notificationId,
      t.channel,
      t.targetAddress,
    ),
    unique("notification_deliveries_idempotency_unique").on(t.idempotencyKey),
    index("notification_deliveries_pending_idx")
      .on(t.status, t.updatedAt)
      .where(sql`${t.status} in ('queued', 'sending')`),
    foreignKey({
      name: "notification_deliveries_notification_fk",
      columns: [t.workspaceId, t.notificationId],
      foreignColumns: [notifications.workspaceId, notifications.id],
    }).onDelete("cascade"),
    // In-app reads need no delivery row.
    check("notification_deliveries_external_channel", sql`${t.channel} <> 'in_app'`),
    check("notification_deliveries_attempts_nonnegative", sql`${t.attempts} >= 0`),
    check("notification_deliveries_workflow_attempt_nonnegative", sql`${t.workflowAttempt} >= 0`),
  ],
);

/** User-level preferences; per-Workspace overrides would need a separate table (ADR-0009). */
export const notificationPreferences = pgTable(
  "notification_preferences",
  {
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    topic: text("topic").notNull(),
    channel: notificationChannel("channel").notNull(),
    enabled: boolean("enabled").notNull(),
    updatedAt: updatedAt(),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ name: "notification_preferences_pk", columns: [t.userId, t.topic, t.channel] }),
  ],
);

/**
 * Operator System Notices (ADR-0009), managed with `bun run notice`; global, not exported.
 * Rows are live from `starts_at` until `ends_at`; housekeeping prunes them 90 days after `ends_at`.
 */
export const systemNotices = pgTable(
  "system_notices",
  {
    id: id(),
    severity: alertSeverity("severity").notNull(),
    bodyCs: text("body_cs").notNull(),
    bodyEn: text("body_en").notNull(),
    startsAt: instant("starts_at").notNull().defaultNow(),
    endsAt: instant("ends_at"),
    dismissible: boolean("dismissible").notNull().default(true),
    createdAt: createdAt(),
  },
  (t) => [index("system_notices_window_idx").on(t.startsAt, t.endsAt)],
);

/**
 * Push endpoints of a user (ADR-0010). `token_ciphertext` is AES-256-GCM under
 * KVITBIT_PUSH_TOKEN_ENCRYPTION_KEY; `token_hash` (SHA-256) dedupes re-registration.
 * Global and account-scoped like preferences: excluded from EXPORT_TABLES.
 */
export const pushDevices = pgTable(
  "push_devices",
  {
    id: id(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    platform: pushPlatform("platform").notNull(),
    tokenCiphertext: text("token_ciphertext").notNull(),
    tokenHash: text("token_hash").notNull(),
    deviceLabel: text("device_label").notNull(),
    lastSeenAt: instant("last_seen_at").notNull(),
    revokedAt: instant("revoked_at"),
    createdAt: createdAt(),
  },
  (t) => [
    unique("push_devices_user_token_unique").on(t.userId, t.tokenHash),
    index("push_devices_active_user_idx").on(t.userId).where(sql`${t.revokedAt} is null`),
  ],
);
