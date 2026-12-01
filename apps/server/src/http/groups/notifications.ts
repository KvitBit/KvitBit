/**
 * `notifications` group handlers (ADR-0009 phase 1): the signed-in user's inbox, unread-count
 * polling with `ETag`/`If-None-Match`, preferences and the operator System Notices, read live from
 * `system_notices` (managed with `bun run notice`).
 */
import { Api, CurrentPrincipal } from "@kvitbit/api-contract";
import { Inbox, type InboxPage } from "@kvitbit/core";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as HttpEffect from "effect/http/HttpEffect";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";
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
    const sql = yield* SqlClient.SqlClient;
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
        Effect.provideService(activeNotices, SqlClient.SqlClient, sql),
      );
  }),
);
