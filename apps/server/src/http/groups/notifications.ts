/**
 * `notifications` group handlers (ADR-0009 phase 1): the signed-in user's inbox, unread-count
 * polling with `ETag`/`If-None-Match`, preferences and the operator System Notices, read live from
 * `system_notices` (managed with `bun run notice`); plus the ADR-0010 push device registry,
 * whose responses never carry a token.
 */

import { parseSubscription } from "@kvitbit/adapters/push";
import { Api, CurrentPrincipal, type PushDeviceView } from "@kvitbit/api-contract";
import {
  Inbox,
  type InboxPage,
  PersonalWebhooks,
  PushDevices,
  SystemNoticesRepo,
} from "@kvitbit/core";
import {
  Invalid,
  type PersonalWebhookId,
  type PushDeviceId,
  type UserId,
  type WebhookDeliveryId,
} from "@kvitbit/domain/contract";
import { PushSender } from "@kvitbit/domain/ports";
import { CryptoHasher } from "bun";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as HttpEffect from "effect/http/HttpEffect";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";
import * as Option from "effect/Option";
import * as Rec from "effect/Record";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";

const DEFAULT_LIMIT = 20;
const NOTICE_LOCALES = ["cs", "en", "pl", "sk", "uk", "vi"] as const;
const CanonicalNotice = Schema.fromJsonString(
  Schema.Struct({
    severity: Schema.String,
    text: Schema.Record(Schema.String, Schema.String),
  }),
);
const encodeCanonicalNotice = Schema.encodeEffect(CanonicalNotice);

const noticeVersion = (severity: string, text: Readonly<Record<string, string | undefined>>) => {
  const entries = Arr.filterMap(NOTICE_LOCALES, (locale) => {
    const body = text[locale];
    return body === undefined ? Result.failVoid : Result.succeed([locale, body] as const);
  });
  return encodeCanonicalNotice({ severity, text: Rec.fromEntries(entries) }).pipe(
    Effect.map((canonical) => Str.slice(0, 16)(CryptoHasher.hash("sha256", canonical, "hex"))),
    Effect.orDie,
  );
};

const activeNotices = (repo: SystemNoticesRepo["Service"]) =>
  repo.listActive().pipe(
    Effect.flatMap((notices) =>
      Effect.forEach(
        notices,
        (n) =>
          Effect.map(noticeVersion(n.severity, n.bodies), (version) => ({
            id: n.id,
            version,
            severity: n.severity,
            dismissible: n.dismissible,
            text: n.bodies,
          })),
        { concurrency: 1 },
      ),
    ),
    Effect.map((notices) => ({ notices })),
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
    const notices = yield* SystemNoticesRepo;
    const personalWebhooks = yield* PersonalWebhooks;
    const push = pushHandlers(devices, pushSender);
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
      .handle("systemNotices", () => activeNotices(notices))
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
