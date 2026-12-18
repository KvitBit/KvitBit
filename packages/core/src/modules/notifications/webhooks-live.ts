/**
 * `WebhooksLive` (ADR-0011, ADR-0016): owners and admins (`webhook.read` / `webhook.manage`)
 * manage Workspace webhooks, rotate signing secrets with a dual-signature grace window, inspect
 * 30-day delivery logs, and trigger manual redeliveries. Every mutation writes an AuditEntry
 * without secrets.
 */
import {
  AlertTopic,
  type Caller,
  Invalid,
  NotFound,
  WEBHOOK_TEST_TOPIC,
  WebhookDeliveryId,
  WebhookId,
  type WorkspaceId,
} from "@kvitbit/domain/contract";
import {
  type WebhookNotAccepted,
  type WebhookRejected,
  WebhookSecretCipher,
  WebhookSender,
  type WebhookSendResult,
} from "@kvitbit/domain/ports";
import * as EffectArray from "effect/Array";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import { authorizeInWorkspace } from "../../policy/Policy";
import { appendAudit } from "../../shared/audit";
import { orUnavailable } from "../../shared/errors";
import { type IdGenerator, newId } from "../../shared/ids";
import { CoreStore } from "../../store/CoreStore";
import {
  decodePayloadJson,
  describeFailure,
  encodePayloadJson,
  sendSigned,
  summarizeSendOutcome,
  testWebhookBody,
} from "./webhook-steps";
import {
  WEBHOOK_DELIVERIES_DEFAULT_LIMIT,
  WEBHOOK_DELIVERIES_MAX_LIMIT,
  WEBHOOK_ROTATE_GRACE_DEFAULT_SECONDS,
  WEBHOOK_ROTATE_GRACE_MAX_SECONDS,
  type WebhookCreateInput,
  type WebhookDeliveriesPage,
  type WebhookDeliveriesQuery,
  type WebhookDeliveryView,
  type WebhookPatchInput,
  type WebhookRedeliverResult,
  type WebhookRotateInput,
  type WebhookRotateResult,
  Webhooks,
  type WebhookTestResult,
  type WebhookView,
} from "./webhooks";
import { type WebhookDeliveryRecord, type WebhookRecord, WebhooksRepo } from "./webhooks-repo";

/** Source of new signing secrets; apps/server wires the adapter's 32-byte random generator. */
export class WebhookSecretGenerator extends Context.Service<
  WebhookSecretGenerator,
  { readonly generate: Effect.Effect<string> }
>()("@kvitbit/core/modules/notifications/webhooks-live/WebhookSecretGenerator") {}

interface Deps {
  readonly repo: WebhooksRepo["Service"];
  readonly cipher: WebhookSecretCipher["Service"];
  readonly secrets: WebhookSecretGenerator["Service"];
  readonly store: CoreStore["Service"];
  readonly context: Context.Context<CoreStore | IdGenerator | WebhookSender | WebhookSecretCipher>;
}

const READ_ACTION = "webhook.read";
const MANAGE_ACTION = "webhook.manage";

const isTopic = Schema.is(AlertTopic);
const nowUtc = DateTime.now;
const now = Effect.map(nowUtc, DateTime.formatIso);

// NotFound has no webhook entity kind; PushDevices reports missing rows the same way.
const notFound = (id: string) => NotFound.make({ entity: "Workspace", id });

const malformed = (path: ReadonlyArray<string | number>) =>
  Invalid.make({ issues: [{ path: [...path], code: "request.malformed" }] });

/** https with a host, else `Invalid` on `url`; the adapter re-checks addresses at send time. */
export const isHttpsUrl = (url: string): boolean => {
  if (!URL.canParse(url)) return false;
  const parsed = new URL(url);
  return parsed.protocol === "https:" && parsed.hostname !== "";
};

const checkUrl = (url: string | undefined) =>
  url === undefined || isHttpsUrl(url) ? Effect.void : Effect.fail(malformed(["url"]));

