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
  digestMode,
  notificationChannel,
  notificationDeliveryStatus,
  pushPlatform,
} from "./enums";
import { memberships, workspaces } from "./workspaces";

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
    /** Explicit in-app visibility separate from user archival (`archived_at`). */
    inAppVisible: boolean("in_app_visible").notNull().default(true),
    /** Explicit digest inclusion stamp (replaces legacy `"digest"` sentinel delivery rows). */
    digestedAt: instant("digested_at"),
    createdAt: createdAt(),
  },
  (t) => [
    unique("notifications_workspace_id_id_unique").on(t.workspaceId, t.id),
    unique("notifications_user_event_unique").on(t.userId, t.alertEventId),
    index("notifications_inbox_idx").on(t.userId, t.archivedAt, t.createdAt),
    index("notifications_inbox_visible_idx")
      .on(t.userId, t.createdAt, t.id)
      .where(sql`${t.inAppVisible} = true and ${t.archivedAt} is null`),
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
    /** Legacy polymorphic target column; dual-written during ADR-0013 expand phase. */
    targetAddress: text("target_address").notNull(),
    /** Typed email target when `channel = 'email'`. */
    targetEmail: text("target_email"),
    /** Typed push device target when `channel = 'push'`. */
    targetDeviceId: uuid("target_device_id"),
    /** Typed personal webhook target when `channel = 'webhook'`. */
    targetPersonalWebhookId: uuid("target_personal_webhook_id"),
    /** Legacy shared delivery status enum; dual-written during ADR-0013 expand phase. */
    status: deliveryStatus("status").notNull().default("queued"),
    /** Dedicated notification delivery status enum split from document deliveries. */
    deliveryStatus: notificationDeliveryStatus("delivery_status").notNull().default("queued"),
    revision: revision(),
    workflowAttempt: integer("workflow_attempt").notNull().default(0),
    idempotencyKey: text("idempotency_key").notNull(),
    attempts: integer("attempts").notNull().default(0),
    lastError: text("last_error"),
    sentAt: instant("sent_at"),
    /** Quiet hours (ADR-0011): a `deferred` row waits for the digest sweep to queue it at this instant. */
    deliverAfter: instant("deliver_after"),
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
    index("notification_deliveries_deferred_idx")
      .on(t.deliverAfter)
      .where(sql`${t.deliverAfter} is not null`),
    check(
      "notification_deliveries_deferred_has_deliver_after",
      sql`${t.status}::text <> 'deferred' or ${t.deliverAfter} is not null`,
    ),
    check("notification_deliveries_attempts_nonnegative", sql`${t.attempts} >= 0`),
    check("notification_deliveries_workflow_attempt_nonnegative", sql`${t.workflowAttempt} >= 0`),
    check(
      "notification_deliveries_typed_target_consistent",
      sql`(${t.targetEmail} is null and ${t.targetDeviceId} is null and ${t.targetPersonalWebhookId} is null) or (${t.targetEmail} is not null and ${t.targetDeviceId} is null and ${t.targetPersonalWebhookId} is null and ${t.channel} = 'email') or (${t.targetEmail} is null and ${t.targetDeviceId} is not null and ${t.targetPersonalWebhookId} is null and ${t.channel} = 'push') or (${t.targetEmail} is null and ${t.targetDeviceId} is null and ${t.targetPersonalWebhookId} is not null and ${t.channel} = 'webhook')`,
    ),
  ],
);

/** User-level preferences; per-Workspace overrides live in `workspace_notification_preferences` (ADR-0011). */
export const notificationPreferences = pgTable(
  "notification_preferences",
  {
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    topic: text("topic").notNull(),
    channel: notificationChannel("channel").notNull(),
    enabled: boolean("enabled").notNull(),
    /** Email cadence (ADR-0011); other channels store `instant`. */
    digestMode: digestMode("digest_mode").notNull().default("instant"),
    updatedAt: updatedAt(),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ name: "notification_preferences_pk", columns: [t.userId, t.topic, t.channel] }),
  ],
);

/**
 * A member's override for one Workspace (ADR-0011). Resolution: mandatory rule, then this
 * row, then `notification_preferences`, then the topic default. Personal: no AuditEntry.
 */
