/**
 * `notifications` group handlers (ADR-0009 phase 1): the signed-in user's inbox, unread-count
 * polling with `ETag`/`If-None-Match`, preferences and the operator System Notice.
 */
import { Api, CurrentPrincipal } from "@kvitbit/api-contract";
import { Inbox, type InboxPage } from "@kvitbit/core";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as HttpEffect from "effect/http/HttpEffect";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";
import { HttpConfig } from "../config";

const DEFAULT_LIMIT = 20;

const setHeader = (name: string, value: string) =>
  HttpEffect.appendPreResponseHandler((_request, response) =>
    Effect.succeed(HttpServerResponse.setHeader(response, name, value)),
  );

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

export const NotificationsGroupLive = HttpApiBuilder.group(
  Api,
  "notifications",
  Effect.fnUntraced(function* (handlers) {
    const inbox = yield* Inbox;
    const config = yield* HttpConfig;
    const user = Effect.map(CurrentPrincipal, (p) => ({ userId: p.userId }));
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
        Effect.map(Effect.flatMap(user, inbox.markAllRead), (updated) => ({ updated })),
      )
      .handle("getPreferences", () =>
        Effect.map(Effect.flatMap(user, inbox.preferences), (preferences) => ({ preferences })),
      )
      .handle("updatePreferences", ({ payload }) =>
        Effect.map(
          Effect.flatMap(user, (u) => inbox.setPreferences(u, payload.preferences)),
          (preferences) => ({ preferences }),
        ),
      )
      .handle("systemNotices", () =>
        Effect.succeed({ notices: config.systemNotice === null ? [] : [config.systemNotice] }),
      );
  }),
);
