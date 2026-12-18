/** @jsxImportSource @kvitbit/effect-ui-jsx */
/**
 * Workspace Settings -> Notifications view (ADR-0011). Webhooks render only for owners and admins
 * (`canManageWebhooks`); the server enforces the same rule with 403.
 */
import type { Send } from "@kvitbit/effect-ui-jsx/runtime";
import { ViewModels } from "@kvitbit/ui-port";
import * as Arr from "effect/Array";
import * as Fn from "effect/Function";
import * as Option from "effect/Option";
import { CachedReadNotice } from "../../app/cached-read-notice";
import { textOf, translator } from "../../app/i18n";
import type { PageContext } from "../../app/page";
import * as Remote from "../../app/remote";
import type { Markup } from "../../ui/html";
import {
  Badge,
  Banner,
  Button,
  Card,
  CardActions,
  CardTitle,
  Checkbox,
  Dialog,
  EmptyState,
  SkeletonTable,
  Table,
  TextField,
} from "../../ui/kit";
import { cn, ui } from "../../ui/styles";
import { Message, type Model } from "./state";
import { OVERRIDE_CHANNELS, overrideRowsOf } from "./workspace-notifications";

type T = ReturnType<typeof translator>;

const viewOverrideCell = (
  row: ViewModels.OverrideRow,
  cell: ViewModels.OverrideCell,
  send: Send<Message>,
  t: T,
): Markup => (
  <div class={ui.stack}>
    <Checkbox
      id={`kb-ws-notif-${row.topic}-${cell.channel}`}
      label={textOf(t, cell.label)}
      checked={cell.enabled}
      disabled={cell.locked}
      onToggle={(enabled) =>
        send(Message.ToggledOverride({ topic: row.topic, channel: cell.channel, enabled }))
      }
    />
    <span class={cn(ui.small, ui.muted)} data-source={cell.inherited ? "inherited" : "override"}>
      {textOf(t, cell.source)}
    </span>
    {!cell.inherited && !cell.locked && (
      <Button
        label={t.t("workspace.notifications.reset")}
        small={true}
        variant="ghost"
        onClick={send(Message.ClickedResetOverride({ topic: row.topic, channel: cell.channel }))}
      />
    )}
  </div>
);

const viewOverrideTable = (
  rows: ReadonlyArray<ViewModels.OverrideRow>,
  send: Send<Message>,
  t: T,
): Markup =>
  Table<ViewModels.OverrideRow>({
    caption: t.t("workspace.notifications.title"),
    rows,
    rowKey: (r) => r.topic,
    columns: [
      {
        header: t.t("account.notifications.title"),
        cell: (r) => <span>{textOf(t, r.label)}</span>,
      },
      ...Arr.map(OVERRIDE_CHANNELS, (channel, index) => ({
        header: textOf(t, ViewModels.channelLabel(channel)),
        cell: (r: ViewModels.OverrideRow) =>
          Option.match(Arr.get(r.cells, index), {
            onNone: () => "",
            onSome: (cell) => viewOverrideCell(r, cell, send, t),
          }),
      })),
    ],
  });

