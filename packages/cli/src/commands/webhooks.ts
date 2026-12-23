/** `kvitbit webhooks list|create|update|delete|test|rotate-secret|expire-previous|deliveries|redeliver`. */
import {
  CLI_GROUPS,
  type CliFlagSpec,
  WebhookCreate,
  WebhookCreated,
  WebhookDeliveriesPage,
  type WebhookDeliveryView,
  WebhookPatch,
  WebhookRedeliverResponse,
  WebhookRotateInput,
  WebhookRotateResponse,
  Webhooks,
  WebhookTestResult,
  WebhookView,
} from "@kvitbit/api-contract";
import { WebhookDeliveryId, WebhookId } from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import * as Console from "effect/Console";
import * as Command from "effect/cli/Command";
import * as Flag from "effect/cli/Flag";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Rec from "effect/Record";
import type * as Schema from "effect/Schema";
import * as Str from "effect/String";
import { decodeId } from "../api";
import { usageError } from "../errors";
import { decodeFlags, decodeInput, readOptionalJson } from "../input";
import { isJsonObject, renderRecord } from "../output";
import { intFlag, textArgument, textFlag } from "../spec";
import { inputFlag, inWorkspace, pageFlags, pageQuery } from "./common";

const { commands: spec } = CLI_GROUPS.webhooks;
const webhookId = decodeId(WebhookId);
const deliveryId = decodeId(WebhookDeliveryId);
const webhookArgument = textArgument(spec.delete.args.id);

const text = (flag: CliFlagSpec) => textFlag(flag).pipe(Flag.optional);
const enabledFlag = Flag.Literals(spec.update.flags.enabled.name, ["true", "false"]).pipe(
  Flag.withDescription(spec.update.flags.enabled.description),
  Flag.optional,
);

const SECRET_NOTE = "Save this signing secret now; it will not be shown again.";

const defined = (
  record: Readonly<Record<string, Option.Option<Schema.Json>>>,
): Readonly<Record<string, Schema.Json>> => Rec.getSomes(record);

const parseTopics = (raw: string): ReadonlyArray<string> =>
  Arr.filter(Arr.map(Str.split(raw, ","), Str.trim), Str.isNonEmpty);

const mergePayload = Effect.fn("cli.webhooks.mergePayload")(function* (
  input: Option.Option<string>,
  overrides: Readonly<Record<string, Option.Option<Schema.Json>>>,
) {
  const base = yield* readOptionalJson(input);
  if (!isJsonObject(base)) return yield* usageError("--input must be a JSON object.");
  return { ...base, ...defined(overrides) };
});

const formatWebhookRow = (webhook: WebhookView): string =>
  Arr.join([webhook.id, webhook.name, webhook.enabled ? "enabled" : "disabled", webhook.url], "  ");

const renderWebhookList = (items: ReadonlyArray<WebhookView>): string =>
  items.length === 0 ? "No webhooks." : Arr.join(Arr.map(items, formatWebhookRow), "\n");

const renderCreated = (created: WebhookCreated): string =>
  `${renderRecord({
    id: created.webhook.id,
    name: created.webhook.name,
    url: created.webhook.url,
    topics: [...created.webhook.topics],
    enabled: created.webhook.enabled,
    secret: created.secret,
  })}\n${SECRET_NOTE}`;

const renderRotated = (rotated: WebhookRotateResponse): string =>
  `${renderRecord({
    id: rotated.webhook.id,
    name: rotated.webhook.name,
    secret: rotated.secret,
    previousSecretExpiresAt: rotated.previousSecretExpiresAt,
  })}\n${SECRET_NOTE}`;

const formatDeliveryRow = (delivery: WebhookDeliveryView): string =>
  Arr.join(
    [
      delivery.id,
      delivery.topic,
      delivery.status,
      delivery.httpStatus === null ? "-" : String(delivery.httpStatus),
      `attempt ${delivery.attempt}`,
      delivery.createdAt,
    ],
    "  ",
  );

