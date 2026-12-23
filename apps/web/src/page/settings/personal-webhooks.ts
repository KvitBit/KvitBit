/**
 * Account -> Notifications -> Personal Webhooks (ADR-0016 §4): account-wide webhooks owned by the
 * signed-in member with workspace filtering, secret rotation, and 90-day delivery log.
 */
import { Command, UiSchema } from "@effect/ui";
import {
  PersonalWebhookCreated,
  type PersonalWebhookCreateInput,
  type PersonalWebhookPatchInput,
  PersonalWebhookRotateResponse,
  PersonalWebhooks,
  PersonalWebhookView,
  WEBHOOK_ROTATE_GRACE_DEFAULT_SECONDS,
  WebhookDeliveriesPage,
  WebhookRedeliverResponse,
  type WebhookRotateInput,
  WebhookTestResult,
} from "@kvitbit/api-contract";
import {
  AlertTopic,
  PersonalWebhookId,
  WebhookDeliveryId,
  WorkspaceId,
} from "@kvitbit/domain/contract";
import { ViewModels } from "@kvitbit/ui-port";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { Failure, request } from "../../app/api";
import { writeClipboard } from "../../app/browser";
import { apiCommand as cmd, type PageCommand } from "../../app/commands";
import { translator } from "../../app/i18n";
import { Intent_ } from "../../app/intent";
import type { MessageHandlers, PageContext, PageReturn } from "../../app/page";
import * as Remote from "../../app/remote";
import {
  deliveriesOf,
  mergeDeliveriesPage,
  prependRedelivery,
  WebhookDeliveriesState,
  withDeliveries,
  withoutDeliveries,
} from "./webhook-deliveries";

const PersonalWebhookDraftSchema = Schema.Struct({
  name: Schema.String,
  url: Schema.String,
  topics: Schema.Array(AlertTopic),
  workspaceFilterIds: WorkspaceId.pipe(Schema.Array, Schema.NullOr),
  enabled: Schema.Boolean,
});

export const PersonalWebhooksState = Schema.Struct({
  list: Remote.remoteSchema(PersonalWebhooks),
  draft: Schema.NullOr(PersonalWebhookDraftSchema),
  editingId: Schema.NullOr(PersonalWebhookId),
  showErrors: Schema.Boolean,
  saving: Schema.Boolean,
  secret: Schema.NullOr(Schema.String),
  secretCopied: Schema.Boolean,
  busyId: Schema.NullOr(PersonalWebhookId),
  deletingId: Schema.NullOr(PersonalWebhookId),
  rotatingId: Schema.NullOr(PersonalWebhookId),
  rotateGraceSeconds: Schema.Int,
  expiringId: Schema.NullOr(PersonalWebhookId),
  testResult: Schema.NullOr(Schema.Struct({ id: PersonalWebhookId, result: WebhookTestResult })),
  deliveries: Schema.Record(Schema.String, WebhookDeliveriesState),
  actionFailure: Schema.NullOr(Failure),
});
export type PersonalWebhooksState = typeof PersonalWebhooksState.Type;

export const PersonalWebhooksMessage = UiSchema.TaggedEnum({
  GotList: { seq: Remote.Seq, data: PersonalWebhooks },
  FailedList: { seq: Remote.Seq, failure: Failure },
  ClickedToggleCreate: {},
  ClickedStartEdit: { id: PersonalWebhookId },
  ChangedName: { value: Schema.String },
  ChangedUrl: { value: Schema.String },
  ToggledDraftTopic: { topic: AlertTopic },
  SelectedAllWorkspaces: {},
  SelectedCustomWorkspaces: {},
  ToggledDraftWorkspace: { workspaceId: WorkspaceId },
  ClickedSubmitDraft: {},
  Created: { created: PersonalWebhookCreated },
  Updated: { webhook: PersonalWebhookView },
  ClickedCopySecret: {},
  CopiedSecret: { copied: Schema.Boolean },
  ClickedDismissSecret: {},
  ToggledEnabled: { id: PersonalWebhookId, enabled: Schema.Boolean },
  ClickedTest: { id: PersonalWebhookId },
  Tested: { id: PersonalWebhookId, result: WebhookTestResult },
  ClickedAskDelete: { id: PersonalWebhookId },
  ClickedCancelDelete: {},
  ClickedConfirmDelete: {},
  Deleted: { id: PersonalWebhookId },
  ClickedAskRotate: { id: PersonalWebhookId },
  ChangedRotateGrace: { seconds: Schema.Int },
  ClickedCancelRotate: {},
  ClickedConfirmRotate: {},
  RotatedSecret: { rotated: PersonalWebhookRotateResponse },
  ClickedAskExpirePrevious: { id: PersonalWebhookId },
  ClickedCancelExpirePrevious: {},
  ClickedConfirmExpirePrevious: {},
  ExpiredPreviousSecret: { webhook: PersonalWebhookView },
  ClickedToggleDeliveries: { id: PersonalWebhookId },
  ClickedLoadMoreDeliveries: { id: PersonalWebhookId },
  GotDeliveries: {
    id: PersonalWebhookId,
    page: WebhookDeliveriesPage,
    append: Schema.Boolean,
  },
  FailedDeliveries: { id: PersonalWebhookId, failure: Failure },
  ClickedRedeliver: { webhookId: PersonalWebhookId, deliveryId: WebhookDeliveryId },
  Redelivered: { webhookId: PersonalWebhookId, response: WebhookRedeliverResponse },
  FailedRedeliver: { webhookId: PersonalWebhookId, failure: Failure },
  FailedAction: { failure: Failure },
  ClickedRetry: {},
});
export type PersonalWebhooksMessage = typeof PersonalWebhooksMessage.Type;