const viewOverrides = (
  model: Model,
  send: Send<Message>,
  t: T,
  locale: PageContext["locale"],
): Markup => {
  const prefs = model.overrides;
  const rows: ReadonlyArray<ViewModels.OverrideRow> = overrideRowsOf(model);
  const body =
    prefs._tag === "Failed" ? (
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
    ) : prefs._tag === "Loaded" || prefs._tag === "Refreshing" ? (
      viewOverrideTable(rows, send, t)
    ) : (
      <SkeletonTable headers={[t.t("workspace.notifications.title"), "", ""]} rows={5} />
    );
  return (
    <Card>
      <CardTitle title={t.t("workspace.notifications.title")} />
      <p class={ui.muted}>{t.t("workspace.notifications.intro")}</p>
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
  const topicsError = shown(errors.topics);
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
      <fieldset class={ui.stack}>
        <legend class="font-semibold">{t.t("workspace.webhooks.topics")}</legend>
        {Arr.map(ViewModels.NOTIFICATION_TOPICS, (topic) => (
          <Checkbox
            id={`kb-webhook-topic-${topic}`}
            label={textOf(t, ViewModels.topicLabel(topic))}
            checked={draft.topics.includes(topic)}
            onToggle={() => send(Message.ToggledWebhookDraftTopic({ topic }))}
          />
        ))}
        {topicsError !== undefined && <Banner tone="error" text={topicsError} />}
      </fieldset>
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
  send: Send<Message>,
  t: T,
): Markup => {
  const test = form.testResult;
  const busy = form.busyId !== null;
  return (
    <li class={cn(ui.stack, "py-3")} data-webhook={row.id}>
      <span class="font-semibold">{row.name}</span>
      <span class={cn(ui.small, ui.muted, "break-all")}>{row.url}</span>
      <span class={cn(ui.small, ui.muted)}>
        {Arr.join(
          Arr.map(row.topics, (l) => textOf(t, l)),
          ", ",
        )}
      </span>
      <Badge label={textOf(t, row.status)} tone={row.failing ? "error" : "neutral"} />
      {test?.id === row.id && (
        <Banner
          tone={test.result.delivered ? "info" : "error"}
          text={textOf(t, ViewModels.webhookTestText(test.result))}
        />
      )}
      <Checkbox
        id={`kb-webhook-enabled-${row.id}`}
        label={t.t("workspace.webhooks.enabled")}
        checked={row.enabled}
        disabled={busy}
        onToggle={(enabled) => send(Message.ToggledWebhookEnabled({ id: row.id, enabled }))}
      />
      <CardActions>
        <Button
          label={t.t("workspace.webhooks.test")}
          small={true}
          busy={form.busyId === row.id}
          disabled={busy || !row.enabled}
          onClick={send(Message.ClickedTestWebhook({ id: row.id }))}
        />
        <Button
          label={t.t("workspace.webhooks.delete")}
          small={true}
          variant="danger"
          disabled={busy}
          onClick={send(Message.ClickedAskDeleteWebhook({ id: row.id }))}
        />
      </CardActions>
    </li>
  );
};

const viewSecretDialog = (secret: string, send: Send<Message>, t: T): Markup => (
  <Dialog
    id="kb-webhook-secret-dialog"
    title={t.t("workspace.webhooks.secret.title")}
    body={[
      <Banner tone="info" text={t.t("workspace.webhooks.secret.warning")} />,
      <div
        class="select-all break-all rounded-panel border border-outline bg-surface-container-low p-3 font-mono text-xs"
        data-testid="webhook-secret"
        data-feedback-private=""
      >
        {secret}
      </div>,
    ]}
    actions={[
      <Button
        label={t.t("workspace.webhooks.secret.copy")}
        onClick={send(Message.ClickedCopyWebhookSecret())}
      />,
      <Button
        label={t.t("workspace.webhooks.secret.done")}
        variant="primary"
        onClick={send(Message.ClickedDismissWebhookSecret())}
      />,
    ]}
    onClose={send(Message.ClickedDismissWebhookSecret())}
  />
);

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
  send: Send<Message>,
  t: T,
): Markup | ReadonlyArray<Markup> => {
  const hooks = model.webhooks;
  const rows = ViewModels.webhookRows(Remote.dataOf(hooks)?.webhooks ?? []);
  if (hooks._tag === "Failed") return [];
  if (hooks._tag !== "Loaded" && hooks._tag !== "Refreshing")
    return <SkeletonTable headers={[t.t("workspace.webhooks.title")]} rows={2} />;
  if (rows.length === 0) return <EmptyState title={t.t("workspace.webhooks.empty")} />;
  return (
    <ul class={ui.stack}>
      {Arr.map(rows, (row) => viewWebhook(model.webhooksForm, row, send, t))}
    </ul>
  );
};

const viewWebhooks = (model: Model, send: Send<Message>, t: T): Markup => {
  const form = model.webhooksForm;
  const deleting = Arr.findFirst(
    Remote.dataOf(model.webhooks)?.webhooks ?? [],
    (w) => w.id === form.deletingId,
  );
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
      <p class={ui.muted}>{t.t("workspace.webhooks.intro")}</p>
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
      {viewWebhookList(model, send, t)}
      {form.secret !== null && viewSecretDialog(form.secret, send, t)}
      {Option.match(deleting, {
        onNone: () => [],
        onSome: (w) => [viewDeleteDialog(w.name, send, t)],
      })}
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
      {manage && viewWebhooks(model, send, t)}
    </div>
  );
});
