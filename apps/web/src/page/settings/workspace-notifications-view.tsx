/** @jsxImportSource @kvitbit/effect-ui-jsx */
/**
 * Workspace Settings -> Notifications view (ADR-0011, ADR-0016). Webhooks render only for owners
 * and admins (`canManageWebhooks`); the server enforces the same rule with 403.
 */
import type { Send } from "@kvitbit/effect-ui-jsx/runtime";
import { Format, ViewModels } from "@kvitbit/ui-port";
import * as Arr from "effect/Array";
import * as Fn from "effect/Function";
import * as Option from "effect/Option";
import { CachedReadNotice } from "../../app/cached-read-notice";
import { textOf, translator } from "../../app/i18n";
import type { PageContext } from "../../app/page";
import * as Remote from "../../app/remote";
import type { Markup } from "../../ui/html";
import {
  Banner,
  Button,
  Card,
  CardActions,
  CardTitle,
  Checkbox,
  Dialog,
  EmptyState,
  SkeletonTable,
  TextField,
} from "../../ui/kit";
import { cn, ui } from "../../ui/styles";
import { NotificationMatrix } from "./notification-matrix-view";
import { Message, type Model } from "./state";
import { deliveriesOf } from "./webhook-deliveries";
import {
  WebhookDeliveriesSection,
  WebhookExpireDialog,
  WebhookItemHeader,
  WebhookRotateDialog,
  WebhookRotationNotice,
  WebhookSecretDialog,
  WebhookTopicGroups,
} from "./webhook-shared-view";
import { OVERRIDE_CHANNELS, overrideRowsOf } from "./workspace-notifications";

type T = ReturnType<typeof translator>;

const viewOverrideCell = (
  row: ViewModels.OverrideRow,
  cell: ViewModels.OverrideCell,
  send: Send<Message>,
  t: T,
): Markup => (
  <div class="flex flex-col items-start gap-0.5">
    <Checkbox
      id={`kb-ws-notif-${row.topic}-${cell.channel}`}
      label={textOf(t, cell.label)}
      checked={cell.enabled}
      disabled={cell.locked}
      onToggle={(enabled) =>
        send(Message.ToggledOverride({ topic: row.topic, channel: cell.channel, enabled }))
      }
    />
    <span
      class={cn(ui.small, ui.muted, "pl-6.5")}
      data-source={cell.inherited ? "inherited" : "override"}
    >
      {textOf(t, cell.source)}
    </span>
    {!cell.inherited && !cell.locked && (
      <div class="pl-6.5">
        <Button
          label={t.t("workspace.notifications.reset")}
          small={true}
          variant="ghost"
          class="-ml-2.5"
          onClick={send(Message.ClickedResetOverride({ topic: row.topic, channel: cell.channel }))}
        />
      </div>
    )}
  </div>
);

const viewOverrideTables = (
  rows: ReadonlyArray<ViewModels.OverrideRow>,
  send: Send<Message>,
  t: T,
): Markup =>
  NotificationMatrix<ViewModels.OverrideRow>({
    label: t.t("workspace.notifications.title"),
    topicHeader: t.t("account.notifications.title"),
    channels: OVERRIDE_CHANNELS,
    rows,
    renderCell: (row, index) =>
      Option.match(Arr.get(row.cells, index), {
        onNone: () => "",
        onSome: (cell) => viewOverrideCell(row, cell, send, t),
      }),
    t,
  });

const viewOverrides = (
  model: Model,
  send: Send<Message>,
  t: T,
  locale: PageContext["locale"],
): Markup => {
  const prefs = model.overrides;
  const rows: ReadonlyArray<ViewModels.OverrideRow> = overrideRowsOf(model);
  let body: Markup;
  if (prefs._tag === "Failed") {
    body = (
      <Banner
        text={textOf(t, prefs.failure.text)}
        tone="error"
        action={
          <Button
            label={t.t("common.action.retry")}
            onClick={send(Message.ClickedRetry())}
            small={true}
          />
        }
      />
    );
  } else if (prefs._tag === "Loaded" || prefs._tag === "Refreshing") {
    body = viewOverrideTables(rows, send, t);
  } else {
    body = <SkeletonTable headers={[t.t("workspace.notifications.title"), "", "", ""]} rows={5} />;
  }
  return (
    <Card>
      <CardTitle title={t.t("workspace.notifications.title")} />
      <CachedReadNotice locale={locale} value={Remote.dataOf(prefs)} />
      {body}
    </Card>
  );
};