export const workspaceNotificationPreferences = pgTable(
  "workspace_notification_preferences",
  {
    workspaceId: workspaceIdColumn().references(() => workspaces.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    topic: text("topic").notNull(),
    channel: notificationChannel("channel").notNull(),
    enabled: boolean("enabled").notNull(),
    digestMode: digestMode("digest_mode").notNull().default("instant"),
    updatedAt: updatedAt(),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({
      name: "workspace_notification_preferences_pk",
      columns: [t.workspaceId, t.userId, t.topic, t.channel],
    }),
    index("workspace_notification_preferences_user_idx").on(t.userId),
    // S7: only a current member holds overrides; leaving the Workspace drops them.
    foreignKey({
      name: "workspace_notification_preferences_membership_fk",
      columns: [t.workspaceId, t.userId],
      foreignColumns: [memberships.workspaceId, memberships.userId],
    }).onDelete("cascade"),
  ],
);

/**
 * Per-user delivery timing (ADR-0011): IANA zone, quiet hours (HH:MM, may wrap midnight;
 * critical alerts bypass them) and the last digest instants the sweep claims by compare-and-set.
 */
export const notificationSettings = pgTable(
  "notification_settings",
  {
    userId: text("user_id")
      .primaryKey()
      .references(() => user.id, { onDelete: "cascade" }),
    timeZone: text("time_zone").notNull().default("Europe/Prague"),
    quietHoursEnabled: boolean("quiet_hours_enabled").notNull().default(false),
    quietHoursStart: text("quiet_hours_start"),
    quietHoursEnd: text("quiet_hours_end"),
    lastDailyDigestAt: instant("last_daily_digest_at"),
    lastWeeklyDigestAt: instant("last_weekly_digest_at"),
    updatedAt: updatedAt(),
    createdAt: createdAt(),
  },
  (t) => [
    check(
      "notification_settings_quiet_hours_format",
      sql`(${t.quietHoursStart} is null or ${t.quietHoursStart} ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$') and (${t.quietHoursEnd} is null or ${t.quietHoursEnd} ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$')`,
    ),
    check(
      "notification_settings_quiet_hours_complete",
      sql`not ${t.quietHoursEnabled} or (${t.quietHoursStart} is not null and ${t.quietHoursEnd} is not null)`,
    ),
  ],
);

/**
 * Signed outbound Workspace webhooks (ADR-0011, ADR-0016). `secret_ciphertext` and optional
 * grace-window `previous_secret_ciphertext` are AES-256-GCM under
 * KVITBIT_WEBHOOK_SECRET_ENCRYPTION_KEY; raw secrets are shown once. Not in EXPORT_TABLES.
 */
export const workspaceWebhooks = pgTable(
  "workspace_webhooks",
  {
    id: id(),
    workspaceId: workspaceIdColumn().references(() => workspaces.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    url: text("url").notNull(),
    secretCiphertext: text("secret_ciphertext").notNull(),
    previousSecretCiphertext: text("previous_secret_ciphertext"),
    previousSecretExpiresAt: instant("previous_secret_expires_at"),
    topics: text("topics").array().notNull(),
    enabled: boolean("enabled").notNull().default(true),
    lastDeliveredAt: instant("last_delivered_at"),
    lastError: text("last_error"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique("workspace_webhooks_workspace_id_id_unique").on(t.workspaceId, t.id),
    index("workspace_webhooks_workspace_idx").on(t.workspaceId),
    check("workspace_webhooks_https", sql`${t.url} like 'https://%'`),
    check(
      "workspace_webhooks_previous_secret_pair",
      sql`(${t.previousSecretCiphertext} is null) = (${t.previousSecretExpiresAt} is null)`,
    ),
  ],
);

/**
 * 30-day delivery attempt log for Workspace webhooks (ADR-0016). Purged by housekeeping;
 * excluded from EXPORT_TABLES. Stores `payload_json` so owners/admins can trigger manual redeliver.
 */
export const workspaceWebhookDeliveries = pgTable(
  "workspace_webhook_deliveries",
  {
    id: id(),
    workspaceId: workspaceIdColumn().references(() => workspaces.id, { onDelete: "cascade" }),
    webhookId: uuid("webhook_id").notNull(),
    alertEventId: uuid("alert_event_id"),
    eventId: text("event_id").notNull(),
    topic: text("topic").notNull(),
    status: text("status").notNull(),
    httpStatus: integer("http_status"),
    attempt: integer("attempt").notNull().default(1),
    durationMs: integer("duration_ms"),
    payloadJson: jsonb("payload_json").notNull(),
    error: text("error"),
    redeliveredFromId: uuid("redelivered_from_id"),
    deliveredAt: instant("delivered_at"),
    createdAt: createdAt(),
  },
  (t) => [
    unique("workspace_webhook_deliveries_workspace_id_id_unique").on(t.workspaceId, t.id),
    foreignKey({
      name: "workspace_webhook_deliveries_webhook_fk",
      columns: [t.workspaceId, t.webhookId],
      foreignColumns: [workspaceWebhooks.workspaceId, workspaceWebhooks.id],
    }).onDelete("cascade"),
    index("workspace_webhook_deliveries_webhook_created_idx").on(
      t.workspaceId,
      t.webhookId,
      t.createdAt,
    ),
    index("workspace_webhook_deliveries_created_idx").on(t.createdAt),
    check(
      "workspace_webhook_deliveries_status",
      sql`${t.status} in ('delivered', 'failed', 'rejected')`,
    ),
    check("workspace_webhook_deliveries_attempt_positive", sql`${t.attempt} >= 1`),
    check(
      "workspace_webhook_deliveries_duration_nonnegative",
      sql`${t.durationMs} is null or ${t.durationMs} >= 0`,
    ),
  ],
);

/**
 * Account-wide Personal Webhooks (ADR-0016). Hard-purged on account deletion via FK cascade;
 * global/account-scoped like `push_devices`, excluded from EXPORT_TABLES. Deliveries flow through
 * `notification_deliveries` (`channel = 'webhook'`) for quiet-hours deferral and J3 re-checks.
 */
export const personalWebhooks = pgTable(
  "personal_webhooks",
  {
    id: id(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    url: text("url").notNull(),
    secretCiphertext: text("secret_ciphertext").notNull(),
    previousSecretCiphertext: text("previous_secret_ciphertext"),
    previousSecretExpiresAt: instant("previous_secret_expires_at"),
    /** NULL matches all Workspaces the user is a live Member of; non-null restricts to those IDs. */
    workspaceFilterIds: uuid("workspace_filter_ids").array(),
    topics: text("topics").array().notNull(),
    enabled: boolean("enabled").notNull().default(true),
    lastDeliveredAt: instant("last_delivered_at"),
    lastError: text("last_error"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index("personal_webhooks_user_idx").on(t.userId),
    check("personal_webhooks_https", sql`${t.url} like 'https://%'`),
    check(
      "personal_webhooks_previous_secret_pair",
      sql`(${t.previousSecretCiphertext} is null) = (${t.previousSecretExpiresAt} is null)`,
    ),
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
    /** Additive 6-locale JSONB bodies map; dual-writes legacy `body_cs`/`body_en` per ADR-0013. */
    bodies: jsonb("bodies"),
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
