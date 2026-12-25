/**
 * `PersonalWebhooksLive` (ADR-0016 §4): account-scoped personal webhooks owned by `user.userId`.
 * Validates HTTPS URLs and `workspaceFilterIds` against the user's live memberships; supports
 * dual-signature secret rotation, 90-day delivery history from `notification_deliveries`, and
 * manual redeliver with live J3 membership/role/filter and SSRF re-checks.
 */
import {
  AlertTopic,
  Invalid,
  NotFound,
  NotificationDeliveryId,
  PersonalWebhookId,
  type UserId,
  WebhookDeliveryId,
  type WorkspaceId,
} from "@kvitbit/domain/contract";
import { WebhookSecretCipher, WebhookSender } from "@kvitbit/domain/ports";
import * as EffectArray from "effect/Array";
import type * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import { orUnavailable } from "../../shared/errors";
import { type IdGenerator, newId } from "../../shared/ids";
import { CoreStore } from "../../store/CoreStore";
import { WorkspacesRepo } from "../workspaces/repo";
import type { InboxUser } from "./inbox";
import {
  type PersonalWebhookCreateInput,
  type PersonalWebhookPatchInput,
  type PersonalWebhookRotateResult,
  PersonalWebhooks,
  type PersonalWebhookView,
} from "./personal-webhooks";
import {
  type PersonalWebhookDeliveryRow,
  type PersonalWebhookRecord,
  PersonalWebhooksRepo,
} from "./personal-webhooks-repo";
import { NotificationsRepo } from "./repo";
import { TOPIC_POLICY, targets } from "./topics";
import {
  describeFailure,
  sendSigned,
  summarizeSendOutcome,
  testWebhookBody,
  webhookBody,
} from "./webhook-steps";
import type {
  WebhookDeliveriesQuery,
  WebhookDeliveryView,
  WebhookRedeliverResult,
  WebhookRotateInput,
  WebhookTestResult,
} from "./webhooks";
import {
  isHttpsUrl,
  parseDeliveryPageQuery,
  parseGracePeriodSeconds,
  rotationGracePair,
  toDeliveryPage,
  WebhookSecretGenerator,
} from "./webhooks-live";
import type { WebhookDeliveryLogStatus } from "./webhooks-repo";

interface Deps {
  readonly repo: PersonalWebhooksRepo["Service"];
  readonly workspaces: WorkspacesRepo["Service"];
  readonly notifications: NotificationsRepo["Service"];
  readonly cipher: WebhookSecretCipher["Service"];
  readonly secrets: WebhookSecretGenerator["Service"];
  readonly store: CoreStore["Service"];
  readonly context: Context.Context<CoreStore | IdGenerator | WebhookSender | WebhookSecretCipher>;
}

const isTopic = Schema.is(AlertTopic);
const nowUtc = DateTime.now;
const now = Effect.map(nowUtc, DateTime.formatIso);

const notFound = (id: string) => NotFound.make({ entity: "Workspace", id });
const malformed = (path: ReadonlyArray<string | number>) =>
  Invalid.make({ issues: [{ path: [...path], code: "request.malformed" }] });

const checkUrl = (url: string | undefined) =>
  url === undefined || isHttpsUrl(url) ? Effect.void : Effect.fail(malformed(["url"]));

const checkTopics = (topics: ReadonlyArray<AlertTopic> | undefined) =>
  topics === undefined || topics.length > 0 ? Effect.void : Effect.fail(malformed(["topics"]));

const validateWorkspaceFilter = Effect.fn("PersonalWebhooks.validateWorkspaceFilter")(function* (
  workspaces: WorkspacesRepo["Service"],
  userId: UserId,
  filter: ReadonlyArray<WorkspaceId> | null | undefined,
) {
  if (filter === undefined || filter === null) return filter;
  const memberships = yield* workspaces.listMembershipsOfUser(userId);
  const live = new Set(
    EffectArray.filterMap(memberships, (m) =>
      m.removedAt === null ? Result.succeed(m.workspaceId) : Result.failVoid,
    ),
  );
  for (const wsId of filter) {
    if (!live.has(wsId)) return yield* malformed(["workspaceFilterIds"]);
  }
  return EffectArray.dedupe(filter);
});