const renderDeliveriesPage = (page: WebhookDeliveriesPage): string => {
  const lines = page.items.length === 0 ? ["No results."] : Arr.map(page.items, formatDeliveryRow);
  return Arr.join(
    page.nextCursor === null ? lines : [...lines, `More results: --cursor ${page.nextCursor}`],
    "\n",
  );
};

const renderDelivery = (delivery: WebhookDeliveryView): string =>
  renderRecord({
    id: delivery.id,
    eventId: delivery.eventId,
    topic: delivery.topic,
    status: delivery.status,
    httpStatus: delivery.httpStatus,
    attempt: delivery.attempt,
    durationMs: delivery.durationMs,
    error: delivery.error,
    redeliveredFromId: delivery.redeliveredFromId,
    deliveredAt: delivery.deliveredAt,
    createdAt: delivery.createdAt,
  });

const list = Command.make(
  spec.list.name,
  {},
  Effect.fn("cli.webhooks.list")(function* () {
    const { json, print, client, workspaceId } = yield* inWorkspace();
    const result = yield* client.workspaceWebhooks.listWebhooks({ params: { workspaceId } });
    yield* json ? print.value(Webhooks)(result) : Console.log(renderWebhookList(result.webhooks));
  }),
).pipe(Command.withDescription(spec.list.description));

const createFlags = spec.create.flags;
const create = Command.make(
  spec.create.name,
  {
    name: text(createFlags.name),
    url: text(createFlags.url),
    topics: text(createFlags.topics),
    input: inputFlag.pipe(Flag.optional),
  },
  Effect.fn("cli.webhooks.create")(function* (flags) {
    const { json, print, client, workspaceId } = yield* inWorkspace();
    const raw = yield* mergePayload(flags.input, {
      name: flags.name,
      url: flags.url,
      topics: Option.map(flags.topics, (value): Schema.Json => parseTopics(value)),
    });
    const payload = yield* decodeInput(WebhookCreate)(raw);
    const created = yield* client.workspaceWebhooks.createWebhook({
      params: { workspaceId },
      payload,
    });
    yield* json ? print.value(WebhookCreated)(created) : Console.log(renderCreated(created));
  }),
).pipe(Command.withDescription(spec.create.description));

const updateFlags = spec.update.flags;
const update = Command.make(
  spec.update.name,
  {
    id: webhookArgument,
    name: text(updateFlags.name),
    url: text(updateFlags.url),
    topics: text(updateFlags.topics),
    enabled: enabledFlag,
    input: inputFlag.pipe(Flag.optional),
  },
  Effect.fn("cli.webhooks.update")(function* (flags) {
    const { print, client, workspaceId } = yield* inWorkspace();
    const decoded = yield* webhookId(flags.id);
    const raw = yield* mergePayload(flags.input, {
      name: flags.name,
      url: flags.url,
      topics: Option.map(flags.topics, (value): Schema.Json => parseTopics(value)),
      enabled: Option.map(flags.enabled, (value): Schema.Json => value === "true"),
    });
    const payload = yield* decodeInput(WebhookPatch)(raw);
    const updated = yield* client.workspaceWebhooks.updateWebhook({
      params: { workspaceId, webhookId: decoded },
      payload,
    });
    yield* print.value(WebhookView)(updated);
  }),
).pipe(Command.withDescription(spec.update.description));

const remove = Command.make(
  spec.delete.name,
  { id: webhookArgument },
  Effect.fn("cli.webhooks.delete")(function* ({ id }) {
    const { print, client, workspaceId } = yield* inWorkspace();
    const decoded = yield* webhookId(id);
    yield* client.workspaceWebhooks.deleteWebhook({ params: { workspaceId, webhookId: decoded } });
    yield* print.done({ id: decoded, deleted: true }, `Deleted webhook ${decoded}`);
  }),
).pipe(Command.withDescription(spec.delete.description));