/** Validates `gracePeriodSeconds` (default 24h, 0 = immediate cutover, max 7 days). */
export const parseGracePeriodSeconds = (input?: WebhookRotateInput) => {
  const seconds = input?.gracePeriodSeconds ?? WEBHOOK_ROTATE_GRACE_DEFAULT_SECONDS;
  const valid =
    Number.isInteger(seconds) && seconds >= 0 && seconds <= WEBHOOK_ROTATE_GRACE_MAX_SECONDS;
  return valid ? Effect.succeed(seconds) : Effect.fail(malformed(["gracePeriodSeconds"]));
};

/** Computes the previous secret ciphertext + expiry ISO timestamp for a rotation. */
export const rotationGracePair = (input: {
  readonly previousCiphertext: string;
  readonly nowDt: DateTime.Utc;
  readonly graceSeconds: number;
}): {
  readonly previousSecretCiphertext: string | null;
  readonly previousSecretExpiresAt: string | null;
} =>
  input.graceSeconds === 0
    ? { previousSecretCiphertext: null, previousSecretExpiresAt: null }
    : {
        previousSecretCiphertext: input.previousCiphertext,
        previousSecretExpiresAt: input.nowDt.pipe(
          DateTime.addDuration(Duration.seconds(input.graceSeconds)),
          DateTime.formatIso,
        ),
      };

/** Parses delivery-list query pagination (`limit` 1..100, `cursor` = `createdAt~id`). */
export const parseDeliveryPageQuery = Effect.fn("parseDeliveryPageQuery")(function* (
  query?: WebhookDeliveriesQuery,
) {
  const limit = query?.limit ?? WEBHOOK_DELIVERIES_DEFAULT_LIMIT;
  if (!Number.isInteger(limit) || limit < 1 || limit > WEBHOOK_DELIVERIES_MAX_LIMIT) {
    return yield* malformed(["limit"]);
  }
  const cursor = query?.cursor ?? null;
  if (cursor === null) {
    const after: readonly [string, string] | null = null;
    return { limit, after };
  }
  const parts = Str.split(cursor, "~");
  const [createdAt, id] = parts;
  const valid =
    parts.length === 2 &&
    createdAt !== undefined &&
    Option.isSome(DateTime.make(createdAt)) &&
    Schema.is(WebhookDeliveryId)(id);
  if (!valid || createdAt === undefined || id === undefined) return yield* malformed(["cursor"]);
  return { limit, after: [createdAt, id] as const };
});

export const encodeDeliveryCursor = (row: { readonly createdAt: string; readonly id: string }) =>
  `${row.createdAt}~${row.id}`;

export const toDeliveryPage = (input: {
  readonly rows: ReadonlyArray<WebhookDeliveryView>;
  readonly limit: number;
}): WebhookDeliveriesPage => {
  const items = EffectArray.take(input.rows, input.limit);
  const last = EffectArray.last(items);
  const more = input.rows.length > input.limit;
  return {
    items,
    nextCursor: more && Option.isSome(last) ? encodeDeliveryCursor(last.value) : null,
  };
};

export const toView = (row: WebhookRecord): WebhookView => ({
  id: row.id,
  name: row.name,
  url: row.url,
  // A topic from a newer build is hidden, not failed (rows hold strings).
  topics: EffectArray.filter(row.topics, isTopic),
  enabled: row.enabled,
  previousSecretExpiresAt: row.previousSecretExpiresAt,
  lastDeliveredAt: row.lastDeliveredAt,
  lastError: row.lastError,
  createdAt: row.createdAt,
});

export const toDeliveryView = (row: WebhookDeliveryRecord): WebhookDeliveryView => ({
  id: row.id,
  eventId: row.eventId,
  topic: row.topic,
  status: row.status,
  httpStatus: row.httpStatus,
  attempt: row.attempt,
  durationMs: row.durationMs,
  error: row.error,
  redeliveredFromId: row.redeliveredFromId,
  deliveredAt: row.deliveredAt,
  createdAt: row.createdAt,
});

/** Audit-visible fields of a webhook: everything but the secret and delivery state. */
const auditFields = (row: WebhookRecord) => ({
  name: row.name,
  url: row.url,
  topics: row.topics,
  enabled: row.enabled,
});