const encryptNewSecret = Effect.fn("encryptNewSecret")(function* (deps: Deps) {
  const secret = yield* deps.secrets.generate;
  const secretCiphertext = yield* deps.cipher
    .encrypt(secret)
    .pipe(
      Effect.catchDefect((defect) =>
        Effect.logError("Personal webhook secret did not encrypt", defect).pipe(
          Effect.andThen(Effect.fail(malformed(["secret"]))),
        ),
      ),
    );
  return { secret, secretCiphertext };
});

const existing = (repo: Deps["repo"], userId: UserId, id: PersonalWebhookId) =>
  Effect.flatMap(repo.findOwn(userId, id), (row) => Effect.fromOption(row, () => notFound(id)));

const toPersonalWebhookView = (row: PersonalWebhookRecord): PersonalWebhookView => ({
  id: row.id,
  name: row.name,
  url: row.url,
  workspaceFilterIds: row.workspaceFilterIds === null ? null : [...row.workspaceFilterIds],
  topics: EffectArray.filter(row.topics, isTopic),
  enabled: row.enabled,
  previousSecretExpiresAt: row.previousSecretExpiresAt,
  lastDeliveredAt: row.lastDeliveredAt,
  lastError: row.lastError,
  createdAt: row.createdAt,
  updatedAt: row.updatedAt,
});

const deliveryStatusOf = (row: PersonalWebhookDeliveryRow): WebhookDeliveryLogStatus => {
  if (row.status === "sent") return "delivered";
  if (row.lastError !== null && Str.startsWith("rejected:")(row.lastError)) return "rejected";
  return "failed";
};

const parseHttpStatus = (lastError: string | null): number | null => {
  if (lastError === null || !Str.startsWith("http_")(lastError)) return null;
  const parsed = Number(Str.slice("http_".length)(lastError));
  return Number.isInteger(parsed) ? parsed : null;
};

const toPersonalDeliveryView = (row: PersonalWebhookDeliveryRow): WebhookDeliveryView => ({
  id: WebhookDeliveryId.make(row.id),
  eventId: row.alertEventId,
  topic: row.topic,
  status: deliveryStatusOf(row),
  httpStatus: parseHttpStatus(row.lastError),
  attempt: Math.max(1, row.attempts),
  durationMs: null,
  error: row.lastError,
  redeliveredFromId: null,
  deliveredAt: row.sentAt,
  createdAt: row.createdAt,
});

const DISABLED: WebhookTestResult = { delivered: false, status: null, error: "disabled" };

const listOp = ({ repo }: Deps) =>
  Effect.fn("PersonalWebhooks.list")(function* (user: InboxUser) {
    const rows = yield* repo.listForUser(user.userId);
    return EffectArray.map(rows, toPersonalWebhookView);
  }, orUnavailable);

const createOp = (deps: Deps) =>
  Effect.fn("PersonalWebhooks.create")(
    function* (user: InboxUser, input: PersonalWebhookCreateInput) {
      yield* checkUrl(input.url);
      yield* checkTopics(input.topics);
      const workspaceFilterIds =
        (yield* validateWorkspaceFilter(deps.workspaces, user.userId, input.workspaceFilterIds)) ??
        null;
      const { secret, secretCiphertext } = yield* encryptNewSecret(deps);
      const at = yield* now;
      const id = yield* newId(PersonalWebhookId.make);
      const stored = yield* deps.repo.insert({
        id,
        userId: user.userId,
        name: input.name,
        url: input.url,
        secretCiphertext,
        previousSecretCiphertext: null,
        previousSecretExpiresAt: null,
        workspaceFilterIds,
        topics: [...input.topics],
        enabled: true,
        lastDeliveredAt: null,
        lastError: null,
        createdAt: at,
        updatedAt: at,
      });
      return { webhook: toPersonalWebhookView(stored), secret };
    },
    Effect.provide(deps.context),
    orUnavailable,
  );

const updateOp = (deps: Deps) =>
  Effect.fn("PersonalWebhooks.update")(
    function* (user: InboxUser, id: PersonalWebhookId, patch: PersonalWebhookPatchInput) {
      yield* checkUrl(patch.url);
      yield* checkTopics(patch.topics);
      const validatedFilter = yield* validateWorkspaceFilter(
        deps.workspaces,
        user.userId,
        patch.workspaceFilterIds,
      );
      const before = yield* existing(deps.repo, user.userId, id);
      const at = yield* now;
      const stored = yield* deps.repo.update({
        ...before,
        name: patch.name ?? before.name,
        url: patch.url ?? before.url,
        workspaceFilterIds:
          validatedFilter === undefined ? before.workspaceFilterIds : validatedFilter,
        topics: patch.topics === undefined ? before.topics : [...patch.topics],
        enabled: patch.enabled ?? before.enabled,
        updatedAt: at,
      });
      if (Option.isNone(stored)) return yield* notFound(id);
      return toPersonalWebhookView(stored.value);
    },
    Effect.provide(deps.context),
    orUnavailable,
  );