const testWebhook = Command.make(
  spec.test.name,
  { id: webhookArgument },
  Effect.fn("cli.webhooks.test")(function* ({ id }) {
    const { print, client, workspaceId } = yield* inWorkspace();
    const decoded = yield* webhookId(id);
    const result = yield* client.workspaceWebhooks.testWebhook({
      params: { workspaceId, webhookId: decoded },
    });
    yield* print.value(WebhookTestResult)(result);
  }),
).pipe(Command.withDescription(spec.test.description));

const rotateSecret = Command.make(
  spec.rotateSecret.name,
  {
    id: webhookArgument,
    graceSeconds: intFlag(spec.rotateSecret.flags.graceSeconds).pipe(Flag.optional),
  },
  Effect.fn("cli.webhooks.rotateSecret")(function* ({ id, graceSeconds }) {
    const { json, print, client, workspaceId } = yield* inWorkspace();
    const decoded = yield* webhookId(id);
    const payload = yield* decodeFlags(WebhookRotateInput)(
      defined({ gracePeriodSeconds: graceSeconds }),
    );
    const rotated = yield* client.workspaceWebhooks.rotateWebhookSecret({
      params: { workspaceId, webhookId: decoded },
      payload,
    });
    yield* json ? print.value(WebhookRotateResponse)(rotated) : Console.log(renderRotated(rotated));
  }),
).pipe(Command.withDescription(spec.rotateSecret.description));

const expirePrevious = Command.make(
  spec.expirePrevious.name,
  { id: webhookArgument },
  Effect.fn("cli.webhooks.expirePrevious")(function* ({ id }) {
    const { print, client, workspaceId } = yield* inWorkspace();
    const decoded = yield* webhookId(id);
    const updated = yield* client.workspaceWebhooks.expireWebhookPreviousSecret({
      params: { workspaceId, webhookId: decoded },
    });
    yield* print.value(WebhookView)(updated);
  }),
).pipe(Command.withDescription(spec.expirePrevious.description));

const deliveries = Command.make(
  spec.deliveries.name,
  { id: webhookArgument, ...pageFlags },
  Effect.fn("cli.webhooks.deliveries")(function* ({ id, cursor, limit }) {
    const { json, print, client, workspaceId } = yield* inWorkspace();
    const decoded = yield* webhookId(id);
    const paging = yield* pageQuery({ cursor, limit });
    const page = yield* client.workspaceWebhooks.listWebhookDeliveries({
      params: { workspaceId, webhookId: decoded },
      query: paging,
    });
    yield* json
      ? print.value(WebhookDeliveriesPage)(page)
      : Console.log(renderDeliveriesPage(page));
  }),
).pipe(Command.withDescription(spec.deliveries.description));

const redeliver = Command.make(
  spec.redeliver.name,
  { id: webhookArgument, deliveryId: textArgument(spec.redeliver.args.deliveryId) },
  Effect.fn("cli.webhooks.redeliver")(function* ({ id, deliveryId: rawDeliveryId }) {
    const { json, print, client, workspaceId } = yield* inWorkspace();
    const decodedWebhookId = yield* webhookId(id);
    const decodedDeliveryId = yield* deliveryId(rawDeliveryId);
    const result = yield* client.workspaceWebhooks.redeliverWebhookDelivery({
      params: { workspaceId, webhookId: decodedWebhookId, deliveryId: decodedDeliveryId },
    });
    yield* json
      ? print.value(WebhookRedeliverResponse)(result)
      : Console.log(renderDelivery(result.delivery));
  }),
).pipe(Command.withDescription(spec.redeliver.description));

export const webhooks = Command.make(CLI_GROUPS.webhooks.name).pipe(
  Command.withDescription(CLI_GROUPS.webhooks.description),
  Command.withSubcommands([
    list,
    create,
    update,
    remove,
    testWebhook,
    rotateSecret,
    expirePrevious,
    deliveries,
    redeliver,
  ]),
);
