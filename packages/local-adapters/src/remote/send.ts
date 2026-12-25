/**
 * Sending one queued intent (ADR-0014 "Outbox intents"): decode the stored payload with its
 * kind's schema, call the kind's endpoint (`Idempotency-Key` for creates, `If-Match` for the
 * revisioned changes) and classify the outcome. `send` never fails: every outcome is a `Reply`.
 */

import { entityTag, IdempotencyKey, PreconditionFailed } from "@kvitbit/api-contract";
import {
  BankAccountId,
  ContactId,
  DocumentId,
  ExpenseId,
  NotificationId,
  PriceListItemId,
  TemplateId,
  WebhookId,
  WorkspaceId,
} from "@kvitbit/domain/contract";
import {
  type ObservedResponse,
  observedResponseOf,
  toUiError,
  UiError,
} from "@kvitbit/ui-port/api";
import type { KvitbitApiClient } from "@kvitbit/ui-port/api/transport";
import {
  INTENT_SPECS,
  type Intent,
  type IntentKind,
  type SendResult,
} from "@kvitbit/ui-port/local";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import {
  failedSend,
  PayloadUndecodable,
  RevisionMissing,
  type SendFailure,
  stampOf,
  UnexpectedBody,
} from "./reply";
import { decodeStored, encodeResponse } from "./wire";

const WITH_RESPONSE = "decoded-and-response" as const;

/** The encoded response body (`null` for 204) and response metadata of one sent intent. */
type Sender = (
  api: KvitbitApiClient,
  intent: Intent,
  targetId: string | null,
  stillCurrent: Effect.Effect<boolean>,
) => Effect.Effect<readonly [Schema.Json, ObservedResponse], SendFailure>;

const payloadOf = <T, E>(schema: Schema.Codec<T, E>, intent: Intent) =>
  decodeStored(Schema.toCodecJson(schema))(intent.payload);

const workspaceOf = (intent: Intent) =>
  intent.scope._tag === "Workspace"
    ? decodeStored(WorkspaceId)(intent.scope.workspaceId)
    : Effect.fail(PayloadUndecodable.make());

const idempotency = (intent: Intent) =>
  Effect.map(decodeStored(IdempotencyKey)(intent.requestKey), (key) => ({
    "idempotency-key": key,
  }));

/** An update needs the revision it was made against; without one it is never sent. */
const ifMatch = (intent: Intent) =>
  intent.expectedRevision === null
    ? Effect.fail(RevisionMissing.make())
    : Effect.succeed({ "if-match": entityTag(intent.expectedRevision) });

const accountOf = (intent: Intent) =>
  intent.scope._tag === "Account" ? Effect.void : Effect.fail(PayloadUndecodable.make());

const recordOf = <T, E>(schema: Schema.Codec<T, E>, targetId: string | null) =>
  targetId === null ? Effect.fail(PayloadUndecodable.make()) : decodeStored(schema)(targetId);

const sent = <A, E>(call: Effect.Effect<A, E>) => Effect.mapError(call, toUiError);

const createPriceListItem = Effect.fn("priceList.create")(function* (
  api: KvitbitApiClient,
  intent: Intent,
) {
  const workspaceId = yield* workspaceOf(intent);
  const headers = yield* idempotency(intent);
  const payload = yield* payloadOf(INTENT_SPECS["priceList.create"].payload, intent);
  const reply = yield* sent(
    api.priceList.create({
      params: { workspaceId },
      headers,
      payload,
      responseMode: WITH_RESPONSE,
    }),
  );
  return yield* encodeResponse(INTENT_SPECS["priceList.create"].value)(reply);
});

const updatePriceListItem = Effect.fn("priceList.update")(function* (
  api: KvitbitApiClient,
  intent: Intent,
  targetId: string | null,
) {
  const headers = yield* ifMatch(intent);
  const workspaceId = yield* workspaceOf(intent);
  const itemId = yield* recordOf(PriceListItemId, targetId);
  const payload = yield* payloadOf(INTENT_SPECS["priceList.update"].payload, intent);
  const params = { workspaceId, itemId };
  const reply = yield* sent(
    api.priceList.update({ params, headers, payload, responseMode: WITH_RESPONSE }),
  );
  return yield* encodeResponse(INTENT_SPECS["priceList.update"].value)(reply);
});

