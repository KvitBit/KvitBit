/**
 * Member Alerts inbox, notification preferences and the operator System Notice (ADR-0009
 * phase 1). Session only: web cookies and mobile bearer sessions; API Keys and MCP get 403.
 */

import {
  AlertSeverity,
  AlertTopic,
  DigestMode,
  NotificationChannel,
  NotificationId,
  Page,
  PersonalWebhookId,
  PushDeviceId,
  PushPlatform,
  WebhookDeliveryId,
  WebhookId,
  WorkspaceId,
} from "@kvitbit/domain/contract";
import * as HttpApiEndpoint from "effect/http-api/HttpApiEndpoint";
import * as HttpApiGroup from "effect/http-api/HttpApiGroup";
import * as HttpApiSchema from "effect/http-api/HttpApiSchema";
import * as OpenApi from "effect/http-api/OpenApi";
import * as Schema from "effect/Schema";
import {
  ForbiddenHttpError,
  InvalidHttpError,
  NotFoundHttpError,
  UnavailableHttpError,
} from "../error-envelope";
import { IfNoneMatchHeaders, NoContent, PageQueryFields } from "../http";
import { Authentication, EdgeGuard, SessionOnly, WorkspaceMember } from "../security";
import {
  PersonalWebhookCreated,
  PersonalWebhookCreateInput,
  PersonalWebhookPatchInput,
  PersonalWebhookRotateResponse,
  PersonalWebhooks,
  PersonalWebhookView,
  WebhookCreate,
  WebhookCreated,
  WebhookDeliveriesPage,
  WebhookPatch,
  WebhookRedeliverResponse,
  WebhookRotateInput,
  WebhookRotateResponse,
  Webhooks,
  WebhookTestResult,
  WebhookView,
} from "../webhooks";
import { WorkspaceParams } from "./shared";

export const NotificationView = Schema.Struct({
  id: NotificationId,
  workspaceId: WorkspaceId,
  topic: Schema.String, // a newer build's topic still lists (ADR-0009)
  severity: AlertSeverity,
  params: Schema.Unknown,
  resource: Schema.NullOr(Schema.Struct({ type: Schema.String, id: Schema.String })),
  readAt: Schema.NullOr(Schema.String),
  createdAt: Schema.String,
});
export type NotificationView = typeof NotificationView.Type;

export const NotificationPage = Page(NotificationView);

export const UnreadCountView = Schema.Struct({ count: Schema.Int });

/** The unread-count poll's 304 (no body) when its `If-None-Match` matches. */
const UnreadCountNotModified = HttpApiSchema.Empty(304);

export const MarkAllReadResult = Schema.Struct({ updated: Schema.Int });

export const NotificationPreferenceView = Schema.Struct({
  topic: AlertTopic,
  channel: NotificationChannel,
  enabled: Schema.Boolean,
  /** In-app rows of this topic are shown regardless; `enabled: false` is rejected. */
  mandatory: Schema.Boolean,
  /** Email cadence (ADR-0011); other channels always report `instant`. */
  digestMode: DigestMode,
});

/** `HH:MM`, 24-hour. */
export const ClockTime = Schema.String.check(Schema.isPattern(/^([01][0-9]|2[0-3]):[0-5][0-9]$/));

/** Quiet hours may wrap midnight (22:00–07:00); critical alerts bypass them (ADR-0011). */
export const QuietHours = Schema.Struct({
  enabled: Schema.Boolean,
  start: ClockTime,
  end: ClockTime,
});

/** An IANA zone name such as `Europe/Prague`; the server rejects unknown zones with 400. */
export const TimeZoneName = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(64));

export const NotificationPreferences = Schema.Struct({
  preferences: Schema.Array(NotificationPreferenceView),
  timeZone: TimeZoneName,
  quietHours: QuietHours,
});