type Result = PageReturn<PersonalWebhooksState, PersonalWebhooksMessage>;
type Handlers = MessageHandlers<PersonalWebhooksMessage, Result>;

export const initialPersonalWebhooks: PersonalWebhooksState = {
  list: Remote.idle,
  draft: null,
  editingId: null,
  showErrors: false,
  saving: false,
  secret: null,
  secretCopied: false,
  busyId: null,
  deletingId: null,
  rotatingId: null,
  rotateGraceSeconds: WEBHOOK_ROTATE_GRACE_DEFAULT_SECONDS,
  expiringId: null,
  testResult: null,
  deliveries: {},
  actionFailure: null,
};

export const loadPersonalWebhooks = (
  state: PersonalWebhooksState,
): {
  readonly state: PersonalWebhooksState;
  readonly command: PageCommand<PersonalWebhooksMessage>;
} => {
  const list = Remote.load(state.list);
  return {
    state: { ...state, list },
    command: cmdLoadPersonalWebhooks(Remote.seqOf(list)),
  };
};

export const liftPersonalWebhooks = <M>({
  commands,
  wrap,
}: {
  readonly commands: ReadonlyArray<PageCommand<PersonalWebhooksMessage>> | undefined;
  readonly wrap: (message: PersonalWebhooksMessage) => M;
}): ReadonlyArray<PageCommand<M>> => Arr.map(commands ?? [], (c) => Command.map(c, wrap));

export const updatePersonalWebhooks = ({
  state,
  message,
  ctx,
}: {
  readonly state: PersonalWebhooksState;
  readonly message: PersonalWebhooksMessage;
  readonly ctx: PageContext;
}): Result =>
  PersonalWebhooksMessage.match(message, {
    ...listHandlers(state),
    ...draftHandlers(state),
    ...actionHandlers(state, ctx),
    ...rotateHandlers(state, ctx),
    ...deliveryHandlers(state, ctx),
  } satisfies Handlers);

function listHandlers(state: PersonalWebhooksState) {
  return {
    GotList: ({ seq, data }) => ({
      model: { ...state, list: Remote.succeed(state.list, seq, data) },
    }),
    FailedList: ({ seq, failure }) => ({
      model: { ...state, list: Remote.fail(state.list, seq, failure) },
    }),
    ClickedRetry: () => {
      const next = loadPersonalWebhooks(state);
      return { model: next.state, commands: [next.command] };
    },
  } satisfies Partial<Handlers>;
}