const createExpense = Effect.fn("expenses.record")(function* (
  api: KvitbitApiClient,
  intent: Intent,
) {
  const workspaceId = yield* workspaceOf(intent);
  const headers = yield* idempotency(intent);
  const payload = yield* payloadOf(INTENT_SPECS["expenses.record"].payload, intent);
  const reply = yield* sent(
    api.expenses.record({
      params: { workspaceId },
      headers,
      payload,
      responseMode: WITH_RESPONSE,
    }),
  );
  return yield* encodeResponse(INTENT_SPECS["expenses.record"].value)(reply);
});

const updateExpense = Effect.fn("expenses.edit")(function* (
  api: KvitbitApiClient,
  intent: Intent,
  targetId: string | null,
) {
  const headers = yield* ifMatch(intent);
  const workspaceId = yield* workspaceOf(intent);
  const expenseId = yield* recordOf(ExpenseId, targetId);
  const payload = yield* payloadOf(INTENT_SPECS["expenses.edit"].payload, intent);
  const params = { workspaceId, expenseId };
  const reply = yield* sent(
    api.expenses.edit({ params, headers, payload, responseMode: WITH_RESPONSE }),
  );
  return yield* encodeResponse(INTENT_SPECS["expenses.edit"].value)(reply);
});

const createTemplate = Effect.fn("templates.create")(function* (
  api: KvitbitApiClient,
  intent: Intent,
) {
  const workspaceId = yield* workspaceOf(intent);
  const headers = yield* idempotency(intent);
  const spec = INTENT_SPECS["templates.create"];
  const payload = yield* payloadOf(spec.payload, intent);
  const reply = yield* sent(
    api.templates.create({
      params: { workspaceId },
      headers,
      payload,
      responseMode: WITH_RESPONSE,
    }),
  );
  return yield* encodeResponse(spec.value)(reply);
});

const updateTemplate = Effect.fn("templates.update")(function* (
  api: KvitbitApiClient,
  intent: Intent,
  targetId: string | null,
  stillCurrent: Effect.Effect<boolean>,
) {
  const headers = yield* ifMatch(intent);
  const params = {
    workspaceId: yield* workspaceOf(intent),
    templateId: yield* recordOf(TemplateId, targetId),
  };
  const spec = INTENT_SPECS["templates.update"];
  const payload = yield* payloadOf(spec.payload, intent);
  // A manual retry may accept a revision with a newly attached schedule. Attaching
  // one after this read bumps the template revision, so If-Match still fences the PUT.
  const current = yield* sent(api.templates.get({ params }));
  if (!(yield* stillCurrent)) return yield* Effect.fail(UiError.cancelled);
  if (current.schedule !== null)
    return yield* PreconditionFailed.make({ currentRevision: current.revision });
  const reply = yield* sent(
    api.templates.update({ params, headers, payload, responseMode: WITH_RESPONSE }),
  );
  return yield* encodeResponse(spec.value)(reply);
});

const removeSchedule = Effect.fn("templates.removeSchedule")(function* (
  api: KvitbitApiClient,
  intent: Intent,
  targetId: string | null,
) {
  const headers = yield* ifMatch(intent);
  const params = {
    workspaceId: yield* workspaceOf(intent),
    templateId: yield* recordOf(TemplateId, targetId),
  };
  const spec = INTENT_SPECS["templates.removeSchedule"];
  yield* payloadOf(spec.payload, intent);
  const reply = yield* sent(
    api.templates.removeSchedule({ params, headers, responseMode: WITH_RESPONSE }),
  );
  return yield* encodeResponse(spec.value)(reply);
});

const markRead = Effect.fn("notifications.markRead")(function* (
  api: KvitbitApiClient,
  intent: Intent,
) {
  yield* accountOf(intent);
  const id = yield* payloadOf(NotificationId, intent);
  const [, response] = yield* sent(
    api.notifications.markRead({ params: { id }, responseMode: WITH_RESPONSE }),
  );
  return [null, observedResponseOf(response)] as const;
});

const updateNotificationPreferences = Effect.fn("notifications.updatePreferences")(function* (
  api: KvitbitApiClient,
  intent: Intent,
) {
  yield* accountOf(intent);
  const spec = INTENT_SPECS["notifications.updatePreferences"];
  const payload = yield* payloadOf(spec.payload, intent);
  const reply = yield* sent(
    api.notifications.updatePreferences({ payload, responseMode: WITH_RESPONSE }),
  );
  return yield* encodeResponse(spec.value)(reply);
});

const updateWorkspaceNotificationPreferences = Effect.fn(
  "workspaceNotifications.updatePreferences",
)(function* (api: KvitbitApiClient, intent: Intent) {
  const workspaceId = yield* workspaceOf(intent);
  const spec = INTENT_SPECS["workspaceNotifications.updatePreferences"];
  const payload = yield* payloadOf(spec.payload, intent);
  const reply = yield* sent(
    api.workspaceNotifications.updatePreferences({
      params: { workspaceId },
      payload,
      responseMode: WITH_RESPONSE,
    }),
  );
  return yield* encodeResponse(spec.value)(reply);
});