export const NotificationPreferenceChange = Schema.Struct({
  topic: AlertTopic,
  channel: NotificationChannel,
  enabled: Schema.Boolean,
  digestMode: Schema.optional(DigestMode),
});

/** Every field is optional; at least one must be present. */
export const NotificationPreferencesPatch = Schema.Struct({
  preferences: NotificationPreferenceChange.pipe(Schema.Array, Schema.optional),
  timeZone: Schema.optional(TimeZoneName),
  quietHours: Schema.optional(QuietHours),
});

/** A member's override of one topic/channel in one Workspace; `inherited` rows have no override. */
export const WorkspaceNotificationPreferenceView = Schema.Struct({
  topic: AlertTopic,
  channel: NotificationChannel,
  enabled: Schema.Boolean,
  digestMode: DigestMode,
  mandatory: Schema.Boolean,
  inherited: Schema.Boolean,
});

export const WorkspaceNotificationPreferences = Schema.Struct({
  preferences: Schema.Array(WorkspaceNotificationPreferenceView),
});

/** `inherit: true` drops the override for that topic/channel. */
export const WorkspaceNotificationPreferencesPatch = Schema.Struct({
  preferences: Schema.NonEmptyArray(
    Schema.Union([
      Schema.Struct({
        topic: AlertTopic,
        channel: NotificationChannel,
        inherit: Schema.Literal(true),
      }),
      Schema.Struct({
        topic: AlertTopic,
        channel: NotificationChannel,
        enabled: Schema.Boolean,
        digestMode: Schema.optional(DigestMode),
        inherit: Schema.optional(Schema.Literal(false)),
      }),
    ]),
  ),
});

const WebhookParams = { ...WorkspaceParams, webhookId: WebhookId };
const WebhookDeliveryParams = { ...WebhookParams, deliveryId: WebhookDeliveryId };
const PersonalWebhookParams = { webhookId: PersonalWebhookId };
const PersonalWebhookDeliveryParams = {
  webhookId: PersonalWebhookId,
  deliveryId: WebhookDeliveryId,
};

export const SystemNoticeView = Schema.Struct({
  id: Schema.String,
  version: Schema.NonEmptyString,
  dismissible: Schema.Boolean,
  severity: Schema.Literals(["info", "warning", "critical"]),
  text: Schema.Struct({
    cs: Schema.String,
    en: Schema.String,
    pl: Schema.optional(Schema.String),
    sk: Schema.optional(Schema.String),
    uk: Schema.optional(Schema.String),
    vi: Schema.optional(Schema.String),
  }),
});

export const SystemNotices = Schema.Struct({ notices: Schema.Array(SystemNoticeView) });

/** A registered push endpoint (ADR-0010); the token never leaves the server. */
export const PushDeviceView = Schema.Struct({
  id: PushDeviceId,
  platform: PushPlatform,
  deviceLabel: Schema.String,
  lastSeenAt: Schema.String,
});
export type PushDeviceView = typeof PushDeviceView.Type;

export const PushDevices = Schema.Struct({ devices: Schema.Array(PushDeviceView) });

export const PushDeviceRegistration = Schema.Struct({
  platform: PushPlatform,
  /** FCM/APNs token, or the Web Push subscription JSON (`PushSubscription.toJSON()`). */
  token: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(4096)),
  deviceLabel: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(120)),
});

export const PushTestResult = Schema.Struct({ sent: Schema.Boolean });

export const PushTransports = Schema.Struct({
  fcm: Schema.Boolean,
  webPush: Schema.Boolean,
});
export type PushTransports = typeof PushTransports.Type;

export const VapidPublicKey = Schema.Struct({
  enabled: Schema.Boolean,
  publicKey: Schema.NullOr(Schema.String),
  transports: PushTransports,
});

const Errors = [UnavailableHttpError, ForbiddenHttpError] as const;

