/**
 * Workspace Settings -> Notifications (ADR-0011, ADR-0016): the member's per-Workspace overrides
 * and, for owners and admins, Workspace webhooks with secret rotation and 30-day delivery log.
 * Rules live in ui-port `notification-settings`.
 */
import {
  WEBHOOK_ROTATE_GRACE_DEFAULT_SECONDS,
  type WebhookCreate,
  type WebhookRotateInput,
  type WebhookView,
  type WorkspaceNotificationPreferences,
  type WorkspaceNotificationPreferencesPatch,
  type WorkspaceNotificationPreferenceView,
} from "@kvitbit/api-contract";
import type {
  AlertTopic,
  NotificationChannel,
  WebhookDeliveryId,
  WebhookId,
  WorkspaceId,
} from "@kvitbit/domain/contract";
import { ViewModels } from "@kvitbit/ui-port";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { type Failure, queuedWrite, request } from "../../app/api";
import { writeClipboard } from "../../app/browser";
import { apiCommand as cmd, type PageCommand } from "../../app/commands";
import { translator } from "../../app/i18n";
import { Intent_ } from "../../app/intent";
import type { MessageHandlers, PageContext, PageReturn } from "../../app/page";
import * as Remote from "../../app/remote";
import { Message, type Model, type SettingsSection } from "./state";
import {
  deliveriesOf,
  mergeDeliveriesPage,
  prependRedelivery,
  withDeliveries,
  withoutDeliveries,
} from "./webhook-deliveries";

type UpdateHandlers = MessageHandlers<Message, PageReturn<Model, Message>>;
type OverridePrefs = typeof WorkspaceNotificationPreferences.Type;
type OverrideEntry = typeof WorkspaceNotificationPreferenceView.Type;

export const initialWebhooksForm: Model["webhooksForm"] = {
  draft: null,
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
  overrideInFlight: 0,
  overrideCellSeq: {},
  webhookToggleSeq: {},
};

/** Channels shown for per-workspace overrides: email, in-app, and personal webhooks. */
export const OVERRIDE_CHANNELS = ViewModels.notificationChannels({ push: false, webhook: true });

export const overrideRowsOf = (model: Model): ReadonlyArray<ViewModels.OverrideRow> =>
  Option.match(Option.fromUndefinedOr(Remote.dataOf(model.overrides)), {
    onNone: () => [],
    onSome: (prefs) => ViewModels.overrideRows({ prefs, channels: OVERRIDE_CHANNELS }),
  });

/** Section API used by the Settings page; loads, initial form and update handlers. */
export const WorkspaceNotifications = {
  loadOverrides: cmdLoadOverrides,
  loadWebhooks: cmdLoadWebhooks,
  handlers: notificationsHandlers,
  startLoads,
} as const;

function notificationsHandlers(model: Model, ctx: PageContext, wsId: WorkspaceId | undefined) {
  return {
    ...overrideHandlers(model, ctx, wsId),
    ...webhookLoadHandlers(model),
    ...webhookDraftHandlers(model, wsId),
    ...webhookActionHandlers(model, ctx, wsId),
    ...webhookRotateHandlers(model, ctx, wsId),
    ...webhookDeliveryHandlers(model, ctx, wsId),
  };
}

/** Starts the section's loads; webhooks load only for roles that may manage them. */
function startLoads({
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
}) {
  const open = section === "notifications";
  return {
    overrides: start(model.overrides, open, cmdLoadOverrides),
    webhooks: start(
      model.webhooks,
      open && ViewModels.canManageWebhooks(ctx.workspace?.role ?? "member"),
      cmdLoadWebhooks,
    ),
  };
}