type AuditFields = ReturnType<typeof auditFields>;

/** Topics compare as one string so the diff needs no deep equality. */
const comparable = (fields: AuditFields | null) =>
  fields === null ? null : { ...fields, topics: EffectArray.join(fields.topics, ",") };

const diff = (before: AuditFields | null, after: AuditFields | null) => {
  const keys = ["name", "url", "topics", "enabled"] as const;
  return EffectArray.flatMap(keys, (key) => {
    const b = before?.[key] ?? null;
    const a = after?.[key] ?? null;
    return comparable(before)?.[key] === comparable(after)?.[key]
      ? []
      : [{ path: `webhook.${key}`, before: b, after: a }];
  });
};

const audit = (
  caller: Caller,
  workspaceId: WorkspaceId,
  action: string,
  id: WebhookId,
  changes: ReturnType<typeof diff>,
) =>
  appendAudit(caller, {
    workspaceId,
    subject: { entity: "Workspace", id: workspaceId },
    action,
    revision: null,
    changes: [{ path: "webhook.id", before: null, after: id }, ...changes],
  });

const existing = (repo: Deps["repo"], workspaceId: WorkspaceId, id: WebhookId) =>
  Effect.flatMap(repo.find(workspaceId, id), (row) =>
    row.pipe(
      Effect.fromOption,
      Effect.mapError(() => notFound(id)),
    ),
  );

const DISABLED: WebhookTestResult = { delivered: false, status: null, error: "disabled" };

const notConfigured = malformed(["secret"]);

const encryptNewSecret = Effect.fn("encryptNewSecret")(function* (deps: Deps) {
  const secret = yield* deps.secrets.generate;
  // Production without KVITBIT_WEBHOOK_SECRET_ENCRYPTION_KEY: refuse, don't 500.
  const secretCiphertext = yield* deps.cipher
    .encrypt(secret)
    .pipe(Effect.catchDefect(() => Effect.fail(notConfigured)));
  return { secret, secretCiphertext };
});

const patched = (before: WebhookRecord, patch: WebhookPatchInput, at: string): WebhookRecord => ({
  ...before,
  name: patch.name ?? before.name,
  url: patch.url ?? before.url,
  topics: patch.topics === undefined ? before.topics : [...patch.topics],
  enabled: patch.enabled ?? before.enabled,
  updatedAt: at,
});

const listOp = ({ repo }: Deps) =>
  Effect.fn("Webhooks.list")(function* (caller: Caller) {
    const { workspaceId } = yield* authorizeInWorkspace(caller, READ_ACTION);
    const rows = yield* repo.list(workspaceId);
    return EffectArray.map(rows, toView);
  }, orUnavailable);

const createOp = (deps: Deps) =>
  Effect.fn("Webhooks.create")(
    function* (caller: Caller, input: WebhookCreateInput) {
      const { caller: member, workspaceId } = yield* authorizeInWorkspace(caller, MANAGE_ACTION);
      yield* checkUrl(input.url);
      const { secret, secretCiphertext } = yield* encryptNewSecret(deps);
      const at = yield* now;
      const row = yield* deps.store.transaction(
        Effect.gen(function* () {
          const id = yield* newId(WebhookId.make);
          const stored = yield* deps.repo.insert({
            id,
            workspaceId,
            name: input.name,
            url: input.url,
            secretCiphertext,
            previousSecretCiphertext: null,
            previousSecretExpiresAt: null,
            topics: [...input.topics],
            enabled: true,
            lastDeliveredAt: null,
            lastError: null,
            createdAt: at,
            updatedAt: at,
          });
          yield* audit(member, workspaceId, "webhook.create", id, diff(null, auditFields(stored)));
          return stored;
        }),
      );
      return { webhook: toView(row), secret };
    },
    Effect.provide(deps.context),
    orUnavailable,
  );

