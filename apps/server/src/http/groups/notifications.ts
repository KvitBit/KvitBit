/**
 * `notifications` group handlers (ADR-0009 phase 1): the signed-in user's inbox, unread-count
 * polling with `ETag`/`If-None-Match`, preferences and the operator System Notices, read live from
 * `system_notices` (managed with `bun run notice`); plus the ADR-0010 push device registry,
 * whose responses never carry a token.
 */

import { parseSubscription } from "@kvitbit/adapters/push";
import { Api, CurrentPrincipal, type PushDeviceView } from "@kvitbit/api-contract";
import { Inbox, type InboxPage, PersonalWebhooks, PushDevices } from "@kvitbit/core";
import {
  Invalid,
  type PersonalWebhookId,
  type PushDeviceId,
  type UserId,
  type WebhookDeliveryId,
} from "@kvitbit/domain/contract";
import { PushSender } from "@kvitbit/domain/ports";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as HttpEffect from "effect/http/HttpEffect";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

const DEFAULT_LIMIT = 20;

const NoticeRow = Schema.Struct({
  id: Schema.String,
  severity: Schema.Literals(["info", "warning", "critical"]),
  bodyCs: Schema.String,
  bodyEn: Schema.String,
  dismissible: Schema.Boolean,
});
const decodeNoticeRows = Schema.decodeUnknownEffect(Schema.Array(NoticeRow));

// Critical first (enum order info < warning < critical), newest first within a severity.
const activeNotices = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql`
    SELECT id::text AS id, severity::text AS severity, body_cs AS "bodyCs", body_en AS "bodyEn",
      dismissible
    FROM system_notices
    WHERE starts_at <= now() AND (ends_at IS NULL OR ends_at > now())
    ORDER BY system_notices.severity DESC, created_at DESC`;
  const notices = yield* decodeNoticeRows(rows);
  return {
    notices: Arr.map(notices, (n) => ({
      id: n.id,
      severity: n.severity,
      dismissible: n.dismissible,
      text: { cs: n.bodyCs, en: n.bodyEn },
    })),
  };
}).pipe(
  Effect.catchCause((cause) =>
    Effect.as(Effect.logWarning("System notices read failed", cause), { notices: [] }),
  ),
);

const setHeader = (name: string, value: string) =>
  HttpEffect.appendPreResponseHandler((_request, response) =>
    response.pipe(HttpServerResponse.setHeader(name, value), Effect.succeed),
  );

const toDeviceView = (row: {
  readonly id: PushDeviceView["id"];
  readonly platform: PushDeviceView["platform"];
  readonly deviceLabel: string;
  readonly lastSeenAt: string;
}): PushDeviceView => ({
  id: row.id,
  platform: row.platform,
  deviceLabel: row.deviceLabel,
  lastSeenAt: row.lastSeenAt,
});

const toPage = (page: InboxPage) => ({
  nextCursor: page.nextCursor,
  items: Arr.map(page.items, (row) => ({
    id: row.id,
    workspaceId: row.workspaceId,
    topic: row.topic,
    severity: row.severity,
    params: row.params,
    resource:
      row.resourceType === null || row.resourceId === null
        ? null
        : { type: row.resourceType, id: row.resourceId },
    readAt: row.readAt,
    createdAt: row.createdAt,
  })),
});

// A Web Push endpoint must be a known push service (SSRF guard, see parseSubscription).
const undeliverableSubscription = Invalid.make({
  issues: [{ path: ["token"], code: "request.malformed" }],
});

const currentUserId = Effect.map(CurrentPrincipal, (p) => p.userId);

/** ADR-0010 push device handlers; tokens go in, only `PushDeviceView`s come out. */
const pushHandlers = (devices: PushDevices["Service"], sender: PushSender["Service"]) => ({
  list: () =>
    currentUserId.pipe(
      Effect.flatMap(devices.list),
      Effect.map((rows) => ({
        devices: Arr.map(rows, toDeviceView),
      })),
    ),
  register: Effect.fn("PushDevicesHttp.register")(function* ({
    payload,
  }: {
    readonly payload: Parameters<PushDevices["Service"]["register"]>[1];
  }) {
    if (payload.platform === "web_push" && Option.isNone(parseSubscription(payload.token))) {
      return yield* undeliverableSubscription;
    }
    const userId = yield* currentUserId;
    const row = yield* devices.register(userId, payload);
    return toDeviceView(row);
  }),
  revoke: ({ params }: { readonly params: { readonly id: PushDeviceId } }) =>
    Effect.flatMap(currentUserId, (userId) => devices.revoke(userId, params.id)),
  sendTest: ({ params }: { readonly params: { readonly id: PushDeviceId } }) =>
    Effect.flatMap(CurrentPrincipal, (p) => devices.sendTest(p.userId, params.id, p.locale)),
  vapidPublicKey: () =>
    Effect.succeed({
      enabled: sender.enabled,
      publicKey: sender.vapidPublicKey,
      transports: sender.transports,
    }),
});