function draftHandlers(state: PersonalWebhooksState) {
  const draft = state.draft;
  const edit = (next: (d: ViewModels.PersonalWebhookDraft) => ViewModels.PersonalWebhookDraft) => ({
    model: draft === null ? state : { ...state, draft: next(draft) },
  });
  return {
    ClickedToggleCreate: () => ({
      model: {
        ...state,
        draft: draft === null ? ViewModels.emptyPersonalWebhookDraft : null,
        editingId: null,
        showErrors: false,
      },
    }),
    ClickedStartEdit: ({ id }) => startEdit(state, id),
    ChangedName: ({ value }) => edit((d) => ({ ...d, name: value })),
    ChangedUrl: ({ value }) => edit((d) => ({ ...d, url: value })),
    ToggledDraftTopic: ({ topic }) =>
      edit((d) => ViewModels.togglePersonalDraftTopic({ draft: d, topic })),
    SelectedAllWorkspaces: () => edit((d) => ViewModels.setPersonalDraftAllWorkspaces(d)),
    SelectedCustomWorkspaces: () =>
      edit((d) => (d.workspaceFilterIds === null ? { ...d, workspaceFilterIds: [] } : d)),
    ToggledDraftWorkspace: ({ workspaceId }) =>
      edit((d) => ViewModels.togglePersonalDraftWorkspace({ draft: d, workspaceId })),
    ClickedSubmitDraft: () => submitDraft(state),
    Created: ({ created }) => onCreated(state, created),
    ClickedCopySecret: () =>
      state.secret === null
        ? { model: state }
        : { model: state, commands: [cmdCopySecret(state.secret)] },
    ClickedDismissSecret: () => ({ model: { ...state, secret: null, secretCopied: false } }),
  } satisfies Partial<Handlers>;
}

function actionHandlers(state: PersonalWebhooksState, ctx: PageContext) {
  const t = translator(ctx.locale);
  return {
    ToggledEnabled: ({ id, enabled }) =>
      busyWith(state, id, cmdUpdatePersonalWebhook(id, { enabled })),
    Updated: ({ webhook }) => ({
      model: {
        ...state,
        saving: false,
        busyId: null,
        draft: state.editingId === webhook.id ? null : state.draft,
        editingId: state.editingId === webhook.id ? null : state.editingId,
        showErrors: false,
        list: mapWebhooks(state, (webhooks) =>
          ViewModels.upsertPersonalWebhook({ webhooks, webhook }),
        ),
      },
    }),
    ClickedTest: ({ id }) => busyWith(state, id, cmdTestPersonalWebhook(id)),
    Tested: ({ id, result }) => ({
      model: { ...state, busyId: null, testResult: { id, result } },
    }),
    ClickedAskDelete: ({ id }) => ({ model: { ...state, deletingId: id } }),
    ClickedCancelDelete: () => ({ model: { ...state, deletingId: null } }),
    ClickedConfirmDelete: () => confirmDelete(state),
    Deleted: ({ id }) => ({
      model: {
        ...state,
        busyId: null,
        editingId: state.editingId === id ? null : state.editingId,
        draft: state.editingId === id ? null : state.draft,
        deliveries: withoutDeliveries({ map: state.deliveries, id }),
        list: mapWebhooks(state, (webhooks) => Arr.filter(webhooks, (w) => w.id !== id)),
      },
      outMessage: Intent_.toast(t.t("account.webhooks.deleted")),
    }),
    CopiedSecret: ({ copied }) =>
      copied
        ? {
            model: { ...state, secretCopied: true },
            outMessage: Intent_.toast(t.t("workspace.webhooks.secret.copied")),
          }
        : { model: state },
    FailedAction: ({ failure }) => ({
      model: {
        ...state,
        busyId: null,
        saving: false,
        rotatingId: null,
        expiringId: null,
        actionFailure: failure,
      },
    }),
  } satisfies Partial<Handlers>;
}

function rotateHandlers(state: PersonalWebhooksState, ctx: PageContext) {
  const t = translator(ctx.locale);
  return {
    ClickedAskRotate: ({ id }) => ({
      model: {
        ...state,
        rotatingId: id,
        rotateGraceSeconds: WEBHOOK_ROTATE_GRACE_DEFAULT_SECONDS,
      },
    }),
    ChangedRotateGrace: ({ seconds }) => ({
      model: { ...state, rotateGraceSeconds: seconds },
    }),
    ClickedCancelRotate: () => ({ model: { ...state, rotatingId: null } }),
    ClickedConfirmRotate: () => confirmRotate(state),
    RotatedSecret: ({ rotated }) => ({
      model: {
        ...state,
        busyId: null,
        rotatingId: null,
        secret: rotated.secret,
        secretCopied: false,
        list: mapWebhooks(state, (webhooks) =>
          ViewModels.upsertPersonalWebhook({ webhooks, webhook: rotated.webhook }),
        ),
      },
      outMessage: Intent_.toast(t.t("workspace.webhooks.rotate.rotated")),
    }),
    ClickedAskExpirePrevious: ({ id }) => ({ model: { ...state, expiringId: id } }),
    ClickedCancelExpirePrevious: () => ({ model: { ...state, expiringId: null } }),
    ClickedConfirmExpirePrevious: () => confirmExpire(state),
    ExpiredPreviousSecret: ({ webhook }) => ({
      model: {
        ...state,
        busyId: null,
        expiringId: null,
        list: mapWebhooks(state, (webhooks) =>
          ViewModels.upsertPersonalWebhook({ webhooks, webhook }),
        ),
      },
      outMessage: Intent_.toast(t.t("workspace.webhooks.rotation.expired")),
    }),
  } satisfies Partial<Handlers>;
}