const updateOp = (deps: Deps) =>
  Effect.fn("Webhooks.update")(
    function* (caller: Caller, id: WebhookId, patch: WebhookPatchInput) {
      const { caller: member, workspaceId } = yield* authorizeInWorkspace(caller, MANAGE_ACTION);
      yield* checkUrl(patch.url);
      const at = yield* now;
      return yield* deps.store.transaction(
        Effect.gen(function* () {
          const before = yield* existing(deps.repo, workspaceId, id);
          const next = patched(before, patch, at);
          const stored = yield* deps.repo.update(next);
          if (Option.isNone(stored)) return yield* notFound(id);
          const changes = diff(auditFields(before), auditFields(stored.value));
          yield* audit(member, workspaceId, "webhook.update", id, changes);
          return toView(stored.value);
        }),
      );
    },
    Effect.provide(deps.context),
    orUnavailable,
  );

const removeOp = (deps: Deps) =>
  Effect.fn("Webhooks.remove")(
    function* (caller: Caller, id: WebhookId) {
      const { caller: member, workspaceId } = yield* authorizeInWorkspace(caller, MANAGE_ACTION);
      yield* deps.store.transaction(
        Effect.gen(function* () {
          const before = yield* existing(deps.repo, workspaceId, id);
          const removed = yield* deps.repo.remove(workspaceId, id);
          if (!removed) return yield* notFound(id);
          yield* audit(member, workspaceId, "webhook.delete", id, diff(auditFields(before), null));
        }),
      );
    },
    Effect.provide(deps.context),
    orUnavailable,
  );

/** Sends a signed `webhook.test` event; logs the delivery row and updates delivery state. */
const testOp = (deps: Deps) =>
  Effect.fn("Webhooks.test")(
    function* (caller: Caller, id: WebhookId) {
      const { caller: member, workspaceId } = yield* authorizeInWorkspace(caller, MANAGE_ACTION);
      const row = yield* existing(deps.repo, workspaceId, id);
      const sender = yield* WebhookSender;
      const eventId = yield* newId();
      const at = yield* now;
      const body = yield* testWebhookBody({ eventId, workspaceId, createdAt: at });
      const sent = sender.enabled ? yield* Effect.result(sendSigned(row, eventId, body)) : null;
      const summary = sent === null ? null : summarizeSendOutcome({ outcome: sent, at });
      const result = toTestResult(summary);
      yield* deps.store.transaction(
        persistTestOutcome({
          deps,
          member,
          workspaceId,
          id,
          eventId,
          body,
          at,
          summary,
          result,
        }),
      );
      return result;
    },
    Effect.provide(deps.context),
    orUnavailable,
  );

const rotateSecretOp = (deps: Deps) =>
  Effect.fn("Webhooks.rotateSecret")(
    function* (caller: Caller, id: WebhookId, input?: WebhookRotateInput) {
      const { caller: member, workspaceId } = yield* authorizeInWorkspace(caller, MANAGE_ACTION);
      const graceSeconds = yield* parseGracePeriodSeconds(input);
      const { secret, secretCiphertext } = yield* encryptNewSecret(deps);
      const nowDt = yield* nowUtc;
      const at = DateTime.formatIso(nowDt);
      const stored = yield* deps.store.transaction(
        Effect.gen(function* () {
          const before = yield* existing(deps.repo, workspaceId, id);
          const grace = rotationGracePair({
            previousCiphertext: before.secretCiphertext,
            nowDt,
            graceSeconds,
          });
          const updated = yield* deps.repo.rotateSecret({
            workspaceId,
            id,
            secretCiphertext,
            previousSecretCiphertext: grace.previousSecretCiphertext,
            previousSecretExpiresAt: grace.previousSecretExpiresAt,
            updatedAt: at,
          });
          if (Option.isNone(updated)) return yield* notFound(id);
          yield* audit(member, workspaceId, "webhook.rotate_secret", id, [
            {
              path: "webhook.previousSecretExpiresAt",
              before: before.previousSecretExpiresAt,
              after: updated.value.previousSecretExpiresAt,
            },
          ]);
          return updated.value;
        }),
      );
      return {
        webhook: toView(stored),
        secret,
        previousSecretExpiresAt: stored.previousSecretExpiresAt,
      } satisfies WebhookRotateResult;
    },
    Effect.provide(deps.context),
    orUnavailable,
  );