/** ADR-0016 account-wide personal webhook handlers (session only). */
const personalWebhookHandlers = (
  personalWebhooks: PersonalWebhooks["Service"],
  user: Effect.Effect<{ readonly userId: UserId }, never, CurrentPrincipal>,
) => ({
  list: () =>
    user.pipe(
      Effect.flatMap(personalWebhooks.list),
      Effect.map((webhooks) => ({ webhooks })),
    ),
  create: ({
    payload,
  }: {
    readonly payload: Parameters<PersonalWebhooks["Service"]["create"]>[1];
  }) => Effect.flatMap(user, (u) => personalWebhooks.create(u, payload)),
  update: ({
    params,
    payload,
  }: {
    readonly params: { readonly webhookId: PersonalWebhookId };
    readonly payload: Parameters<PersonalWebhooks["Service"]["update"]>[2];
  }) => Effect.flatMap(user, (u) => personalWebhooks.update(u, params.webhookId, payload)),
  remove: ({ params }: { readonly params: { readonly webhookId: PersonalWebhookId } }) =>
    Effect.flatMap(user, (u) => personalWebhooks.remove(u, params.webhookId)),
  test: ({ params }: { readonly params: { readonly webhookId: PersonalWebhookId } }) =>
    Effect.flatMap(user, (u) => personalWebhooks.test(u, params.webhookId)),
  rotateSecret: ({
    params,
    payload,
  }: {
    readonly params: { readonly webhookId: PersonalWebhookId };
    readonly payload: Parameters<PersonalWebhooks["Service"]["rotateSecret"]>[2];
  }) => Effect.flatMap(user, (u) => personalWebhooks.rotateSecret(u, params.webhookId, payload)),
  expirePreviousSecret: ({
    params,
  }: {
    readonly params: { readonly webhookId: PersonalWebhookId };
  }) => Effect.flatMap(user, (u) => personalWebhooks.expirePreviousSecret(u, params.webhookId)),
  listDeliveries: ({
    params,
    query,
  }: {
    readonly params: { readonly webhookId: PersonalWebhookId };
    readonly query: { readonly cursor?: string | undefined; readonly limit?: number | undefined };
  }) =>
    Effect.flatMap(user, (u) =>
      personalWebhooks.listDeliveries(u, params.webhookId, {
        limit: query.limit,
        cursor: query.cursor ?? null,
      }),
    ),
  redeliver: ({
    params,
  }: {
    readonly params: {
      readonly webhookId: PersonalWebhookId;
      readonly deliveryId: WebhookDeliveryId;
    };
  }) =>
    Effect.flatMap(user, (u) => personalWebhooks.redeliver(u, params.webhookId, params.deliveryId)),
});

export const NotificationsGroupLive = HttpApiBuilder.group(
  Api,
  "notifications",
  Effect.fnUntraced(function* (handlers) {
    const inbox = yield* Inbox;
    const devices = yield* PushDevices;
    const pushSender = yield* PushSender;
    const personalWebhooks = yield* PersonalWebhooks;
    const push = pushHandlers(devices, pushSender);
    const sql = yield* SqlClient.SqlClient;
    const user = Effect.map(CurrentPrincipal, (p) => ({ userId: p.userId }));
    const personal = personalWebhookHandlers(personalWebhooks, user);
    return handlers
      .handle(
        "list",
        Effect.fnUntraced(function* ({ query }) {
          const u = yield* user;
          const page = yield* inbox.list(u, {
            unreadOnly: query.unread === "true",
            limit: query.limit ?? DEFAULT_LIMIT,
            cursor: query.cursor ?? null,
          });
          return toPage(page);
        }),
      )
      .handle(
        "unreadCount",
        Effect.fnUntraced(function* ({ headers }) {
          const u = yield* user;
          const unread = yield* inbox.unreadCount(u);
          const etag = `"${unread.tag}"`;
          yield* setHeader("etag", etag);
          yield* setHeader("cache-control", "private, no-cache");
          return headers["if-none-match"] === etag ? undefined : { count: unread.count };
        }),
      )
      .handle("markRead", ({ params }) => Effect.flatMap(user, (u) => inbox.markRead(u, params.id)))
      .handle("markAllRead", () =>
        user.pipe(
          Effect.flatMap(inbox.markAllRead),
          Effect.map((updated) => ({ updated })),
        ),
      )
      .handle("getPreferences", () => Effect.flatMap(user, inbox.preferences))
      .handle("updatePreferences", ({ payload }) =>
        Effect.flatMap(user, (u) => inbox.setPreferences(u, payload)),
      )
      .handle("systemNotices", () => Effect.provideService(activeNotices, SqlClient.SqlClient, sql))
      .handle("listPushDevices", push.list)
      .handle("registerPushDevice", push.register)
      .handle("revokePushDevice", push.revoke)
      .handle("testPushDevice", push.sendTest)
      .handle("vapidPublicKey", push.vapidPublicKey)
      .handle("listPersonalWebhooks", personal.list)
      .handle("createPersonalWebhook", personal.create)
      .handle("updatePersonalWebhook", personal.update)
      .handle("deletePersonalWebhook", personal.remove)
      .handle("testPersonalWebhook", personal.test)
      .handle("rotatePersonalWebhookSecret", personal.rotateSecret)
      .handle("expirePersonalWebhookPreviousSecret", personal.expirePreviousSecret)
      .handle("listPersonalWebhookDeliveries", personal.listDeliveries)
      .handle("redeliverPersonalWebhookDelivery", personal.redeliver);
  }),
);