const removeOp = (deps: Deps) =>
  Effect.fn("PersonalWebhooks.remove")(
    function* (user: InboxUser, id: PersonalWebhookId) {
      const removed = yield* deps.repo.remove(user.userId, id);
      if (!removed) return yield* notFound(id);
    },
    Effect.provide(deps.context),
    orUnavailable,
  );

const testOp = (deps: Deps) =>
  Effect.fn("PersonalWebhooks.test")(
    function* (user: InboxUser, id: PersonalWebhookId) {
      const row = yield* existing(deps.repo, user.userId, id);
      const sender = yield* WebhookSender;
      const eventId = yield* newId();
      const at = yield* now;
      const body = yield* testWebhookBody({ eventId, workspaceId: "personal", createdAt: at });
      const sent = sender.enabled ? yield* Effect.result(sendSigned(row, eventId, body)) : null;
      const summary = sent === null ? null : summarizeSendOutcome({ outcome: sent, at });
      const result: WebhookTestResult =
        summary === null
          ? DISABLED
          : {
              delivered: summary.status === "delivered",
              status: summary.httpStatus,
              error: summary.error,
            };
      if (summary !== null) {
        yield* deps.repo.recordResult(
          user.userId,
          id,
          result.delivered
            ? { _tag: "Delivered", at }
            : { _tag: "Failed", at, error: result.error ?? "unknown" },
        );
      }
      return result;
    },
    Effect.provide(deps.context),
    orUnavailable,
  );

const rotateSecretOp = (deps: Deps) =>
  Effect.fn("PersonalWebhooks.rotateSecret")(
    function* (user: InboxUser, id: PersonalWebhookId, input?: WebhookRotateInput) {
      const graceSeconds = yield* parseGracePeriodSeconds(input);
      const before = yield* existing(deps.repo, user.userId, id);
      const { secret, secretCiphertext } = yield* encryptNewSecret(deps);
      const nowDt = yield* nowUtc;
      const at = DateTime.formatIso(nowDt);
      const grace = rotationGracePair({
        previousCiphertext: before.secretCiphertext,
        nowDt,
        graceSeconds,
      });
      const updated = yield* deps.repo.rotateSecret({
        userId: user.userId,
        id,
        secretCiphertext,
        previousSecretCiphertext: grace.previousSecretCiphertext,
        previousSecretExpiresAt: grace.previousSecretExpiresAt,
        updatedAt: at,
      });
      if (Option.isNone(updated)) return yield* notFound(id);
      return {
        webhook: toPersonalWebhookView(updated.value),
        secret,
        previousSecretExpiresAt: updated.value.previousSecretExpiresAt,
      } satisfies PersonalWebhookRotateResult;
    },
    Effect.provide(deps.context),
    orUnavailable,
  );

const expirePreviousSecretOp = (deps: Deps) =>
  Effect.fn("PersonalWebhooks.expirePreviousSecret")(
    function* (user: InboxUser, id: PersonalWebhookId) {
      yield* existing(deps.repo, user.userId, id);
      const at = yield* now;
      const updated = yield* deps.repo.expirePreviousSecret(user.userId, id, at);
      if (Option.isNone(updated)) return yield* notFound(id);
      return toPersonalWebhookView(updated.value);
    },
    Effect.provide(deps.context),
    orUnavailable,
  );

const listDeliveriesOp = (deps: Deps) =>
  Effect.fn("PersonalWebhooks.listDeliveries")(
    function* (user: InboxUser, id: PersonalWebhookId, query?: WebhookDeliveriesQuery) {
      const page = yield* parseDeliveryPageQuery(query);
      yield* existing(deps.repo, user.userId, id);
      const rows = yield* deps.repo.listDeliveriesForWebhook(user.userId, id, {
        limit: page.limit + 1,
        after: page.after,
      });
      return toDeliveryPage({
        rows: EffectArray.map(rows, toPersonalDeliveryView),
        limit: page.limit,
      });
    },
    Effect.provide(deps.context),
    orUnavailable,
  );

