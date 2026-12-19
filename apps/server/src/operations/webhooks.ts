/**
 * `workspaceWebhooks.*` operations (ADR-0011, ADR-0016) for MCP tools, mirroring
 * `http/groups/workspaceWebhooks.ts`. Create and rotate return a one-time secret that
 * `mcp/httpDispatch.ts` keeps out of `request_log`.
 */
import {
  PageQueryFields,
  WebhookCreate,
  WebhookPatch,
  WebhookRotateInput,
} from "@kvitbit/api-contract";
import type { Webhooks } from "@kvitbit/core";
import { WebhookDeliveryId, WebhookId } from "@kvitbit/domain/contract";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import {
  decodeParams,
  decodePayload,
  decodeQuery,
  type JsonOpEntry,
  jsonOp,
  WorkspaceParams,
} from "./runtime";

const WebhookParams = Schema.Struct({ ...WorkspaceParams, webhookId: WebhookId });
const WebhookDeliveryParams = Schema.Struct({
  ...WorkspaceParams,
  webhookId: WebhookId,
  deliveryId: WebhookDeliveryId,
});
const DeliveriesQuery = Schema.Struct(PageQueryFields);

export interface WebhookOpsDeps {
  readonly webhooks: Webhooks["Service"];
}

export const buildWebhookJsonOps = ({ webhooks }: WebhookOpsDeps): ReadonlyArray<JsonOpEntry> => [
  jsonOp({
    id: "workspaceWebhooks.listWebhooks",
    run: ({ caller }) => Effect.map(webhooks.list(caller), (list) => ({ webhooks: list })),
  }),
  jsonOp({
    id: "workspaceWebhooks.createWebhook",
    run: Effect.fnUntraced(function* ({ caller, payload }) {
      const input = yield* decodePayload({ schema: WebhookCreate, payload });
      return yield* webhooks.create(caller, input);
    }),
  }),
  jsonOp({
    id: "workspaceWebhooks.updateWebhook",
    run: Effect.fnUntraced(function* ({ caller, params, payload }) {
      const { webhookId } = yield* decodeParams({ schema: WebhookParams, params });
      const patch = yield* decodePayload({ schema: WebhookPatch, payload });
      return yield* webhooks.update(caller, webhookId, patch);
    }),
  }),
  jsonOp({
    id: "workspaceWebhooks.deleteWebhook",
    run: Effect.fnUntraced(function* ({ caller, params }) {
      const { webhookId } = yield* decodeParams({ schema: WebhookParams, params });
      return yield* webhooks.remove(caller, webhookId);
    }),
  }),
  jsonOp({
    id: "workspaceWebhooks.testWebhook",
    run: Effect.fnUntraced(function* ({ caller, params }) {
      const { webhookId } = yield* decodeParams({ schema: WebhookParams, params });
      return yield* webhooks.test(caller, webhookId);
    }),
  }),
  jsonOp({
    id: "workspaceWebhooks.rotateWebhookSecret",
    run: Effect.fnUntraced(function* ({ caller, params, payload }) {
      const { webhookId } = yield* decodeParams({ schema: WebhookParams, params });
      const input = yield* decodePayload({ schema: WebhookRotateInput, payload });
      return yield* webhooks.rotateSecret(caller, webhookId, input);
    }),
  }),
  jsonOp({
    id: "workspaceWebhooks.expireWebhookPreviousSecret",
    run: Effect.fnUntraced(function* ({ caller, params }) {
      const { webhookId } = yield* decodeParams({ schema: WebhookParams, params });
      return yield* webhooks.expirePreviousSecret(caller, webhookId);
    }),
  }),
  jsonOp({
    id: "workspaceWebhooks.listWebhookDeliveries",
    run: Effect.fnUntraced(function* ({ caller, params, query }) {
      const { webhookId } = yield* decodeParams({ schema: WebhookParams, params });
      const page = yield* decodeQuery({ schema: DeliveriesQuery, query });
      return yield* webhooks.listDeliveries(caller, webhookId, {
        limit: page.limit,
        cursor: page.cursor ?? null,
      });
    }),
  }),
  jsonOp({
    id: "workspaceWebhooks.redeliverWebhookDelivery",
    run: Effect.fnUntraced(function* ({ caller, params }) {
      const { webhookId, deliveryId } = yield* decodeParams({
        schema: WebhookDeliveryParams,
        params,
      });
      return yield* webhooks.redeliver(caller, webhookId, deliveryId);
    }),
  }),
];