function deliveryHandlers(state: PersonalWebhooksState, ctx: PageContext) {
  const t = translator(ctx.locale);
  return {
    ClickedToggleDeliveries: ({ id }) => toggleDeliveries(state, id),
    ClickedLoadMoreDeliveries: ({ id }) => loadMoreDeliveries(state, id),
    GotDeliveries: ({ id, page, append }) => ({
      model: {
        ...state,
        deliveries: mergeDeliveriesPage({ map: state.deliveries, id, page, append }),
      },
    }),
    FailedDeliveries: ({ id, failure }) => ({
      model: {
        ...state,
        deliveries: withDeliveries({
          map: state.deliveries,
          id,
          patch: { loading: false, loadingMore: false, failure },
        }),
      },
    }),
    ClickedRedeliver: ({ webhookId, deliveryId }) => startRedeliver(state, webhookId, deliveryId),
    Redelivered: ({ webhookId, response }) => ({
      model: {
        ...state,
        deliveries: prependRedelivery({
          map: state.deliveries,
          id: webhookId,
          delivery: response.delivery,
        }),
      },
      outMessage: Intent_.toast(redeliverToastText(t, response.delivery)),
    }),
    FailedRedeliver: ({ webhookId, failure }) => ({
      model: {
        ...state,
        deliveries: withDeliveries({
          map: state.deliveries,
          id: webhookId,
          patch: { redeliveringId: null, failure },
        }),
      },
    }),
  } satisfies Partial<Handlers>;
}

function startEdit(state: PersonalWebhooksState, id: PersonalWebhookId): Result {
  const webhook = Arr.findFirst(Remote.dataOf(state.list)?.webhooks ?? [], (w) => w.id === id);
  return Option.match(webhook, {
    onNone: () => ({ model: state }),
    onSome: (found) => ({
      model: {
        ...state,
        editingId: found.id,
        draft: ViewModels.personalWebhookDraftFromView(found),
        showErrors: false,
      },
    }),
  });
}

function submitDraft(state: PersonalWebhooksState): Result {
  if (state.draft === null || state.saving) return { model: state };
  if (state.editingId !== null) {
    const editingId = state.editingId;
    return Option.match(ViewModels.personalWebhookPatchBody(state.draft), {
      onNone: () => ({ model: { ...state, showErrors: true } }),
      onSome: (body) => ({
        model: { ...state, saving: true, actionFailure: null },
        commands: [cmdUpdatePersonalWebhook(editingId, body)],
      }),
    });
  }
  return Option.match(ViewModels.personalWebhookCreateBody(state.draft), {
    onNone: () => ({ model: { ...state, showErrors: true } }),
    onSome: (body) => ({
      model: { ...state, saving: true, actionFailure: null },
      commands: [cmdCreatePersonalWebhook(body)],
    }),
  });
}

function onCreated(state: PersonalWebhooksState, created: PersonalWebhookCreated): Result {
  const next: PersonalWebhooksState = {
    ...state,
    draft: null,
    editingId: null,
    saving: false,
    showErrors: false,
    secret: created.secret,
    secretCopied: false,
  };
  if (state.list._tag === "Loaded") {
    return {
      model: {
        ...next,
        list: mapWebhooks(state, (webhooks) =>
          ViewModels.upsertPersonalWebhook({ webhooks, webhook: created.webhook }),
        ),
      },
    };
  }
  const reloaded = loadPersonalWebhooks(next);
  return { model: reloaded.state, commands: [reloaded.command] };
}

function confirmDelete(state: PersonalWebhooksState): Result {
  const deletingId = state.deletingId;
  if (deletingId === null) return { model: state };
  return busyWith({ ...state, deletingId: null }, deletingId, cmdDeletePersonalWebhook(deletingId));
}

function confirmRotate(state: PersonalWebhooksState): Result {
  const rotatingId = state.rotatingId;
  const payload = ViewModels.webhookRotateBody(state.rotateGraceSeconds);
  if (rotatingId === null || Option.isNone(payload)) return { model: state };
  return busyWith(state, rotatingId, cmdRotatePersonalWebhookSecret(rotatingId, payload.value));
}

