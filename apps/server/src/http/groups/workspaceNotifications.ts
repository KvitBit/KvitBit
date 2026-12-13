/** `workspaceNotifications` group handlers (ADR-0011): own per-Workspace overrides and Workspace webhooks. */

import { Api, RequestCaller } from "@kvitbit/api-contract";
import { Webhooks, WorkspaceAlertPreferences } from "@kvitbit/core";
import * as Effect from "effect/Effect";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";

export const WorkspaceNotificationsGroupLive = HttpApiBuilder.group(
  Api,
  "workspaceNotifications",
  Effect.fnUntraced(function* (handlers) {
    const prefs = yield* WorkspaceAlertPreferences;
    const webhooks = yield* Webhooks;
    return handlers
      .handle("getPreferences", () =>
        RequestCaller.pipe(
          Effect.flatMap(prefs.get),
          Effect.map((preferences) => ({ preferences })),
        ),
      )
      .handle("updatePreferences", ({ payload }) =>
        RequestCaller.pipe(
          Effect.flatMap((caller) => prefs.set(caller, payload.preferences)),
          Effect.map((preferences) => ({ preferences })),
        ),
      )
      .handle("listWebhooks", () =>
        RequestCaller.pipe(
          Effect.flatMap(webhooks.list),
          Effect.map((list) => ({ webhooks: list })),
        ),
      )
      .handle("createWebhook", ({ payload }) =>
        Effect.flatMap(RequestCaller, (caller) => webhooks.create(caller, payload)),
      )
      .handle("updateWebhook", ({ params, payload }) =>
        Effect.flatMap(RequestCaller, (caller) =>
          webhooks.update(caller, params.webhookId, payload),
        ),
      )
      .handle("deleteWebhook", ({ params }) =>
        Effect.flatMap(RequestCaller, (caller) => webhooks.remove(caller, params.webhookId)),
      )
      .handle("testWebhook", ({ params }) =>
        Effect.flatMap(RequestCaller, (caller) => webhooks.test(caller, params.webhookId)),
      );
  }),
);