function overrideHandlers(model: Model, ctx: PageContext, wsId: WorkspaceId | undefined) {
  return {
    GotOverrides: ({ seq, data }) => ({
      model: { ...model, overrides: Remote.succeed(model.overrides, seq, data) },
    }),
    FailedOverrides: ({ seq, failure }) => ({
      model: { ...model, overrides: Remote.fail(model.overrides, seq, failure) },
    }),
    ToggledOverride: ({ topic, channel, enabled }) =>
      toggleOverride(model, wsId, topic, channel, enabled),
    ClickedResetOverride: ({ topic, channel }) => resetOverride(model, wsId, topic, channel),
    SavedOverrides: ({ data }) => {
      const nextInFlight = Math.max(0, model.webhooksForm.overrideInFlight - 1);
      return {
        model: {
          ...withForm(model, { overrideInFlight: nextInFlight }),
          overrides:
            nextInFlight === 0
              ? { _tag: "Loaded", seq: Remote.seqOf(model.overrides), data }
              : model.overrides,
        },
      };
    },
    QueuedOverrides: () => ({
      model: withForm(model, {
        overrideInFlight: Math.max(0, model.webhooksForm.overrideInFlight - 1),
      }),
    }),
    FailedSaveOverrides: ({ topic, channel, previous, seq, failure }) => {
      const nextInFlight = Math.max(0, model.webhooksForm.overrideInFlight - 1);
      const isLatest =
        (model.webhooksForm.overrideCellSeq[overrideCellKey(topic, channel)] ?? 0) === seq;
      return {
        model: {
          ...withForm(model, { overrideInFlight: nextInFlight }),
          overrides: isLatest
            ? mapOverrides(model, (d) => restoreOverrideEntry(d, topic, channel, previous))
            : model.overrides,
          actionFailure: notificationsFailure(ctx, model, failure),
        },
      };
    },
  } satisfies Partial<UpdateHandlers>;
}

function webhookLoadHandlers(model: Model) {
  return {
    GotWebhooks: ({ seq, data }) => ({
      model: { ...model, webhooks: Remote.succeed(model.webhooks, seq, data) },
    }),
    FailedWebhooks: ({ seq, failure }) => ({
      model: { ...model, webhooks: Remote.fail(model.webhooks, seq, failure) },
    }),
  } satisfies Partial<UpdateHandlers>;
}

function webhookDraftHandlers(model: Model, wsId: WorkspaceId | undefined) {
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
    ClickedCreateWebhook: () => submitWebhookCreate(model, draft, wsId),
    CreatedWebhook: ({ created }) => onCreatedWebhook(model, created, wsId),
    ClickedCopyWebhookSecret: () =>
      model.webhooksForm.secret === null
        ? { model }
        : { model, commands: [cmdCopyWebhookSecret(model.webhooksForm.secret)] },
    ClickedDismissWebhookSecret: () => ({
      model: withForm(model, { secret: null, secretCopied: false }),
    }),
  } satisfies Partial<UpdateHandlers>;
}

function submitWebhookCreate(
  model: Model,
  draft: ViewModels.WebhookDraft | null,
  wsId: WorkspaceId | undefined,
): PageReturn<Model, Message> {
  if (draft === null || wsId === undefined || model.webhooksForm.saving) return { model };
  return Option.match(ViewModels.webhookCreateBody(draft), {
    onNone: () => ({ model: withForm(model, { showErrors: true }) }),
    onSome: (body) => ({
      model: { ...withForm(model, { saving: true }), actionFailure: null },
      commands: [cmdCreateWebhook(wsId, body)],
    }),
  });
}