const updateWorkspaceWebhook = Effect.fn("workspaceWebhooks.updateWebhook")(function* (
  api: KvitbitApiClient,
  intent: Intent,
  targetId: string | null,
) {
  const workspaceId = yield* workspaceOf(intent);
  const webhookId = yield* recordOf(WebhookId, targetId);
  const spec = INTENT_SPECS["workspaceWebhooks.updateWebhook"];
  const payload = yield* payloadOf(spec.payload, intent);
  const reply = yield* sent(
    api.workspaceWebhooks.updateWebhook({
      params: { workspaceId, webhookId },
      payload,
      responseMode: WITH_RESPONSE,
    }),
  );
  return yield* encodeResponse(spec.value)(reply);
});

const updateBankMailFeed = Effect.fn("bankMovements.updateFeed")(function* (
  api: KvitbitApiClient,
  intent: Intent,
  targetId: string | null,
) {
  const workspaceId = yield* workspaceOf(intent);
  const bankAccountId = yield* recordOf(BankAccountId, targetId);
  const spec = INTENT_SPECS["bankMovements.updateFeed"];
  const payload = yield* payloadOf(spec.payload, intent);
  const reply = yield* sent(
    api.bankMovements.updateFeed({
      params: { workspaceId, bankAccountId },
      payload,
      responseMode: WITH_RESPONSE,
    }),
  );
  return yield* encodeResponse(spec.value)(reply);
});

const createContact = Effect.fn("contacts.create")(function* (
  api: KvitbitApiClient,
  intent: Intent,
) {
  const workspaceId = yield* workspaceOf(intent);
  const headers = yield* idempotency(intent);
  const payload = yield* payloadOf(INTENT_SPECS["contacts.create"].payload, intent);
  const reply = yield* sent(
    api.contacts.create({
      params: { workspaceId },
      headers,
      payload,
      responseMode: WITH_RESPONSE,
    }),
  );
  return yield* encodeResponse(INTENT_SPECS["contacts.create"].value)(reply);
});

const updateContact = Effect.fn("contacts.update")(function* (
  api: KvitbitApiClient,
  intent: Intent,
  targetId: string | null,
) {
  const headers = yield* ifMatch(intent);
  const workspaceId = yield* workspaceOf(intent);
  const contactId = yield* recordOf(ContactId, targetId);
  const payload = yield* payloadOf(INTENT_SPECS["contacts.update"].payload, intent);
  const params = { workspaceId, contactId };
  const reply = yield* sent(
    api.contacts.update({ params, headers, payload, responseMode: WITH_RESPONSE }),
  );
  return yield* encodeResponse(INTENT_SPECS["contacts.update"].value)(reply);
});

const createDraft = Effect.fn("documents.createDraft")(function* (
  api: KvitbitApiClient,
  intent: Intent,
) {
  const workspaceId = yield* workspaceOf(intent);
  const headers = yield* idempotency(intent);
  const payload = yield* payloadOf(INTENT_SPECS["documents.createDraft"].payload, intent);
  const reply = yield* sent(
    api.documents.createDraft({
      params: { workspaceId },
      headers,
      payload,
      responseMode: WITH_RESPONSE,
    }),
  );
  return yield* encodeResponse(INTENT_SPECS["documents.createDraft"].value)(reply);
});

const editDraft = Effect.fn("documents.editDraft")(function* (
  api: KvitbitApiClient,
  intent: Intent,
  targetId: string | null,
) {
  const headers = yield* ifMatch(intent);
  const workspaceId = yield* workspaceOf(intent);
  const documentId = yield* recordOf(DocumentId, targetId);
  const payload = yield* payloadOf(INTENT_SPECS["documents.editDraft"].payload, intent);
  const params = { workspaceId, documentId };
  const reply = yield* sent(
    api.documents.edit({ params, headers, payload, responseMode: WITH_RESPONSE }),
  );
  return yield* encodeResponse(INTENT_SPECS["documents.editDraft"].value)(reply);
});

const discardDraft = Effect.fn("documents.discardDraft")(function* (
  api: KvitbitApiClient,
  intent: Intent,
  targetId: string | null,
) {
  const headers = yield* ifMatch(intent);
  const workspaceId = yield* workspaceOf(intent);
  const documentId = yield* recordOf(DocumentId, targetId);
  yield* payloadOf(INTENT_SPECS["documents.discardDraft"].payload, intent);
  const params = { workspaceId, documentId };
  const [, response] = yield* sent(
    api.documents.discardDraft({ params, headers, responseMode: WITH_RESPONSE }),
  );
  return [null, observedResponseOf(response)] as const;
});

