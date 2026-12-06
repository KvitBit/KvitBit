/**
 * Workspace Settings -> Notifications (ADR-0011): the member's per-Workspace overrides and, for
 * owners and admins, Workspace webhooks. Rules live in ui-port `notification-settings`.
 */
import type {
  WebhookCreate,
  WebhookView,
  WorkspaceNotificationPreferencesPatch,
} from "@kvitbit/api-contract";
import type { WebhookId, WorkspaceId } from "@kvitbit/domain/contract";
import { ViewModels } from "@kvitbit/ui-port";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { request } from "../../app/api";
import { writeClipboard } from "../../app/browser";
import { apiCommand as cmd, type PageCommand } from "../../app/commands";
import { translator } from "../../app/i18n";
import { Intent_ } from "../../app/intent";
import type { MessageHandlers, PageContext, PageReturn } from "../../app/page";
import * as Remote from "../../app/remote";
import { Message, type Model, type SettingsSection } from "./state";

type UpdateHandlers = MessageHandlers<Message, PageReturn<Model, Message>>;

export const initialWebhooksForm: Model["webhooksForm"] = {
  draft: null,
  showErrors: false,
  saving: false,
  secret: null,
  busyId: null,
  deletingId: null,
  testResult: null,
};

const cmdLoadOverrides = (workspaceId: WorkspaceId, seq: number) =>
  cmd(
    Message,
    "Settings.LoadOverrides",
    request(
      (c) => c.workspaceNotifications.getPreferences({ params: { workspaceId } }),
      (data): Message => Message.GotOverrides({ seq, data }),
      (failure): Message => Message.FailedOverrides({ seq, failure }),
    ),
  );

const cmdLoadWebhooks = (workspaceId: WorkspaceId, seq: number) =>
  cmd(
    Message,
    "Settings.LoadWebhooks",
    request(
      (c) => c.workspaceNotifications.listWebhooks({ params: { workspaceId } }),
      (data): Message => Message.GotWebhooks({ seq, data }),
      (failure): Message => Message.FailedWebhooks({ seq, failure }),
    ),
  );

const cmdSaveOverrides = (
  workspaceId: WorkspaceId,
  payload: typeof WorkspaceNotificationPreferencesPatch.Type,
) =>
  cmd(
    Message,
    "Settings.SaveOverrides",
    request(
      (c) => c.workspaceNotifications.updatePreferences({ params: { workspaceId }, payload }),
      (data): Message => Message.SavedOverrides({ data }),
      (failure): Message => Message.FailedWebhookAction({ failure }),
    ),
  );

const cmdCreateWebhook = (workspaceId: WorkspaceId, payload: typeof WebhookCreate.Type) =>
  cmd(
    Message,
    "Settings.CreateWebhook",
    request(
      (c) => c.workspaceNotifications.createWebhook({ params: { workspaceId }, payload }),
      (created): Message => Message.CreatedWebhook({ created }),
      (failure): Message => Message.FailedWebhookAction({ failure }),
    ),
  );

const cmdCopyWebhookSecret = (secret: string): PageCommand<Message> =>
  cmd(
    Message,
    "Settings.CopyWebhookSecret",
    writeClipboard(secret).pipe(Effect.as(Message.CopiedWebhookSecret())),
  );

const cmdSetWebhookEnabled = (workspaceId: WorkspaceId, webhookId: WebhookId, enabled: boolean) =>
  cmd(
    Message,
    "Settings.UpdateWebhook",
    request(
      (c) =>
        c.workspaceNotifications.updateWebhook({
          params: { workspaceId, webhookId },
          payload: { enabled },
        }),
      (webhook): Message => Message.UpdatedWebhook({ webhook }),
      (failure): Message => Message.FailedWebhookAction({ failure }),
    ),
  );

const cmdTestWebhook = (workspaceId: WorkspaceId, webhookId: WebhookId) =>
  cmd(
    Message,
    "Settings.TestWebhook",
    request(
      (c) => c.workspaceNotifications.testWebhook({ params: { workspaceId, webhookId } }),
      (result): Message => Message.TestedWebhook({ id: webhookId, result }),
      (failure): Message => Message.FailedWebhookAction({ failure }),
    ),
  );

const cmdDeleteWebhook = (workspaceId: WorkspaceId, webhookId: WebhookId) =>
  cmd(
    Message,
    "Settings.DeleteWebhook",
    request(
      (c) => c.workspaceNotifications.deleteWebhook({ params: { workspaceId, webhookId } }),
      (): Message => Message.DeletedWebhook({ id: webhookId }),
      (failure): Message => Message.FailedWebhookAction({ failure }),
    ),
  );