const viewDraft = (
  form: Model["webhooksForm"],
  draft: ViewModels.WebhookDraft,
  send: Send<Message>,
  t: T,
): Markup => {
  const errors = ViewModels.webhookDraftErrors(draft);
  const shown = (e: ViewModels.WebhookDraftErrors[keyof ViewModels.WebhookDraftErrors]) =>
    form.showErrors && e !== undefined ? textOf(t, e) : undefined;
  return (
    <div class={ui.stack} data-testid="webhook-draft">
      <div data-slot="form-grid" class={ui.formGridAuto}>
        <TextField
          id="kb-webhook-name"
          label={t.t("workspace.webhooks.name")}
          value={draft.name}
          error={shown(errors.name)}
          onInput={(value) => send(Message.ChangedWebhookName({ value }))}
        />
        <TextField
          id="kb-webhook-url"
          type="url"
          label={t.t("workspace.webhooks.url")}
          value={draft.url}
          error={shown(errors.url)}
          placeholder="https://"
          onInput={(value) => send(Message.ChangedWebhookUrl({ value }))}
        />
      </div>
      <WebhookTopicGroups
        prefix="kb-webhook-topic"
        selected={draft.topics}
        error={shown(errors.topics)}
        onToggle={(topic) => send(Message.ToggledWebhookDraftTopic({ topic }))}
        t={t}
      />
      <CardActions>
        <Button
          label={t.t("workspace.webhooks.create")}
          variant="primary"
          busy={form.saving}
          onClick={send(Message.ClickedCreateWebhook())}
        />
      </CardActions>
    </div>
  );
};

const viewWebhook = (
  form: Model["webhooksForm"],
  row: ViewModels.WebhookRow,
  locale: PageContext["locale"],
  send: Send<Message>,
  t: T,
): Markup => {
  const test = form.testResult;
  const busy = form.busyId !== null;
  const deliveryState = deliveriesOf({ map: form.deliveries, id: row.id });
  return (
    <li class="@container flex flex-col gap-3 py-4 first:pt-1 last:pb-1" data-webhook={row.id}>
      <WebhookItemHeader
        checkboxId={`kb-webhook-enabled-${row.id}`}
        name={row.name}
        url={row.url}
        topics={Arr.map(row.topics, (l) => textOf(t, l))}
        statusLabel={textOf(t, row.status)}
        failing={row.failing}
        enabled={row.enabled}
        disabled={false}
        onToggleEnabled={(enabled) => send(Message.ToggledWebhookEnabled({ id: row.id, enabled }))}
        t={t}
      />
      {WebhookRotationNotice({
        isRotating: row.isRotating,
        previousSecretExpiresAt: row.previousSecretExpiresAt,
        locale,
        expireAction: {
          disabled: busy,
          onExpire: send(Message.ClickedAskExpireWebhookPrevious({ id: row.id })),
        },
        t,
      })}
      {test?.id === row.id && (
        <Banner
          tone={test.result.delivered ? "info" : "error"}
          text={textOf(t, ViewModels.webhookTestText(test.result))}
        />
      )}
      <div class="flex flex-wrap items-center justify-between gap-2">
        <Button
          label={
            deliveryState.expanded
              ? t.t("workspace.webhooks.deliveries.hide")
              : t.t("workspace.webhooks.deliveries.show")
          }
          small={true}
          variant="ghost"
          class="-ml-2.5"
          onClick={send(Message.ClickedToggleWebhookDeliveries({ id: row.id }))}
        />
        <div class={ui.row}>
          <Button
            label={t.t("workspace.webhooks.test")}
            small={true}
            busy={form.busyId === row.id}
            disabled={busy || !row.enabled}
            onClick={send(Message.ClickedTestWebhook({ id: row.id }))}
          />
          <Button
            label={t.t("workspace.webhooks.rotate.action")}
            small={true}
            disabled={busy}
            onClick={send(Message.ClickedAskRotateWebhook({ id: row.id }))}
          />
          <Button
            label={t.t("workspace.webhooks.delete")}
            small={true}
            variant="danger"
            disabled={busy}
            onClick={send(Message.ClickedAskDeleteWebhook({ id: row.id }))}
          />
        </div>
      </div>
      {deliveryState.expanded && (
        <WebhookDeliveriesSection
          state={deliveryState}
          webhookEnabled={row.enabled}
          intro={t.t("workspace.webhooks.deliveries.intro")}
          locale={locale}
          onLoadMore={send(Message.ClickedLoadMoreWebhookDeliveries({ id: row.id }))}
          onRedeliver={(deliveryId) =>
            send(Message.ClickedRedeliverWebhook({ webhookId: row.id, deliveryId }))
          }
          t={t}
        />
      )}
    </li>
  );
};

const viewDeleteDialog = (name: string, send: Send<Message>, t: T): Markup => (
  <Dialog
    id="kb-webhook-delete-dialog"
    title={t.t("workspace.webhooks.deleteConfirm", { name })}
    alert={true}
    body={[]}
    actions={[
      <Button
        label={t.t("workspace.webhooks.cancel")}
        onClick={send(Message.ClickedCancelDeleteWebhook())}
      />,
      <Button
        label={t.t("workspace.webhooks.delete")}
        variant="danger"
        onClick={send(Message.ClickedConfirmDeleteWebhook())}
      />,
    ]}
    onClose={send(Message.ClickedCancelDeleteWebhook())}
  />
);

