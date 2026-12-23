/**
 * `workspaceWebhooks` group handlers (ADR-0011, ADR-0016): Workspace webhooks, dual-signature
 * secret rotation, and 30-day delivery log with manual redeliver. Accessible via session, API key,
 * CLI, or MCP with `webhooks:read` / `webhooks:write` scopes and owner or admin role.
 */
import { Api, RequestCaller } from "@kvitbit/api-contract";
import { Webhooks } from "@kvitbit/core";
import * as Effect from "effect/Effect";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";

export const WorkspaceWebhooksGroupLive = HttpApiBuilder.group(
  Api,
  "workspaceWebhooks",
  Effect.fnUntraced(function* (handlers) {
    const webhooks = yield* Webhooks;
    return handlers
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
      )
      .handle("rotateWebhookSecret", ({ params, payload }) =>
        Effect.flatMap(RequestCaller, (caller) =>
          webhooks.rotateSecret(caller, params.webhookId, payload),
        ),
      )
      .handle("expireWebhookPreviousSecret", ({ params }) =>
        Effect.flatMap(RequestCaller, (caller) =>
          webhooks.expirePreviousSecret(caller, params.webhookId),
        ),
      )
      .handle("listWebhookDeliveries", ({ params, query }) =>
        Effect.flatMap(RequestCaller, (caller) =>
          webhooks.listDeliveries(caller, params.webhookId, {
            limit: query.limit,
            cursor: query.cursor ?? null,
          }),
        ),
      )
      .handle("redeliverWebhookDelivery", ({ params }) =>
        Effect.flatMap(RequestCaller, (caller) =>
          webhooks.redeliver(caller, params.webhookId, params.deliveryId),
        ),
      );
  }),
);