const expirePreviousSecretOp = (deps: Deps) =>
  Effect.fn("Webhooks.expirePreviousSecret")(
    function* (caller: Caller, id: WebhookId) {
      const { caller: member, workspaceId } = yield* authorizeInWorkspace(caller, MANAGE_ACTION);
      const at = yield* now;
      return yield* deps.store.transaction(
        Effect.gen(function* () {
          const before = yield* existing(deps.repo, workspaceId, id);
          const updated = yield* deps.repo.expirePreviousSecret(workspaceId, id, at);
          if (Option.isNone(updated)) return yield* notFound(id);
          yield* audit(member, workspaceId, "webhook.expire_previous_secret", id, [
            {
              path: "webhook.previousSecretExpiresAt",
              before: before.previousSecretExpiresAt,
              after: null,
            },
          ]);
          return toView(updated.value);
        }),
      );
    },
    Effect.provide(deps.context),
    orUnavailable,
  );

const listDeliveriesOp = (deps: Deps) =>
  Effect.fn("Webhooks.listDeliveries")(
    function* (caller: Caller, id: WebhookId, query?: WebhookDeliveriesQuery) {
      const { workspaceId } = yield* authorizeInWorkspace(caller, READ_ACTION);
      const page = yield* parseDeliveryPageQuery(query);
      yield* existing(deps.repo, workspaceId, id);
      const rows = yield* deps.repo.listDeliveries(workspaceId, id, {
        limit: page.limit + 1,
        after: page.after,
      });
      return toDeliveryPage({ rows: EffectArray.map(rows, toDeliveryView), limit: page.limit });
    },
    Effect.provide(deps.context),
    orUnavailable,
  );

const redeliverOp = (deps: Deps) =>
  Effect.fn("Webhooks.redeliver")(
    function* (caller: Caller, id: WebhookId, deliveryId: WebhookDeliveryId) {
      const { caller: member, workspaceId } = yield* authorizeInWorkspace(caller, MANAGE_ACTION);
      const row = yield* existing(deps.repo, workspaceId, id);
      const originalOpt = yield* deps.repo.findDelivery(workspaceId, id, deliveryId);
      if (Option.isNone(originalOpt)) return yield* notFound(deliveryId);
      const original = originalOpt.value;
      const sender = yield* WebhookSender;
      const body = yield* encodePayloadJson(original);
      const sent = sender.enabled
        ? yield* Effect.result(sendSigned(row, original.eventId, body))
        : null;
      const at = yield* now;
      const summary = summarizeOptionalSend(sent, at);
      const stored = yield* deps.store.transaction(
        persistRedeliverOutcome({
          deps,
          member,
          workspaceId,
          id,
          deliveryId,
          original,
          sent,
          summary,
          at,
        }),
      );
      return { delivery: toDeliveryView(stored) } satisfies WebhookRedeliverResult;
    },
    Effect.provide(deps.context),
    orUnavailable,
  );

function toTestResult(summary: ReturnType<typeof summarizeSendOutcome> | null): WebhookTestResult {
  if (summary === null) return DISABLED;
  return {
    delivered: summary.status === "delivered",
    status: summary.httpStatus,
    error: summary.error,
  };
}

function summarizeOptionalSend(
  sent: Result.Result<WebhookSendResult, WebhookRejected | WebhookNotAccepted> | null,
  at: string,
) {
  if (sent === null) {
    return {
      status: "failed" as const,
      httpStatus: null,
      durationMs: null,
      error: "disabled",
      deliveredAt: null,
    };
  }
  return summarizeSendOutcome({ outcome: sent, at });
}

function deliveryOutcomeOf(
  sent: Result.Result<WebhookSendResult, WebhookRejected | WebhookNotAccepted>,
  error: string | null,
  at: string,
) {
  if (Result.isSuccess(sent)) return { _tag: "Delivered" as const, at };
  return { _tag: "Failed" as const, at, error: error ?? describeFailure(sent.failure) };
}

