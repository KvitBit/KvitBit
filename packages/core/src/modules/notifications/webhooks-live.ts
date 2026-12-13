/**
 * `WebhooksLive` (ADR-0011): owners and admins (`workspace.settings`) manage the Workspace's
 * webhooks. The 32-byte secret comes from `WebhookSecretGenerator`, is stored encrypted and is
 * returned only by `create`. Create, update, delete and test each append an AuditEntry in the
 * same transaction; audit changes never include the secret.
 */
import {
  AlertTopic,
  type Caller,
  Invalid,
  NotFound,
  WebhookId,
  type WorkspaceId,
} from "@kvitbit/domain/contract";
import { WebhookSecretCipher, WebhookSender } from "@kvitbit/domain/ports";
import * as EffectArray from "effect/Array";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { authorizeInWorkspace } from "../../policy/Policy";
import { appendAudit } from "../../shared/audit";
import { orUnavailable } from "../../shared/errors";
import { type IdGenerator, newId } from "../../shared/ids";
import { CoreStore } from "../../store/CoreStore";
import { describeFailure, sendSigned, testWebhookBody } from "./webhook-steps";
import {
  type WebhookCreateInput,
  type WebhookPatchInput,
  Webhooks,
  type WebhookTestResult,
  type WebhookView,
} from "./webhooks";
import { type WebhookRecord, WebhooksRepo } from "./webhooks-repo";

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

const listOp = ({ repo }: Deps) =>
  Effect.fn("Webhooks.list")(function* (caller: Caller) {
    const { workspaceId } = yield* authorizeInWorkspace(caller, ACTION);
    const rows = yield* repo.list(workspaceId);
    return EffectArray.map(rows, toView);
  }, orUnavailable);

const createOp = (deps: Deps) =>
  Effect.fn("Webhooks.create")(
    function* (caller: Caller, input: WebhookCreateInput) {
      const { caller: member, workspaceId } = yield* authorizeInWorkspace(caller, ACTION);
      yield* checkUrl(input.url);
      const secret = yield* deps.secrets.generate;
      // Production without KVITBIT_WEBHOOK_SECRET_ENCRYPTION_KEY: refuse, don't 500.
      const secretCiphertext = yield* deps.cipher
        .encrypt(secret)
        .pipe(Effect.catchDefect(() => Effect.fail(notConfigured)));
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
      const { caller: member, workspaceId } = yield* authorizeInWorkspace(caller, ACTION);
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
      const { caller: member, workspaceId } = yield* authorizeInWorkspace(caller, ACTION);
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

/** Sends a signed `webhook.test` event; the result also updates the delivery state. */
const testOp = (deps: Deps) =>
  Effect.fn("Webhooks.test")(
    function* (caller: Caller, id: WebhookId) {
      const { caller: member, workspaceId } = yield* authorizeInWorkspace(caller, ACTION);
      const row = yield* existing(deps.repo, workspaceId, id);
      const sender = yield* WebhookSender;
      const eventId = yield* newId();
      const at = yield* now;
      const body = yield* testWebhookBody({ eventId, workspaceId, createdAt: at });
      const result: WebhookTestResult = sender.enabled
        ? yield* sendSigned(row, eventId, body).pipe(
            Effect.match({
              onSuccess: ({ status }) => ({ delivered: true, status, error: null }),
              onFailure: (e) => ({
                delivered: false,
                status: e._tag === "WebhookNotAccepted" ? (e.status ?? null) : null,
                error: describeFailure(e),
              }),
            }),
          )
        : DISABLED;
      yield* deps.store.transaction(
        Effect.gen(function* () {
          if (sender.enabled) {
            yield* deps.repo.recordResult(
              workspaceId,
              id,
              result.delivered
                ? { _tag: "Delivered", at }
                : { _tag: "Failed", at, error: result.error ?? "unknown" },
            );
          }
          yield* audit(member, workspaceId, "webhook.test", id, [
            { path: "webhook.test.delivered", before: null, after: result.delivered },
          ]);
        }),
      );
      return result;
    },
    Effect.provide(deps.context),
    orUnavailable,
  );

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
    });
  }),
);

const ACTION = "webhook.manage";

const isTopic = Schema.is(AlertTopic);

const now = Effect.map(DateTime.now, DateTime.formatIso);

// NotFound has no webhook entity kind; PushDevices reports missing rows the same way.
const notFound = (id: WebhookId) => NotFound.make({ entity: "Workspace", id });

/** https with a host, else `Invalid` on `url`; the adapter re-checks addresses at send time. */
export const isHttpsUrl = (url: string): boolean => {
  if (!URL.canParse(url)) return false;
  const parsed = new URL(url);
  return parsed.protocol === "https:" && parsed.hostname !== "";
};

const checkUrl = (url: string | undefined) =>
  url === undefined || isHttpsUrl(url)
    ? Effect.void
    : Effect.fail(Invalid.make({ issues: [{ path: ["url"], code: "request.malformed" }] }));

export const toView = (row: WebhookRecord): WebhookView => ({
  id: row.id,
  name: row.name,
  url: row.url,
  // A topic from a newer build is hidden, not failed (rows hold strings).
  topics: EffectArray.filter(row.topics, isTopic),
  enabled: row.enabled,
  lastDeliveredAt: row.lastDeliveredAt,
  lastError: row.lastError,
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

const notConfigured = Invalid.make({ issues: [{ path: ["secret"], code: "request.malformed" }] });

const patched = (before: WebhookRecord, patch: WebhookPatchInput, at: string): WebhookRecord => ({
  ...before,
  name: patch.name ?? before.name,
  url: patch.url ?? before.url,
  topics: patch.topics === undefined ? before.topics : [...patch.topics],
  enabled: patch.enabled ?? before.enabled,
  updatedAt: at,
});