/** Channels shown for overrides: webhooks are Workspace-level, push depends on server config. */
export const OVERRIDE_CHANNELS = ViewModels.notificationChannels(false);

export const overrideRowsOf = (model: Model): ReadonlyArray<ViewModels.OverrideRow> =>
  Option.match(Option.fromUndefinedOr(Remote.dataOf(model.overrides)), {
    onNone: () => [],
    onSome: (prefs) => ViewModels.overrideRows({ prefs, channels: OVERRIDE_CHANNELS }),
  });

const withForm = (model: Model, form: Partial<Model["webhooksForm"]>): Model => ({
  ...model,
  webhooksForm: { ...model.webhooksForm, ...form },
});

const mapWebhooks = (
  model: Model,
  f: (webhooks: ReadonlyArray<WebhookView>) => ReadonlyArray<WebhookView>,
): Model["webhooks"] =>
  model.webhooks._tag === "Loaded"
    ? { ...model.webhooks, data: { webhooks: f(model.webhooks.data.webhooks) } }
    : model.webhooks;

const overrideHandlers = (model: Model, wsId: WorkspaceId | undefined) =>
  ({
    GotOverrides: ({ seq, data }) => ({
      model: { ...model, overrides: Remote.succeed(model.overrides, seq, data) },
    }),
    FailedOverrides: ({ seq, failure }) => ({
      model: { ...model, overrides: Remote.fail(model.overrides, seq, failure) },
    }),
    ToggledOverride: ({ topic, channel, enabled }) => {
      const patch = ViewModels.overrideTogglePatch({
        rows: overrideRowsOf(model),
        topic,
        channel,
        enabled,
      });
      if (wsId === undefined || Option.isNone(patch)) return { model };
      return {
        model: { ...model, actionFailure: null },
        commands: [cmdSaveOverrides(wsId, patch.value)],
      };
    },
    ClickedResetOverride: ({ topic, channel }) => {
      const patch = ViewModels.overrideResetPatch({ rows: overrideRowsOf(model), topic, channel });
      if (wsId === undefined || Option.isNone(patch)) return { model };
      return {
        model: { ...model, actionFailure: null },
        commands: [cmdSaveOverrides(wsId, patch.value)],
      };
    },
    SavedOverrides: ({ data }) => ({
      model: {
        ...model,
        overrides: { _tag: "Loaded", seq: Remote.seqOf(model.overrides), data },
      },
    }),
  }) satisfies Partial<UpdateHandlers>;

const webhookDraftHandlers = (model: Model, wsId: WorkspaceId | undefined) => {
  const draft = model.webhooksForm.draft;
  const editDraft = (next: (d: ViewModels.WebhookDraft) => ViewModels.WebhookDraft) => ({
    model: draft === null ? model : withForm(model, { draft: next(draft) }),
  });
  return {
    ClickedToggleCreateWebhook: () => ({
      model: withForm(model, {
        draft: draft === null ? ViewModels.emptyWebhookDraft : null,
        showErrors: false,
      }),
    }),
    ChangedWebhookName: ({ value }) => editDraft((d) => ({ ...d, name: value })),
    ChangedWebhookUrl: ({ value }) => editDraft((d) => ({ ...d, url: value })),
    ToggledWebhookDraftTopic: ({ topic }) =>
      editDraft((d) => ViewModels.toggleDraftTopic({ draft: d, topic })),
    ClickedCreateWebhook: () => {
      if (draft === null || wsId === undefined || model.webhooksForm.saving) return { model };
      return Option.match(ViewModels.webhookCreateBody(draft), {
        onNone: () => ({ model: withForm(model, { showErrors: true }) }),
        onSome: (body) => ({
          model: { ...withForm(model, { saving: true }), actionFailure: null },
          commands: [cmdCreateWebhook(wsId, body)],
        }),
      });
    },
    CreatedWebhook: ({ created }) => {
      const next = withForm(model, {
        draft: null,
        saving: false,
        showErrors: false,
        secret: created.secret,
      });
      if (model.webhooks._tag === "Loaded") {
        return {
          model: {
            ...next,
            webhooks: mapWebhooks(model, (webhooks) =>
              ViewModels.upsertWebhook({ webhooks, webhook: created.webhook }),
            ),
          },
        };
      }
      if (wsId === undefined) return { model: next };
      const pending = Remote.load(model.webhooks);
      return {
        model: { ...next, webhooks: pending },
        commands: [cmdLoadWebhooks(wsId, Remote.seqOf(pending))],
      };
    },
    ClickedCopyWebhookSecret: () =>
      model.webhooksForm.secret === null
        ? { model }
        : { model, commands: [cmdCopyWebhookSecret(model.webhooksForm.secret)] },
    ClickedDismissWebhookSecret: () => ({ model: withForm(model, { secret: null }) }),
  } satisfies Partial<UpdateHandlers>;
};