const viewWebhookList = (
  model: Model,
  locale: PageContext["locale"],
  send: Send<Message>,
  t: T,
): Markup | ReadonlyArray<Markup> => {
  const hooks = model.webhooks;
  const rows = ViewModels.webhookRows({
    webhooks: Remote.dataOf(hooks)?.webhooks ?? [],
    formatDate: (instant) => Format.formatDateTime({ locale, instant }),
  });
  if (hooks._tag === "Failed") return [];
  if (hooks._tag !== "Loaded" && hooks._tag !== "Refreshing")
    return <SkeletonTable headers={[t.t("workspace.webhooks.title")]} rows={2} />;
  if (rows.length === 0)
    return model.webhooksForm.draft === null ? (
      <EmptyState title={t.t("workspace.webhooks.empty")} />
    ) : (
      []
    );
  return (
    <ul class="m-0 flex list-none flex-col divide-y divide-outline-variant p-0">
      {Arr.map(rows, (row) => viewWebhook(model.webhooksForm, row, locale, send, t))}
    </ul>
  );
};

const viewWebhookDialogs = (model: Model, send: Send<Message>, t: T): ReadonlyArray<Markup> => {
  const form = model.webhooksForm;
  const list = Remote.dataOf(model.webhooks)?.webhooks ?? [];
  const deleting = Arr.findFirst(list, (w) => w.id === form.deletingId);
  const expiring = Arr.findFirst(list, (w) => w.id === form.expiringId);
  return [
    ...(form.secret === null
      ? []
      : [
          <WebhookSecretDialog
            id="kb-webhook-secret-dialog"
            secret={form.secret}
            copied={form.secretCopied}
            onCopy={send(Message.ClickedCopyWebhookSecret())}
            onDismiss={send(Message.ClickedDismissWebhookSecret())}
            t={t}
          />,
        ]),
    ...(form.rotatingId === null
      ? []
      : [
          <WebhookRotateDialog
            id="kb-webhook-rotate-dialog"
            graceSeconds={form.rotateGraceSeconds}
            busy={form.busyId === form.rotatingId}
            onChangeGrace={(seconds) => send(Message.ChangedRotateWebhookGrace({ seconds }))}
            onCancel={send(Message.ClickedCancelRotateWebhook())}
            onConfirm={send(Message.ClickedConfirmRotateWebhook())}
            t={t}
          />,
        ]),
    ...Option.match(expiring, {
      onNone: () => [],
      onSome: (w) => [
        <WebhookExpireDialog
          id="kb-webhook-expire-dialog"
          name={w.name}
          busy={form.busyId === w.id}
          onCancel={send(Message.ClickedCancelExpireWebhookPrevious())}
          onConfirm={send(Message.ClickedConfirmExpireWebhookPrevious())}
          t={t}
        />,
      ],
    }),
    ...Option.match(deleting, {
      onNone: () => [],
      onSome: (w) => [viewDeleteDialog(w.name, send, t)],
    }),
  ];
};

const viewWebhooks = (
  model: Model,
  locale: PageContext["locale"],
  send: Send<Message>,
  t: T,
): Markup => {
  const form = model.webhooksForm;
  return (
    <Card>
      <CardTitle
        title={t.t("workspace.webhooks.title")}
        actions={[
          <Button
            label={
              form.draft === null ? t.t("workspace.webhooks.add") : t.t("workspace.webhooks.cancel")
            }
            small={true}
            onClick={send(Message.ClickedToggleCreateWebhook())}
          />,
        ]}
      />
      {model.webhooks._tag === "Failed" && (
        <Banner
          text={textOf(t, model.webhooks.failure.text)}
          tone="error"
          action={
            <Button
              label={t.t("common.action.retry")}
              onClick={send(Message.ClickedRetry())}
              small={true}
            />
          }
        />
      )}
      {form.draft !== null && viewDraft(form, form.draft, send, t)}
      {viewWebhookList(model, locale, send, t)}
      {viewWebhookDialogs(model, send, t)}
    </Card>
  );
};

export const viewNotificationsSection: {
  (ctx: PageContext, send: Send<Message>): (model: Model) => Markup;
  (model: Model, ctx: PageContext, send: Send<Message>): Markup;
} = Fn.dual(3, (model: Model, ctx: PageContext, send: Send<Message>): Markup => {
  const t = translator(ctx.locale);
  const manage = ViewModels.canManageWebhooks(ctx.workspace?.role ?? "member");
  return (
    <div class={ui.stack}>
      {viewOverrides(model, send, t, ctx.locale)}
      {manage && viewWebhooks(model, ctx.locale, send, t)}
    </div>
  );
});