const loadRedeliverEvent = Effect.fn("PersonalWebhooks.loadRedeliverEvent")(function* (
  deps: Deps,
  user: InboxUser,
  hook: PersonalWebhookRecord,
  original: PersonalWebhookDeliveryRow,
  deliveryId: WebhookDeliveryId,
) {
  if (hook.workspaceFilterIds !== null && !hook.workspaceFilterIds.includes(original.workspaceId)) {
    return yield* notFound(deliveryId);
  }
  const membership = yield* deps.workspaces.findMembership(original.workspaceId, user.userId);
  if (Option.isNone(membership)) return yield* notFound(deliveryId);
  const event = yield* deps.store.transaction(
    deps.notifications.lockEvent(original.workspaceId, original.alertEventId),
  );
  if (!isTopic(event.topic)) return yield* notFound(deliveryId);
  const policy = TOPIC_POLICY[event.topic];
  if (!targets({ policy, member: membership.value, actorUserId: event.actorUserId })) {
    return yield* notFound(deliveryId);
  }
  return event;
});

const redeliverOp = (deps: Deps) =>
  Effect.fn("PersonalWebhooks.redeliver")(
    function* (user: InboxUser, id: PersonalWebhookId, deliveryId: WebhookDeliveryId) {
      const hook = yield* existing(deps.repo, user.userId, id);
      const originalOpt = yield* deps.repo.findDeliveryForWebhook(
        user.userId,
        id,
        NotificationDeliveryId.make(deliveryId),
      );
      if (Option.isNone(originalOpt)) return yield* notFound(deliveryId);
      const event = yield* loadRedeliverEvent(deps, user, hook, originalOpt.value, deliveryId);
      const body = yield* webhookBody(event);
      const { summary, at } = yield* dispatchRedeliver({
        deps,
        userId: user.userId,
        id,
        hook,
        eventId: event.id,
        body,
      });
      const delivery: WebhookDeliveryView = {
        id: yield* newId(WebhookDeliveryId.make),
        eventId: event.id,
        topic: event.topic,
        status: summary.status,
        httpStatus: summary.httpStatus,
        attempt: 1,
        durationMs: summary.durationMs,
        error: summary.error,
        redeliveredFromId: deliveryId,
        deliveredAt: summary.deliveredAt,
        createdAt: at,
      };
      return { delivery } satisfies WebhookRedeliverResult;
    },
    Effect.provide(deps.context),
    orUnavailable,
  );

function dispatchRedeliver(input: {
  readonly deps: Deps;
  readonly userId: UserId;
  readonly id: PersonalWebhookId;
  readonly hook: PersonalWebhookRecord;
  readonly eventId: string;
  readonly body: string;
}) {
  return Effect.gen(function* () {
    const sender = yield* WebhookSender;
    const at = yield* now;
    if (!sender.enabled) {
      return {
        at,
        summary: {
          status: "failed" as const,
          httpStatus: null,
          durationMs: null,
          error: "disabled",
          deliveredAt: null,
        },
      };
    }
    const sent = yield* Effect.result(sendSigned(input.hook, input.eventId, input.body));
    const summary = summarizeSendOutcome({ outcome: sent, at });
    yield* input.deps.repo.recordResult(
      input.userId,
      input.id,
      Result.isSuccess(sent)
        ? { _tag: "Delivered", at }
        : { _tag: "Failed", at, error: summary.error ?? describeFailure(sent.failure) },
    );
    return { at, summary };
  });
}

export const PersonalWebhooksLive: Layer.Layer<
  PersonalWebhooks,
  never,
  | PersonalWebhooksRepo
  | WorkspacesRepo
  | NotificationsRepo
  | WebhookSender
  | WebhookSecretCipher
  | WebhookSecretGenerator
  | IdGenerator
  | CoreStore
> = Layer.effect(
  PersonalWebhooks,
  Effect.gen(function* () {
    const deps: Deps = {
      repo: yield* PersonalWebhooksRepo,
      workspaces: yield* WorkspacesRepo,
      notifications: yield* NotificationsRepo,
      cipher: yield* WebhookSecretCipher,
      secrets: yield* WebhookSecretGenerator,
      store: yield* CoreStore,
      context: yield* Effect.context<
        CoreStore | IdGenerator | WebhookSender | WebhookSecretCipher
      >(),
    };
    return PersonalWebhooks.of({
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