export class NotificationsGroup extends HttpApiGroup.make("notifications")
  .add(
    HttpApiEndpoint.get("list", "/notifications", {
      query: {
        ...PageQueryFields,
        unread: Schema.optional(Schema.Literals(["true", "false"])),
      },
      success: NotificationPage,
      error: [InvalidHttpError, ...Errors],
    }).annotate(OpenApi.Summary, "List my notifications"),
  )
  .add(
    HttpApiEndpoint.get("unreadCount", "/notifications/unread-count", {
      headers: IfNoneMatchHeaders,
      success: [UnreadCountView, UnreadCountNotModified],
      error: Errors,
    }).annotate(OpenApi.Summary, "Count my unread notifications"),
  )
  .add(
    HttpApiEndpoint.post("markRead", "/notifications/:id/read", {
      params: { id: NotificationId },
      success: NoContent,
      error: [NotFoundHttpError, ...Errors],
    }).annotate(OpenApi.Summary, "Mark a notification read"),
  )
  .add(
    HttpApiEndpoint.post("markAllRead", "/notifications/read-all", {
      success: MarkAllReadResult,
      error: Errors,
    }).annotate(OpenApi.Summary, "Mark all my notifications read"),
  )
  .add(
    HttpApiEndpoint.get("getPreferences", "/account/notification-preferences", {
      success: NotificationPreferences,
      error: Errors,
    }).annotate(OpenApi.Summary, "Get notification preferences"),
  )
  .add(
    HttpApiEndpoint.patch("updatePreferences", "/account/notification-preferences", {
      payload: NotificationPreferencesPatch,
      success: NotificationPreferences,
      error: [InvalidHttpError, ...Errors],
    }).annotate(OpenApi.Summary, "Update notification preferences"),
  )
  .add(
    HttpApiEndpoint.get("systemNotices", "/system-notices", {
      success: SystemNotices,
      error: Errors,
    }).annotate(OpenApi.Summary, "List active system notices"),
  )
  .add(
    HttpApiEndpoint.get("listPushDevices", "/account/push-devices", {
      success: PushDevices,
      error: Errors,
    }).annotate(OpenApi.Summary, "List my push devices"),
  )
  .add(
    HttpApiEndpoint.post("registerPushDevice", "/account/push-devices", {
      headers: { "x-kvitbit-push-intent": Schema.optionalKey(Schema.Literal("user")) },
      payload: PushDeviceRegistration,
      success: PushDeviceView,
      error: [InvalidHttpError, ...Errors],
    }).annotate(OpenApi.Summary, "Register or refresh a push device"),
  )
  .add(
    HttpApiEndpoint.delete("revokePushDevice", "/account/push-devices/:id", {
      headers: { "x-kvitbit-push-intent": Schema.optionalKey(Schema.Literal("user")) },
      params: { id: PushDeviceId },
      success: NoContent,
      error: [NotFoundHttpError, ...Errors],
    }).annotate(OpenApi.Summary, "Remove a push device"),
  )
  .add(
    HttpApiEndpoint.post("testPushDevice", "/account/push-devices/:id/test", {
      params: { id: PushDeviceId },
      success: PushTestResult,
      error: [NotFoundHttpError, ...Errors],
    }).annotate(OpenApi.Summary, "Send a test push to a device"),
  )
  .add(
    HttpApiEndpoint.get("vapidPublicKey", "/push/vapid-public-key", {
      success: VapidPublicKey,
      error: Errors,
    }).annotate(OpenApi.Summary, "Get the Web Push VAPID public key"),
  )
  .add(
    HttpApiEndpoint.get("listPersonalWebhooks", "/notifications/webhooks", {
      success: PersonalWebhooks,
      error: Errors,
    }).annotate(OpenApi.Summary, "List my personal webhooks"),
  )
  .add(
    HttpApiEndpoint.post("createPersonalWebhook", "/notifications/webhooks", {
      payload: PersonalWebhookCreateInput,
      success: PersonalWebhookCreated,
      error: [InvalidHttpError, ...Errors],
    }).annotate(OpenApi.Summary, "Create a personal webhook"),
  )
  .add(
    HttpApiEndpoint.patch("updatePersonalWebhook", "/notifications/webhooks/:webhookId", {
      params: PersonalWebhookParams,
      payload: PersonalWebhookPatchInput,
      success: PersonalWebhookView,
      error: [InvalidHttpError, NotFoundHttpError, ...Errors],
    }).annotate(OpenApi.Summary, "Update a personal webhook"),
  )
  .add(
    HttpApiEndpoint.delete("deletePersonalWebhook", "/notifications/webhooks/:webhookId", {
      params: PersonalWebhookParams,
      success: NoContent,
      error: [NotFoundHttpError, ...Errors],
    }).annotate(OpenApi.Summary, "Delete a personal webhook"),
  )
  .add(
    HttpApiEndpoint.post("testPersonalWebhook", "/notifications/webhooks/:webhookId/test", {
      params: PersonalWebhookParams,
      success: WebhookTestResult,
      error: [NotFoundHttpError, ...Errors],
    }).annotate(OpenApi.Summary, "Send a signed test event to a personal webhook"),
  )
  .add(
    HttpApiEndpoint.post(
      "rotatePersonalWebhookSecret",
      "/notifications/webhooks/:webhookId/rotate-secret",
      {
        params: PersonalWebhookParams,
        payload: WebhookRotateInput,
        success: PersonalWebhookRotateResponse,
        error: [InvalidHttpError, NotFoundHttpError, ...Errors],
      },
    ).annotate(OpenApi.Summary, "Rotate a personal webhook signing secret"),
  )
  .add(
    HttpApiEndpoint.post(
      "expirePersonalWebhookPreviousSecret",
      "/notifications/webhooks/:webhookId/expire-previous-secret",
      {
        params: PersonalWebhookParams,
        success: PersonalWebhookView,
        error: [NotFoundHttpError, ...Errors],
      },
    ).annotate(OpenApi.Summary, "Expire a personal webhook previous signing secret immediately"),
  )
  .add(
    HttpApiEndpoint.get(
      "listPersonalWebhookDeliveries",
      "/notifications/webhooks/:webhookId/deliveries",
      {
        params: PersonalWebhookParams,
        query: PageQueryFields,
        success: WebhookDeliveriesPage,
        error: [InvalidHttpError, NotFoundHttpError, ...Errors],
      },
    ).annotate(OpenApi.Summary, "List personal webhook deliveries"),
  )
  .add(
    HttpApiEndpoint.post(
      "redeliverPersonalWebhookDelivery",
      "/notifications/webhooks/:webhookId/deliveries/:deliveryId/redeliver",
      {
        params: PersonalWebhookDeliveryParams,
        success: WebhookRedeliverResponse,
        error: [NotFoundHttpError, ...Errors],
      },
    ).annotate(OpenApi.Summary, "Redeliver a personal webhook delivery"),
  )
  .middleware(SessionOnly)
  .middleware(EdgeGuard)
  .middleware(Authentication) {}