/** Starts one webhook request unless another is in flight. */
const busyWith = (
  model: Model,
  id: WebhookId,
  command: PageCommand<Message> | undefined,
): PageReturn<Model, Message> =>
  command === undefined || model.webhooksForm.busyId !== null
    ? { model }
    : {
        model: { ...withForm(model, { busyId: id, testResult: null }), actionFailure: null },
        commands: [command],
      };

const webhookActionHandlers = (model: Model, ctx: PageContext, wsId: WorkspaceId | undefined) => {
  const t = translator(ctx.locale);
  const deletingId = model.webhooksForm.deletingId;
  return {
    ToggledWebhookEnabled: ({ id, enabled }) =>
      busyWith(model, id, wsId === undefined ? undefined : cmdSetWebhookEnabled(wsId, id, enabled)),
    UpdatedWebhook: ({ webhook }) => ({
      model: {
        ...withForm(model, { busyId: null }),
        webhooks: mapWebhooks(model, (webhooks) => ViewModels.upsertWebhook({ webhooks, webhook })),
      },
    }),
    ClickedTestWebhook: ({ id }) =>
      busyWith(model, id, wsId === undefined ? undefined : cmdTestWebhook(wsId, id)),
    TestedWebhook: ({ id, result }) => ({
      model: withForm(model, { busyId: null, testResult: { id, result } }),
    }),
    ClickedAskDeleteWebhook: ({ id }) => ({ model: withForm(model, { deletingId: id }) }),
    ClickedCancelDeleteWebhook: () => ({ model: withForm(model, { deletingId: null }) }),
    ClickedConfirmDeleteWebhook: () =>
      deletingId === null
        ? { model }
        : busyWith(
            withForm(model, { deletingId: null }),
            deletingId,
            wsId === undefined ? undefined : cmdDeleteWebhook(wsId, deletingId),
          ),
    DeletedWebhook: ({ id }) => ({
      model: {
        ...withForm(model, { busyId: null }),
        webhooks: mapWebhooks(model, (webhooks) => Arr.filter(webhooks, (w) => w.id !== id)),
      },
      outMessage: Intent_.toast(t.t("workspace.webhooks.deleted")),
    }),
    CopiedWebhookSecret: () => ({
      model,
      outMessage: Intent_.toast(t.t("workspace.webhooks.secret.copied")),
    }),
    FailedWebhookAction: ({ failure }) => ({
      model: {
        ...withForm(model, { busyId: null, saving: false }),
        actionFailure:
          ctx.route._tag === "Settings" && ctx.route.section === "notifications"
            ? failure
            : model.actionFailure,
      },
    }),
  } satisfies Partial<UpdateHandlers>;
};

const webhookLoadHandlers = (model: Model) =>
  ({
    GotWebhooks: ({ seq, data }) => ({
      model: { ...model, webhooks: Remote.succeed(model.webhooks, seq, data) },
    }),
    FailedWebhooks: ({ seq, failure }) => ({
      model: { ...model, webhooks: Remote.fail(model.webhooks, seq, failure) },
    }),
  }) satisfies Partial<UpdateHandlers>;

const notificationsHandlers = (model: Model, ctx: PageContext, wsId: WorkspaceId | undefined) => ({
  ...overrideHandlers(model, wsId),
  ...webhookLoadHandlers(model),
  ...webhookDraftHandlers(model, wsId),
  ...webhookActionHandlers(model, ctx, wsId),
});

/** Starts the section's loads; webhooks load only for roles that may manage them. */
const startLoads = ({
  start,
  model,
  section,
  ctx,
}: {
  readonly start: <A>(
    remote: Remote.Remote<A>,
    enabled: boolean,
    load: (id: WorkspaceId, seq: number) => PageCommand<Message>,
  ) => Remote.Remote<A>;
  readonly model: Model;
  readonly section: SettingsSection | undefined;
  readonly ctx: PageContext;
}) => {
  const open = section === "notifications";
  return {
    overrides: start(model.overrides, open, cmdLoadOverrides),
    webhooks: start(
      model.webhooks,
      open && ViewModels.canManageWebhooks(ctx.workspace?.role ?? "member"),
      cmdLoadWebhooks,
    ),
  };
};

/** Section API used by the Settings page; loads, initial form and update handlers. */
export const WorkspaceNotifications = {
  loadOverrides: cmdLoadOverrides,
  loadWebhooks: cmdLoadWebhooks,
  handlers: notificationsHandlers,
  startLoads,
} as const;