function onCreatedWebhook(
  model: Model,
  created: { readonly webhook: WebhookView; readonly secret: string },
  wsId: WorkspaceId | undefined,
): PageReturn<Model, Message> {
  const next = withForm(model, {
    draft: null,
    saving: false,
    showErrors: false,
    secret: created.secret,
    secretCopied: false,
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
}

function webhookActionHandlers(model: Model, ctx: PageContext, wsId: WorkspaceId | undefined) {
  const t = translator(ctx.locale);
  return {
    ToggledWebhookEnabled: ({ id, enabled }) => toggleWebhookEnabled(model, wsId, id, enabled),
    UpdatedWebhook: ({ webhook, seq }) => {
      const latest = model.webhooksForm.webhookToggleSeq[webhook.id] ?? 0;
      if (seq !== undefined && seq !== latest) return { model };
      return {
        model: {
          ...model,
          webhooks: mapWebhooks(model, (webhooks) =>
            ViewModels.upsertWebhook({ webhooks, webhook }),
          ),
        },
      };
    },
    QueuedWebhookToggle: () => ({ model }),
    FailedWebhookToggle: ({ id, enabled, seq, failure }) => {
      const isLatest = (model.webhooksForm.webhookToggleSeq[id] ?? 0) === seq;
      return {
        model: {
          ...model,
          webhooks: isLatest ? setWebhookEnabledInList(model, id, !enabled) : model.webhooks,
          actionFailure: notificationsFailure(ctx, model, failure),
        },
      };
    },
    ClickedTestWebhook: ({ id }) =>
      busyWith(model, id, wsId === undefined ? undefined : cmdTestWebhook(wsId, id)),
    TestedWebhook: ({ id, result }) => ({
      model: withForm(model, { busyId: null, testResult: { id, result } }),
    }),
    ClickedAskDeleteWebhook: ({ id }) => ({ model: withForm(model, { deletingId: id }) }),
    ClickedCancelDeleteWebhook: () => ({ model: withForm(model, { deletingId: null }) }),
    ClickedConfirmDeleteWebhook: () => confirmDeleteWebhook(model, wsId),
    DeletedWebhook: ({ id }) => ({
      model: {
        ...withForm(model, {
          busyId: null,
          deliveries: withoutDeliveries({ map: model.webhooksForm.deliveries, id }),
        }),
        webhooks: mapWebhooks(model, (webhooks) => Arr.filter(webhooks, (w) => w.id !== id)),
      },
      outMessage: Intent_.toast(t.t("workspace.webhooks.deleted")),
    }),
    CopiedWebhookSecret: ({ copied }) =>
      copied
        ? {
            model: withForm(model, { secretCopied: true }),
            outMessage: Intent_.toast(t.t("workspace.webhooks.secret.copied")),
          }
        : { model },
    FailedWebhookAction: ({ failure }) => ({
      model: {
        ...withForm(model, { busyId: null, saving: false, rotatingId: null, expiringId: null }),
        actionFailure: isNotificationsSection(ctx) ? failure : model.actionFailure,
      },
    }),
  } satisfies Partial<UpdateHandlers>;
}

function webhookRotateHandlers(model: Model, ctx: PageContext, wsId: WorkspaceId | undefined) {
  const t = translator(ctx.locale);
  return {
    ClickedAskRotateWebhook: ({ id }) => ({
      model: withForm(model, {
        rotatingId: id,
        rotateGraceSeconds: WEBHOOK_ROTATE_GRACE_DEFAULT_SECONDS,
      }),
    }),
    ChangedRotateWebhookGrace: ({ seconds }) => ({
      model: withForm(model, { rotateGraceSeconds: seconds }),
    }),
    ClickedCancelRotateWebhook: () => ({ model: withForm(model, { rotatingId: null }) }),
    ClickedConfirmRotateWebhook: () => confirmRotateWebhook(model, wsId),
    RotatedWebhookSecret: ({ rotated }) => ({
      model: {
        ...withForm(model, {
          busyId: null,
          rotatingId: null,
          secret: rotated.secret,
          secretCopied: false,
        }),
        webhooks: mapWebhooks(model, (webhooks) =>
          ViewModels.upsertWebhook({ webhooks, webhook: rotated.webhook }),
        ),
      },
      outMessage: Intent_.toast(t.t("workspace.webhooks.rotate.rotated")),
    }),
    ClickedAskExpireWebhookPrevious: ({ id }) => ({ model: withForm(model, { expiringId: id }) }),
    ClickedCancelExpireWebhookPrevious: () => ({ model: withForm(model, { expiringId: null }) }),
    ClickedConfirmExpireWebhookPrevious: () => confirmExpirePrevious(model, wsId),
    ExpiredWebhookPreviousSecret: ({ webhook }) => ({
      model: {
        ...withForm(model, { busyId: null, expiringId: null }),
        webhooks: mapWebhooks(model, (webhooks) => ViewModels.upsertWebhook({ webhooks, webhook })),
      },
      outMessage: Intent_.toast(t.t("workspace.webhooks.rotation.expired")),
    }),
  } satisfies Partial<UpdateHandlers>;
}

function webhookDeliveryHandlers(model: Model, ctx: PageContext, wsId: WorkspaceId | undefined) {
  const t = translator(ctx.locale);
  return {
    ClickedToggleWebhookDeliveries: ({ id }) => toggleDeliveries(model, id, wsId),
    ClickedLoadMoreWebhookDeliveries: ({ id }) => loadMoreDeliveries(model, id, wsId),
    GotWebhookDeliveries: ({ id, page, append }) => ({
      model: withForm(model, {
        deliveries: mergeDeliveriesPage({
          map: model.webhooksForm.deliveries,
          id,
          page,
          append,
        }),
      }),
    }),
    FailedWebhookDeliveries: ({ id, failure }) => ({
      model: withForm(model, {
        deliveries: withDeliveries({
          map: model.webhooksForm.deliveries,
          id,
          patch: { loading: false, loadingMore: false, failure },
        }),
      }),
    }),
    ClickedRedeliverWebhook: ({ webhookId, deliveryId }) =>
      startRedeliver(model, webhookId, deliveryId, wsId),
    RedeliveredWebhook: ({ webhookId, response }) => ({
      model: withForm(model, {
        deliveries: prependRedelivery({
          map: model.webhooksForm.deliveries,
          id: webhookId,
          delivery: response.delivery,
        }),
      }),
      outMessage: Intent_.toast(redeliverToastText(t, response.delivery)),
    }),
    FailedRedeliverWebhook: ({ webhookId, failure }) => ({
      model: withForm(model, {
        deliveries: withDeliveries({
          map: model.webhooksForm.deliveries,
          id: webhookId,
          patch: { redeliveringId: null, failure },
        }),
      }),
    }),
  } satisfies Partial<UpdateHandlers>;
}

function confirmDeleteWebhook(
  model: Model,
  wsId: WorkspaceId | undefined,
): PageReturn<Model, Message> {
  const deletingId = model.webhooksForm.deletingId;
  if (deletingId === null || wsId === undefined) return { model };
  return busyWith(
    withForm(model, { deletingId: null }),
    deletingId,
    cmdDeleteWebhook(wsId, deletingId),
  );
}

function confirmRotateWebhook(
  model: Model,
  wsId: WorkspaceId | undefined,
): PageReturn<Model, Message> {
  const rotatingId = model.webhooksForm.rotatingId;
  const payload = ViewModels.webhookRotateBody(model.webhooksForm.rotateGraceSeconds);
  if (rotatingId === null || wsId === undefined || Option.isNone(payload)) return { model };
  return busyWith(model, rotatingId, cmdRotateWebhookSecret(wsId, rotatingId, payload.value));
}

function confirmExpirePrevious(
  model: Model,
  wsId: WorkspaceId | undefined,
): PageReturn<Model, Message> {
  const expiringId = model.webhooksForm.expiringId;
  if (expiringId === null || wsId === undefined) return { model };
  return busyWith(model, expiringId, cmdExpireWebhookPreviousSecret(wsId, expiringId));
}

function toggleDeliveries(
  model: Model,
  id: WebhookId,
  wsId: WorkspaceId | undefined,
): PageReturn<Model, Message> {
  const current = deliveriesOf({ map: model.webhooksForm.deliveries, id });
  if (current.expanded) {
    return {
      model: withForm(model, {
        deliveries: withDeliveries({
          map: model.webhooksForm.deliveries,
          id,
          patch: { expanded: false },
        }),
      }),
    };
  }
  const expanded = withDeliveries({
    map: model.webhooksForm.deliveries,
    id,
    patch: { expanded: true, loading: wsId !== undefined, failure: null },
  });
  return wsId === undefined
    ? { model: withForm(model, { deliveries: expanded }) }
    : {
        model: withForm(model, { deliveries: expanded }),
        commands: [cmdListWebhookDeliveries(wsId, id, null)],
      };
}

function loadMoreDeliveries(
  model: Model,
  id: WebhookId,
  wsId: WorkspaceId | undefined,
): PageReturn<Model, Message> {
  const current = deliveriesOf({ map: model.webhooksForm.deliveries, id });
  if (wsId === undefined || current.nextCursor === null || current.loading || current.loadingMore) {
    return { model };
  }
  return {
    model: withForm(model, {
      deliveries: withDeliveries({
        map: model.webhooksForm.deliveries,
        id,
        patch: { loadingMore: true, failure: null },
      }),
    }),
    commands: [cmdListWebhookDeliveries(wsId, id, current.nextCursor)],
  };
}

function startRedeliver(
  model: Model,
  webhookId: WebhookId,
  deliveryId: WebhookDeliveryId,
  wsId: WorkspaceId | undefined,
): PageReturn<Model, Message> {
  const current = deliveriesOf({ map: model.webhooksForm.deliveries, id: webhookId });
  if (wsId === undefined || current.redeliveringId !== null) return { model };
  return {
    model: withForm(model, {
      deliveries: withDeliveries({
        map: model.webhooksForm.deliveries,
        id: webhookId,
        patch: { redeliveringId: deliveryId, failure: null },
      }),
    }),
    commands: [cmdRedeliverWebhookDelivery(wsId, webhookId, deliveryId)],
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

function isNotificationsSection(ctx: PageContext): boolean {
  return ctx.route._tag === "Settings" && ctx.route.section === "notifications";
}

function notificationsFailure(ctx: PageContext, model: Model, failure: Failure): Failure | null {
  return isNotificationsSection(ctx) ? failure : model.actionFailure;
}

function overrideCellKey(topic: AlertTopic, channel: NotificationChannel): string {
  return `${topic}:${channel}`;
}

function toggleOverride(
  model: Model,
  wsId: WorkspaceId | undefined,
  topic: AlertTopic,
  channel: NotificationChannel,
  enabled: boolean,
): PageReturn<Model, Message> {
  const data = Remote.dataOf(model.overrides);
  if (wsId === undefined || data === undefined) return { model };
  const patch = ViewModels.overrideTogglePatch({
    rows: overrideRowsOf(model),
    topic,
    channel,
    enabled,
  });
  if (Option.isNone(patch)) return { model };
  const previous = findOverrideEntry(data, topic, channel);
  const key = overrideCellKey(topic, channel);
  const seq = (model.webhooksForm.overrideCellSeq[key] ?? 0) + 1;
  return {
    model: {
      ...withForm(model, {
        overrideInFlight: model.webhooksForm.overrideInFlight + 1,
        overrideCellSeq: { ...model.webhooksForm.overrideCellSeq, [key]: seq },
      }),
      actionFailure: null,
      overrides: mapOverrides(model, (d) => withOverrideToggle(d, topic, channel, enabled)),
    },
    commands: [cmdSaveOverrides(wsId, patch.value, { topic, channel, previous, seq })],
  };
}

function resetOverride(
  model: Model,
  wsId: WorkspaceId | undefined,
  topic: AlertTopic,
  channel: NotificationChannel,
): PageReturn<Model, Message> {
  const data = Remote.dataOf(model.overrides);
  if (wsId === undefined || data === undefined) return { model };
  const patch = ViewModels.overrideResetPatch({ rows: overrideRowsOf(model), topic, channel });
  if (Option.isNone(patch)) return { model };
  const previous = findOverrideEntry(data, topic, channel);
  const key = overrideCellKey(topic, channel);
  const seq = (model.webhooksForm.overrideCellSeq[key] ?? 0) + 1;
  return {
    model: {
      ...withForm(model, {
        overrideInFlight: model.webhooksForm.overrideInFlight + 1,
        overrideCellSeq: { ...model.webhooksForm.overrideCellSeq, [key]: seq },
      }),
      actionFailure: null,
      overrides: mapOverrides(model, (d) => withOverrideReset(d, topic, channel)),
    },
    commands: [cmdSaveOverrides(wsId, patch.value, { topic, channel, previous, seq })],
  };
}

function toggleWebhookEnabled(
  model: Model,
  wsId: WorkspaceId | undefined,
  id: WebhookId,
  enabled: boolean,
): PageReturn<Model, Message> {
  if (wsId === undefined) return { model };
  const seq = (model.webhooksForm.webhookToggleSeq[id] ?? 0) + 1;
  return {
    model: {
      ...withForm(model, {
        webhookToggleSeq: { ...model.webhooksForm.webhookToggleSeq, [id]: seq },
      }),
      actionFailure: null,
      webhooks: setWebhookEnabledInList(model, id, enabled),
    },
    commands: [cmdSetWebhookEnabled(wsId, id, enabled, seq)],
  };
}

function mapOverrides(
  model: Model,
  f: (prefs: OverridePrefs) => OverridePrefs,
): Model["overrides"] {
  return model.overrides._tag === "Loaded" || model.overrides._tag === "Refreshing"
    ? { ...model.overrides, data: f(model.overrides.data) }
    : model.overrides;
}

function findOverrideEntry(
  prefs: OverridePrefs,
  topic: AlertTopic,
  channel: NotificationChannel,
): OverrideEntry | null {
  return Option.getOrNull(
    Arr.findFirst(prefs.preferences, (p) => p.topic === topic && p.channel === channel),
  );
}

function withOverrideToggle(
  prefs: OverridePrefs,
  topic: AlertTopic,
  channel: NotificationChannel,
  enabled: boolean,
): OverridePrefs {
  const matches = (p: OverrideEntry) => p.topic === topic && p.channel === channel;
  return Arr.some(prefs.preferences, matches)
    ? {
        preferences: Arr.map(prefs.preferences, (p) =>
          matches(p) && !p.mandatory ? { ...p, enabled, inherited: false } : p,
        ),
      }
    : {
        preferences: [
          ...prefs.preferences,
          { topic, channel, enabled, digestMode: "instant", mandatory: false, inherited: false },
        ],
      };
}

function withOverrideReset(
  prefs: OverridePrefs,
  topic: AlertTopic,
  channel: NotificationChannel,
): OverridePrefs {
  return {
    preferences: Arr.filter(
      prefs.preferences,
      (p) => !(p.topic === topic && p.channel === channel),
    ),
  };
}

function restoreOverrideEntry(
  prefs: OverridePrefs,
  topic: AlertTopic,
  channel: NotificationChannel,
  previous: OverrideEntry | null,
): OverridePrefs {
  if (previous === null) return withOverrideReset(prefs, topic, channel);
  const matches = (p: OverrideEntry) => p.topic === topic && p.channel === channel;
  return Arr.some(prefs.preferences, matches)
    ? { preferences: Arr.map(prefs.preferences, (p) => (matches(p) ? previous : p)) }
    : { preferences: [...prefs.preferences, previous] };
}

function withForm(model: Model, form: Partial<Model["webhooksForm"]>): Model {
  return { ...model, webhooksForm: { ...model.webhooksForm, ...form } };
}

function mapWebhooks(
  model: Model,
  f: (webhooks: ReadonlyArray<WebhookView>) => ReadonlyArray<WebhookView>,
): Model["webhooks"] {
  return model.webhooks._tag === "Loaded" || model.webhooks._tag === "Refreshing"
    ? { ...model.webhooks, data: { webhooks: f(model.webhooks.data.webhooks) } }
    : model.webhooks;
}

function setWebhookEnabledInList(model: Model, id: WebhookId, enabled: boolean): Model["webhooks"] {
  return mapWebhooks(model, (webhooks) =>
    Arr.map(webhooks, (w) => (w.id === id ? { ...w, enabled } : w)),
  );
}

/** Starts one webhook request unless another is in flight. */
function busyWith(
  model: Model,
  id: WebhookId,
  command: PageCommand<Message> | undefined,
): PageReturn<Model, Message> {
  if (command === undefined || model.webhooksForm.busyId !== null) return { model };
  return {
    model: { ...withForm(model, { busyId: id, testResult: null }), actionFailure: null },
    commands: [command],
  };
}

// --- Commands ------------------------------------------------------------------------------------

function cmdLoadOverrides(workspaceId: WorkspaceId, seq: number) {
  return cmd(
    Message,
    "Settings.LoadOverrides",
    request(
      (c) => c.workspaceNotifications.getPreferences({ params: { workspaceId } }),
      (data): Message => Message.GotOverrides({ seq, data }),
      (failure): Message => Message.FailedOverrides({ seq, failure }),
    ),
  );
}

function cmdLoadWebhooks(workspaceId: WorkspaceId, seq: number) {
  return cmd(
    Message,
    "Settings.LoadWebhooks",
    request(
      (c) => c.workspaceWebhooks.listWebhooks({ params: { workspaceId } }),
      (data): Message => Message.GotWebhooks({ seq, data }),
      (failure): Message => Message.FailedWebhooks({ seq, failure }),
    ),
  );
}

function cmdSaveOverrides(
  workspaceId: WorkspaceId,
  payload: typeof WorkspaceNotificationPreferencesPatch.Type,
  rollback: {
    readonly topic: AlertTopic;
    readonly channel: NotificationChannel;
    readonly previous: OverrideEntry | null;
    readonly seq: number;
  },
) {
  return cmd(
    Message,
    "Settings.SaveOverrides",
    queuedWrite(
      "workspaceNotifications.updatePreferences",
      { workspaceId, payload },
      {
        confirmed: (data): Message => Message.SavedOverrides({ data }),
        queued: (edit): Message => Message.QueuedOverrides({ edit }),
        failed: (failure): Message => Message.FailedSaveOverrides({ ...rollback, failure }),
      },
    ),
  );
}

function cmdCreateWebhook(workspaceId: WorkspaceId, payload: WebhookCreate) {
  return cmd(
    Message,
    "Settings.CreateWebhook",
    request(
      (c) => c.workspaceWebhooks.createWebhook({ params: { workspaceId }, payload }),
      (created): Message => Message.CreatedWebhook({ created }),
      (failure): Message => Message.FailedWebhookAction({ failure }),
    ),
  );
}

function cmdCopyWebhookSecret(secret: string): PageCommand<Message> {
  return cmd(
    Message,
    "Settings.CopyWebhookSecret",
    writeClipboard(secret).pipe(Effect.map((copied) => Message.CopiedWebhookSecret({ copied }))),
  );
}

function cmdSetWebhookEnabled(
  workspaceId: WorkspaceId,
  webhookId: WebhookId,
  enabled: boolean,
  seq: number,
) {
  return cmd(
    Message,
    "Settings.UpdateWebhook",
    queuedWrite(
      "workspaceWebhooks.updateWebhook",
      { workspaceId, webhookId, payload: { enabled } },
      {
        confirmed: (webhook): Message => Message.UpdatedWebhook({ webhook, seq }),
        queued: (edit): Message => Message.QueuedWebhookToggle({ id: webhookId, edit }),
        failed: (failure): Message =>
          Message.FailedWebhookToggle({ id: webhookId, enabled, seq, failure }),
      },
    ),
  );
}

function cmdTestWebhook(workspaceId: WorkspaceId, webhookId: WebhookId) {
  return cmd(
    Message,
    "Settings.TestWebhook",
    request(
      (c) => c.workspaceWebhooks.testWebhook({ params: { workspaceId, webhookId } }),
      (result): Message => Message.TestedWebhook({ id: webhookId, result }),
      (failure): Message => Message.FailedWebhookAction({ failure }),
    ),
  );
}

function cmdDeleteWebhook(workspaceId: WorkspaceId, webhookId: WebhookId) {
  return cmd(
    Message,
    "Settings.DeleteWebhook",
    request(
      (c) => c.workspaceWebhooks.deleteWebhook({ params: { workspaceId, webhookId } }),
      (): Message => Message.DeletedWebhook({ id: webhookId }),
      (failure): Message => Message.FailedWebhookAction({ failure }),
    ),
  );
}

function cmdRotateWebhookSecret(
  workspaceId: WorkspaceId,
  webhookId: WebhookId,
  payload: WebhookRotateInput,
) {
  return cmd(
    Message,
    "Settings.RotateWebhookSecret",
    request(
      (c) =>
        c.workspaceWebhooks.rotateWebhookSecret({
          params: { workspaceId, webhookId },
          payload,
        }),
      (rotated): Message => Message.RotatedWebhookSecret({ rotated }),
      (failure): Message => Message.FailedWebhookAction({ failure }),
    ),
  );
}

function cmdExpireWebhookPreviousSecret(workspaceId: WorkspaceId, webhookId: WebhookId) {
  return cmd(
    Message,
    "Settings.ExpireWebhookPreviousSecret",
    request(
      (c) =>
        c.workspaceWebhooks.expireWebhookPreviousSecret({ params: { workspaceId, webhookId } }),
      (webhook): Message => Message.ExpiredWebhookPreviousSecret({ webhook }),
      (failure): Message => Message.FailedWebhookAction({ failure }),
    ),
  );
}

function cmdListWebhookDeliveries(
  workspaceId: WorkspaceId,
  webhookId: WebhookId,
  cursor: string | null,
) {
  return cmd(
    Message,
    "Settings.ListWebhookDeliveries",
    request(
      (c) =>
        c.workspaceWebhooks.listWebhookDeliveries({
          params: { workspaceId, webhookId },
          query: cursor === null ? {} : { cursor },
        }),
      (page): Message =>
        Message.GotWebhookDeliveries({ id: webhookId, page, append: cursor !== null }),
      (failure): Message => Message.FailedWebhookDeliveries({ id: webhookId, failure }),
    ),
  );
}

function cmdRedeliverWebhookDelivery(
  workspaceId: WorkspaceId,
  webhookId: WebhookId,
  deliveryId: WebhookDeliveryId,
) {
  return cmd(
    Message,
    "Settings.RedeliverWebhookDelivery",
    request(
      (c) =>
        c.workspaceWebhooks.redeliverWebhookDelivery({
          params: { workspaceId, webhookId, deliveryId },
        }),
      (response): Message => Message.RedeliveredWebhook({ webhookId, response }),
      (failure): Message => Message.FailedRedeliverWebhook({ webhookId, failure }),
    ),
  );
}