/**
 * Per-Workspace notification overrides (ADR-0011). Session only; overrides are the caller's own.
 */
export class WorkspaceNotificationsGroup extends HttpApiGroup.make("workspaceNotifications")
  .add(
    HttpApiEndpoint.get("getPreferences", "/notification-preferences", {
      params: WorkspaceParams,
      success: WorkspaceNotificationPreferences,
      error: Errors,
    }).annotate(OpenApi.Summary, "Get my notification overrides for a workspace"),
  )
  .add(
    HttpApiEndpoint.patch("updatePreferences", "/notification-preferences", {
      params: WorkspaceParams,
      payload: WorkspaceNotificationPreferencesPatch,
      success: WorkspaceNotificationPreferences,
      error: [InvalidHttpError, ...Errors],
    }).annotate(OpenApi.Summary, "Update my notification overrides for a workspace"),
  )
  .prefix("/workspaces/:workspaceId")
  .middleware(WorkspaceMember)
  .middleware(SessionOnly)
  .middleware(EdgeGuard)
  .middleware(Authentication) {}

/**
 * Workspace webhooks (ADR-0011, ADR-0016): accessible via session, API key, CLI, or MCP with
 * `webhooks:read` / `webhooks:write` scopes and owner or admin role.
 */
export class WorkspaceWebhooksGroup extends HttpApiGroup.make("workspaceWebhooks")
  .add(
    HttpApiEndpoint.get("listWebhooks", "/webhooks", {
      params: WorkspaceParams,
      success: Webhooks,
      error: Errors,
    }).annotate(OpenApi.Summary, "List workspace webhooks"),
  )
  .add(
    HttpApiEndpoint.post("createWebhook", "/webhooks", {
      params: WorkspaceParams,
      payload: WebhookCreate,
      success: WebhookCreated,
      error: [InvalidHttpError, ...Errors],
    }).annotate(OpenApi.Summary, "Create a workspace webhook"),
  )
  .add(
    HttpApiEndpoint.patch("updateWebhook", "/webhooks/:webhookId", {
      params: WebhookParams,
      payload: WebhookPatch,
      success: WebhookView,
      error: [InvalidHttpError, NotFoundHttpError, ...Errors],
    }).annotate(OpenApi.Summary, "Update a workspace webhook"),
  )
  .add(
    HttpApiEndpoint.delete("deleteWebhook", "/webhooks/:webhookId", {
      params: WebhookParams,
      success: NoContent,
      error: [NotFoundHttpError, ...Errors],
    }).annotate(OpenApi.Summary, "Delete a workspace webhook"),
  )
  .add(
    HttpApiEndpoint.post("testWebhook", "/webhooks/:webhookId/test", {
      params: WebhookParams,
      success: WebhookTestResult,
      error: [NotFoundHttpError, ...Errors],
    }).annotate(OpenApi.Summary, "Send a signed test event to a workspace webhook"),
  )
  .add(
    HttpApiEndpoint.post("rotateWebhookSecret", "/webhooks/:webhookId/rotate-secret", {
      params: WebhookParams,
      payload: WebhookRotateInput,
      success: WebhookRotateResponse,
      error: [InvalidHttpError, NotFoundHttpError, ...Errors],
    }).annotate(OpenApi.Summary, "Rotate a workspace webhook signing secret"),
  )
  .add(
    HttpApiEndpoint.post(
      "expireWebhookPreviousSecret",
      "/webhooks/:webhookId/expire-previous-secret",
      {
        params: WebhookParams,
        success: WebhookView,
        error: [NotFoundHttpError, ...Errors],
      },
    ).annotate(OpenApi.Summary, "Expire a workspace webhook previous signing secret immediately"),
  )
  .add(
    HttpApiEndpoint.get("listWebhookDeliveries", "/webhooks/:webhookId/deliveries", {
      params: WebhookParams,
      query: PageQueryFields,
      success: WebhookDeliveriesPage,
      error: [InvalidHttpError, NotFoundHttpError, ...Errors],
    }).annotate(OpenApi.Summary, "List workspace webhook deliveries"),
  )
  .add(
    HttpApiEndpoint.post(
      "redeliverWebhookDelivery",
      "/webhooks/:webhookId/deliveries/:deliveryId/redeliver",
      {
        params: WebhookDeliveryParams,
        success: WebhookRedeliverResponse,
        error: [NotFoundHttpError, ...Errors],
      },
    ).annotate(OpenApi.Summary, "Redeliver a workspace webhook delivery"),
  )
  .prefix("/workspaces/:workspaceId")
  .middleware(WorkspaceMember)
  .middleware(EdgeGuard)
  .middleware(Authentication) {}