const updateSettings = Effect.fn("workspace.updateSettings")(function* (
  api: KvitbitApiClient,
  intent: Intent,
) {
  const headers = yield* ifMatch(intent);
  const workspaceId = yield* workspaceOf(intent);
  const payload = yield* payloadOf(INTENT_SPECS["workspace.updateSettings"].payload, intent);
  const reply = yield* sent(
    api.workspace.updateSettings({
      params: { workspaceId },
      headers,
      payload,
      responseMode: WITH_RESPONSE,
    }),
  );
  return yield* encodeResponse(INTENT_SPECS["workspace.updateSettings"].value)(reply);
});

const updateBranding = Effect.fn("branding.updateBranding")(function* (
  api: KvitbitApiClient,
  intent: Intent,
) {
  const headers = yield* ifMatch(intent);
  const workspaceId = yield* workspaceOf(intent);
  const payload = yield* payloadOf(INTENT_SPECS["branding.updateBranding"].payload, intent);
  const reply = yield* sent(
    api.branding.updateBranding({
      params: { workspaceId },
      headers,
      payload,
      responseMode: WITH_RESPONSE,
    }),
  );
  return yield* encodeResponse(INTENT_SPECS["branding.updateBranding"].value)(reply);
});

const updatePreferences = Effect.fn("account.updatePreferences")(function* (
  api: KvitbitApiClient,
  intent: Intent,
) {
  yield* accountOf(intent);
  const headers = yield* ifMatch(intent);
  const payload = yield* payloadOf(INTENT_SPECS["account.updatePreferences"].payload, intent);
  const reply = yield* sent(
    api.me.updatePreferences({ headers, payload, responseMode: WITH_RESPONSE }),
  );
  return yield* encodeResponse(INTENT_SPECS["account.updatePreferences"].value)(reply);
});

export const SENDERS = {
  "priceList.create": createPriceListItem,
  "priceList.update": updatePriceListItem,
  "expenses.record": createExpense,
  "expenses.edit": updateExpense,
  "templates.create": createTemplate,
  "templates.update": updateTemplate,
  "templates.removeSchedule": removeSchedule,
  "notifications.markRead": markRead,
  "notifications.updatePreferences": updateNotificationPreferences,
  "workspaceNotifications.updatePreferences": updateWorkspaceNotificationPreferences,
  "workspaceWebhooks.updateWebhook": updateWorkspaceWebhook,
  "bankMovements.updateFeed": updateBankMailFeed,
  "contacts.create": createContact,
  "contacts.update": updateContact,
  "documents.createDraft": createDraft,
  "documents.editDraft": editDraft,
  "documents.discardDraft": discardDraft,
  "workspace.updateSettings": updateSettings,
  "branding.updateBranding": updateBranding,
  "account.updatePreferences": updatePreferences,
} satisfies { readonly [K in IntentKind]: Sender };

const scopeId = (intent: Intent): string =>
  intent.scope._tag === "Workspace" ? intent.scope.workspaceId : intent.scope.userId;

/** `Ok`: creates take the new id from the body; the rest name their target or their scope. */
const succeeded = (
  intent: Intent,
  targetId: string | null,
  body: Schema.Json,
  response: ObservedResponse,
): SendResult => {
  const stamp = stampOf(body);
  if (!INTENT_SPECS[intent.kind].isCreate) {
    const id = targetId ?? scopeId(intent);
    const revision = stamp.revision ?? response.etag ?? null;
    return { reply: { _tag: "Ok", id, revision, body }, error: null };
  }
  if (stamp.id === undefined) return failedSend(UnexpectedBody.make({ status: response.status }));
  const revision = stamp.revision ?? response.etag ?? null;
  return { reply: { _tag: "Ok", id: stamp.id, revision, body }, error: null };
};

export const makeSend = (api: KvitbitApiClient) =>
  Effect.fn("LocalRemote.send")(function* (
    intent: Intent,
    targetId: string | null,
    stillCurrent: Effect.Effect<boolean> = Effect.succeed(false),
  ) {
    return yield* SENDERS[intent.kind](api, intent, targetId, stillCurrent).pipe(
      Effect.match({
        onFailure: failedSend,
        onSuccess: ([body, response]) => succeeded(intent, targetId, body, response),
      }),
    );
  });