function confirmExpire(state: PersonalWebhooksState): Result {
  const expiringId = state.expiringId;
  if (expiringId === null) return { model: state };
  return busyWith(state, expiringId, cmdExpirePersonalWebhookPreviousSecret(expiringId));
}

function toggleDeliveries(state: PersonalWebhooksState, id: PersonalWebhookId): Result {
  const current = deliveriesOf({ map: state.deliveries, id });
  if (current.expanded) {
    return {
      model: {
        ...state,
        deliveries: withDeliveries({
          map: state.deliveries,
          id,
          patch: { expanded: false },
        }),
      },
    };
  }
  return {
    model: {
      ...state,
      deliveries: withDeliveries({
        map: state.deliveries,
        id,
        patch: { expanded: true, loading: true, failure: null },
      }),
    },
    commands: [cmdListPersonalWebhookDeliveries(id, null)],
  };
}

function loadMoreDeliveries(state: PersonalWebhooksState, id: PersonalWebhookId): Result {
  const current = deliveriesOf({ map: state.deliveries, id });
  if (current.nextCursor === null || current.loading || current.loadingMore) {
    return { model: state };
  }
  return {
    model: {
      ...state,
      deliveries: withDeliveries({
        map: state.deliveries,
        id,
        patch: { loadingMore: true, failure: null },
      }),
    },
    commands: [cmdListPersonalWebhookDeliveries(id, current.nextCursor)],
  };
}

function startRedeliver(
  state: PersonalWebhooksState,
  webhookId: PersonalWebhookId,
  deliveryId: WebhookDeliveryId,
): Result {
  const current = deliveriesOf({ map: state.deliveries, id: webhookId });
  if (current.redeliveringId !== null) return { model: state };
  return {
    model: {
      ...state,
      deliveries: withDeliveries({
        map: state.deliveries,
        id: webhookId,
        patch: { redeliveringId: deliveryId, failure: null },
      }),
    },
    commands: [cmdRedeliverPersonalWebhookDelivery(webhookId, deliveryId)],
  };
}

function redeliverToastText(
  t: ReturnType<typeof translator>,
  delivery: {
    readonly status: string;
    readonly error: string | null;
    readonly httpStatus: number | null;
  },
): string {
  if (delivery.status === "delivered") return t.t("workspace.webhooks.deliveries.redelivered");
  const error = delivery.error ?? String(delivery.httpStatus ?? "—");
  return t.t("workspace.webhooks.deliveries.redeliverFailed", { error });
}

function mapWebhooks(
  state: PersonalWebhooksState,
  f: (webhooks: ReadonlyArray<PersonalWebhookView>) => ReadonlyArray<PersonalWebhookView>,
): PersonalWebhooksState["list"] {
  return state.list._tag === "Loaded"
    ? { ...state.list, data: { webhooks: f(state.list.data.webhooks) } }
    : state.list;
}

function busyWith(
  state: PersonalWebhooksState,
  id: PersonalWebhookId,
  command: PageCommand<PersonalWebhooksMessage>,
): Result {
  if (state.busyId !== null) return { model: state };
  return {
    model: { ...state, busyId: id, testResult: null, actionFailure: null },
    commands: [command],
  };
}

// --- Commands ------------------------------------------------------------------------------------

function cmdLoadPersonalWebhooks(seq: number) {
  return cmd(
    PersonalWebhooksMessage,
    "Account.LoadPersonalWebhooks",
    request(
      (c) => c.notifications.listPersonalWebhooks(),
      (data): PersonalWebhooksMessage => PersonalWebhooksMessage.GotList({ seq, data }),
      (failure): PersonalWebhooksMessage => PersonalWebhooksMessage.FailedList({ seq, failure }),
    ),
  );
}

function cmdCreatePersonalWebhook(payload: PersonalWebhookCreateInput) {
  return cmd(
    PersonalWebhooksMessage,
    "Account.CreatePersonalWebhook",
    request(
      (c) => c.notifications.createPersonalWebhook({ payload }),
      (created): PersonalWebhooksMessage => PersonalWebhooksMessage.Created({ created }),
      (failure): PersonalWebhooksMessage => PersonalWebhooksMessage.FailedAction({ failure }),
    ),
  );
}