function persistTestOutcome(input: {
  readonly deps: Deps;
  readonly member: Caller;
  readonly workspaceId: WorkspaceId;
  readonly id: WebhookId;
  readonly eventId: string;
  readonly body: string;
  readonly at: string;
  readonly summary: ReturnType<typeof summarizeSendOutcome> | null;
  readonly result: WebhookTestResult;
}) {
  return Effect.gen(function* () {
    if (input.summary !== null) {
      yield* input.deps.repo.insertDelivery({
        id: yield* newId(WebhookDeliveryId.make),
        workspaceId: input.workspaceId,
        webhookId: input.id,
        alertEventId: null,
        eventId: input.eventId,
        topic: WEBHOOK_TEST_TOPIC,
        status: input.summary.status,
        httpStatus: input.summary.httpStatus,
        attempt: 1,
        durationMs: input.summary.durationMs,
        payloadJson: decodePayloadJson(input.body),
        error: input.summary.error,
        redeliveredFromId: null,
        deliveredAt: input.summary.deliveredAt,
        createdAt: input.at,
      });
      yield* input.deps.repo.recordResult(
        input.workspaceId,
        input.id,
        input.result.delivered
          ? { _tag: "Delivered", at: input.at }
          : { _tag: "Failed", at: input.at, error: input.result.error ?? "unknown" },
      );
    }
    yield* audit(input.member, input.workspaceId, "webhook.test", input.id, [
      { path: "webhook.test.delivered", before: null, after: input.result.delivered },
    ]);
  });
}

function persistRedeliverOutcome(input: {
  readonly deps: Deps;
  readonly member: Caller;
  readonly workspaceId: WorkspaceId;
  readonly id: WebhookId;
  readonly deliveryId: WebhookDeliveryId;
  readonly original: WebhookDeliveryRecord;
  readonly sent: Result.Result<WebhookSendResult, WebhookRejected | WebhookNotAccepted> | null;
  readonly summary: ReturnType<typeof summarizeOptionalSend>;
  readonly at: string;
}) {
  return Effect.gen(function* () {
    const delivery = yield* input.deps.repo.insertDelivery({
      id: yield* newId(WebhookDeliveryId.make),
      workspaceId: input.workspaceId,
      webhookId: input.id,
      alertEventId: input.original.alertEventId,
      eventId: input.original.eventId,
      topic: input.original.topic,
      status: input.summary.status,
      httpStatus: input.summary.httpStatus,
      attempt: 1,
      durationMs: input.summary.durationMs,
      payloadJson: input.original.payloadJson,
      error: input.summary.error,
      redeliveredFromId: input.deliveryId,
      deliveredAt: input.summary.deliveredAt,
      createdAt: input.at,
    });
    if (input.sent !== null) {
      yield* input.deps.repo.recordResult(
        input.workspaceId,
        input.id,
        deliveryOutcomeOf(input.sent, input.summary.error, input.at),
      );
    }
    yield* audit(input.member, input.workspaceId, "webhook.redeliver", input.id, [
      { path: "webhook.redeliver.from", before: null, after: input.deliveryId },
      { path: "webhook.redeliver.status", before: null, after: delivery.status },
    ]);
    return delivery;
  });
}

export const WebhooksLive: Layer.Layer<
  Webhooks,
  never,
  | WebhooksRepo
  | WebhookSender
  | WebhookSecretCipher
  | WebhookSecretGenerator
  | IdGenerator
  | CoreStore
> = Layer.effect(
  Webhooks,
  Effect.gen(function* () {
    const deps: Deps = {
      repo: yield* WebhooksRepo,
      cipher: yield* WebhookSecretCipher,
      secrets: yield* WebhookSecretGenerator,
      store: yield* CoreStore,
      context: yield* Effect.context<
        CoreStore | IdGenerator | WebhookSender | WebhookSecretCipher
      >(),
    };
    return Webhooks.of({
      list: listOp(deps),
      create: createOp(deps),
      update: updateOp(deps),
      remove: removeOp(deps),
      test: testOp(deps),
      rotateSecret: rotateSecretOp(deps),
      expirePreviousSecret: expirePreviousSecretOp(deps),
      listDeliveries: listDeliveriesOp(deps),
      redeliver: redeliverOp(deps),
    });
  }),
);
