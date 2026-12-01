/**
 * Member Alerts inbox, notification preferences and the operator System Notice (ADR-0009
 * phase 1). Session only: web cookies and mobile bearer sessions; API Keys and MCP get 403.
 */

import {
  AlertSeverity,
  AlertTopic,
  Forbidden,
  Invalid,
  NotFound,
  NotificationChannel,
  NotificationId,
  Page,
  PushDeviceId,
  PushPlatform,
  Unavailable,
  WorkspaceId,
} from "@kvitbit/domain/contract";
import * as HttpApiEndpoint from "effect/http-api/HttpApiEndpoint";
import * as HttpApiGroup from "effect/http-api/HttpApiGroup";
import * as HttpApiSchema from "effect/http-api/HttpApiSchema";
import * as OpenApi from "effect/http-api/OpenApi";
import * as Schema from "effect/Schema";
import { NoContent, PageQueryFields } from "../http";
import { Authentication, EdgeGuard, SessionOnly } from "../security";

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

/** `If-None-Match` of the unread-count poll; a match answers 304 with no body. */
export const IfNoneMatchHeaders = Schema.Struct({
  "if-none-match": Schema.optional(Schema.String),
});
export const NotModified = HttpApiSchema.Empty(304);

export const MarkAllReadResult = Schema.Struct({ updated: Schema.Int });

export const NotificationPreferenceView = Schema.Struct({
  topic: AlertTopic,
  channel: NotificationChannel,
  enabled: Schema.Boolean,
  /** In-app rows of this topic are shown regardless; `enabled: false` is rejected. */
  mandatory: Schema.Boolean,
});

export const NotificationPreferences = Schema.Struct({
  preferences: Schema.Array(NotificationPreferenceView),
});

export const NotificationPreferencesPatch = Schema.Struct({
  preferences: Schema.NonEmptyArray(
    Schema.Struct({ topic: AlertTopic, channel: NotificationChannel, enabled: Schema.Boolean }),
  ),
});

export const SystemNoticeView = Schema.Struct({
  id: Schema.String,
  dismissible: Schema.Boolean,
  severity: Schema.Literals(["info", "warning", "critical"]),
  text: Schema.Struct({ cs: Schema.String, en: Schema.String }),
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

export const VapidPublicKey = Schema.Struct({
  enabled: Schema.Boolean,
  publicKey: Schema.NullOr(Schema.String),
});

const Errors = [Unavailable.schema, Forbidden.schema] as const;

export class NotificationsGroup extends HttpApiGroup.make("notifications")
  .add(
    HttpApiEndpoint.get("list", "/notifications", {
      query: {
        ...PageQueryFields,
        unread: Schema.optional(Schema.Literals(["true", "false"])),
      },
      success: NotificationPage,
      error: [Invalid.schema, ...Errors],
    }).annotate(OpenApi.Summary, "List my notifications"),
  )
  .add(
    HttpApiEndpoint.get("unreadCount", "/notifications/unread-count", {
      headers: IfNoneMatchHeaders,
      success: [UnreadCountView, NotModified],
      error: Errors,
    }).annotate(OpenApi.Summary, "Count my unread notifications"),
  )
  .add(
    HttpApiEndpoint.post("markRead", "/notifications/:id/read", {
      params: { id: NotificationId },
      success: NoContent,
      error: [NotFound.schema, ...Errors],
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
      error: [Invalid.schema, ...Errors],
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
      payload: PushDeviceRegistration,
      success: PushDeviceView,
      error: [Invalid.schema, ...Errors],
    }).annotate(OpenApi.Summary, "Register or refresh a push device"),
  )
  .add(
    HttpApiEndpoint.delete("revokePushDevice", "/account/push-devices/:id", {
      params: { id: PushDeviceId },
      success: NoContent,
      error: [NotFound.schema, ...Errors],
    }).annotate(OpenApi.Summary, "Remove a push device"),
  )
  .add(
    HttpApiEndpoint.post("testPushDevice", "/account/push-devices/:id/test", {
      params: { id: PushDeviceId },
      success: PushTestResult,
      error: [NotFound.schema, ...Errors],
    }).annotate(OpenApi.Summary, "Send a test push to a device"),
  )
  .add(
    HttpApiEndpoint.get("vapidPublicKey", "/push/vapid-public-key", {
      success: VapidPublicKey,
      error: Errors,
    }).annotate(OpenApi.Summary, "Get the Web Push VAPID public key"),
  )
  .middleware(SessionOnly)
  .middleware(EdgeGuard)
  .middleware(Authentication) {}