function cmdUpdatePersonalWebhook(
  webhookId: PersonalWebhookId,
  payload: PersonalWebhookPatchInput,
) {
  return cmd(
    PersonalWebhooksMessage,
    "Account.UpdatePersonalWebhook",
    request(
      (c) => c.notifications.updatePersonalWebhook({ params: { webhookId }, payload }),
      (webhook): PersonalWebhooksMessage => PersonalWebhooksMessage.Updated({ webhook }),
      (failure): PersonalWebhooksMessage => PersonalWebhooksMessage.FailedAction({ failure }),
    ),
  );
}

function cmdDeletePersonalWebhook(webhookId: PersonalWebhookId) {
  return cmd(
    PersonalWebhooksMessage,
    "Account.DeletePersonalWebhook",
    request(
      (c) => c.notifications.deletePersonalWebhook({ params: { webhookId } }),
      (): PersonalWebhooksMessage => PersonalWebhooksMessage.Deleted({ id: webhookId }),
      (failure): PersonalWebhooksMessage => PersonalWebhooksMessage.FailedAction({ failure }),
    ),
  );
}

function cmdTestPersonalWebhook(webhookId: PersonalWebhookId) {
  return cmd(
    PersonalWebhooksMessage,
    "Account.TestPersonalWebhook",
    request(
      (c) => c.notifications.testPersonalWebhook({ params: { webhookId } }),
      (result): PersonalWebhooksMessage =>
        PersonalWebhooksMessage.Tested({ id: webhookId, result }),
      (failure): PersonalWebhooksMessage => PersonalWebhooksMessage.FailedAction({ failure }),
    ),
  );
}

function cmdRotatePersonalWebhookSecret(webhookId: PersonalWebhookId, payload: WebhookRotateInput) {
  return cmd(
    PersonalWebhooksMessage,
    "Account.RotatePersonalWebhookSecret",
    request(
      (c) => c.notifications.rotatePersonalWebhookSecret({ params: { webhookId }, payload }),
      (rotated): PersonalWebhooksMessage => PersonalWebhooksMessage.RotatedSecret({ rotated }),
      (failure): PersonalWebhooksMessage => PersonalWebhooksMessage.FailedAction({ failure }),
    ),
  );
}

function cmdExpirePersonalWebhookPreviousSecret(webhookId: PersonalWebhookId) {
  return cmd(
    PersonalWebhooksMessage,
    "Account.ExpirePersonalWebhookPreviousSecret",
    request(
      (c) => c.notifications.expirePersonalWebhookPreviousSecret({ params: { webhookId } }),
      (webhook): PersonalWebhooksMessage =>
        PersonalWebhooksMessage.ExpiredPreviousSecret({ webhook }),
      (failure): PersonalWebhooksMessage => PersonalWebhooksMessage.FailedAction({ failure }),
    ),
  );
}

function cmdListPersonalWebhookDeliveries(webhookId: PersonalWebhookId, cursor: string | null) {
  return cmd(
    PersonalWebhooksMessage,
    "Account.ListPersonalWebhookDeliveries",
    request(
      (c) =>
        c.notifications.listPersonalWebhookDeliveries({
          params: { webhookId },
          query: cursor === null ? {} : { cursor },
        }),
      (page): PersonalWebhooksMessage =>
        PersonalWebhooksMessage.GotDeliveries({ id: webhookId, page, append: cursor !== null }),
      (failure): PersonalWebhooksMessage =>
        PersonalWebhooksMessage.FailedDeliveries({ id: webhookId, failure }),
    ),
  );
}

function cmdRedeliverPersonalWebhookDelivery(
  webhookId: PersonalWebhookId,
  deliveryId: WebhookDeliveryId,
) {
  return cmd(
    PersonalWebhooksMessage,
    "Account.RedeliverPersonalWebhookDelivery",
    request(
      (c) =>
        c.notifications.redeliverPersonalWebhookDelivery({
          params: { webhookId, deliveryId },
        }),
      (response): PersonalWebhooksMessage =>
        PersonalWebhooksMessage.Redelivered({ webhookId, response }),
      (failure): PersonalWebhooksMessage =>
        PersonalWebhooksMessage.FailedRedeliver({ webhookId, failure }),
    ),
  );
}

function cmdCopySecret(secret: string): PageCommand<PersonalWebhooksMessage> {
  return cmd(
    PersonalWebhooksMessage,
    "Account.CopyPersonalWebhookSecret",
    writeClipboard(secret).pipe(
      Effect.map((copied) => PersonalWebhooksMessage.CopiedSecret({ copied })),
    ),
  );
}
