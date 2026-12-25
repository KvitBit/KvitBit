/**
 * Account -> Notifications -> Personal Webhooks view (ADR-0016 §4).
 */
import type { Action } from "@kvitbit/effect-ui-jsx/runtime";
import { Format, ViewModels } from "@kvitbit/ui-port";
import * as Arr from "effect/Array";
import * as Option from "effect/Option";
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
  Segmented,
  SkeletonTable,
  TextField,
} from "../../ui/kit";
import { ui } from "../../ui/styles";
import { PersonalWebhooksMessage, type PersonalWebhooksState } from "./personal-webhooks";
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

type T = ReturnType<typeof translator>;
type Act = (message: PersonalWebhooksMessage) => Action;

const viewWorkspaceFilter = ({
  draft,
  ctx,
  error,
  act,
  t,
}: {
  readonly draft: ViewModels.PersonalWebhookDraft;
  readonly ctx: PageContext;
  readonly error: string | undefined;
  readonly act: Act;
  readonly t: T;
}): Markup => {
  const mode = draft.workspaceFilterIds === null ? "all" : "selected";
  const workspaces = ctx.session._tag === "SignedIn" ? ctx.session.workspaces : [];
  const selectedIds = draft.workspaceFilterIds ?? [];
  return (
    <fieldset class={ui.stack} data-testid="personal-webhook-workspaces">
      <legend class="font-semibold">{t.t("account.webhooks.workspaces.label")}</legend>
      <Segmented
        label={t.t("account.webhooks.workspaces.label")}
        selected={mode}
        sizing="auto"
        items={[
          { id: "all", label: t.t("account.webhooks.workspaces.all") },
          { id: "selected", label: t.t("account.webhooks.workspaces.selectedMode") },
        ]}
        onSelect={(id) => {
          if (id === "all") return act(PersonalWebhooksMessage.SelectedAllWorkspaces());
          if (id === "selected") return act(PersonalWebhooksMessage.SelectedCustomWorkspaces());
          return undefined;
        }}
      />
      {mode === "selected" && (
        <div class="grid grid-cols-1 gap-1.5 @lg:grid-cols-2">
          {Arr.map(workspaces, (ws) => (
            <Checkbox
              id={`kb-personal-webhook-ws-${ws.id}`}
              label={ws.name}
              checked={selectedIds.includes(ws.id)}
              onToggle={() =>
                act(PersonalWebhooksMessage.ToggledDraftWorkspace({ workspaceId: ws.id }))
              }
            />
          ))}
        </div>
      )}
      {error !== undefined && <Banner tone="error" text={error} />}
    </fieldset>
  );
};

const viewDraft = (
  state: PersonalWebhooksState,
  draft: ViewModels.PersonalWebhookDraft,
  ctx: PageContext,
  act: Act,
  t: T,
): Markup => {
  const errors = ViewModels.personalWebhookDraftErrors(draft);
  const shown = (
    e: ViewModels.PersonalWebhookDraftErrors[keyof ViewModels.PersonalWebhookDraftErrors],
  ) => (state.showErrors && e !== undefined ? textOf(t, e) : undefined);
  const submitLabel =
    state.editingId === null ? t.t("account.webhooks.create") : t.t("account.webhooks.save");
  return (
    <div class={ui.stack} data-testid="personal-webhook-draft">
      <div data-slot="form-grid" class={ui.formGridAuto}>
        <TextField
          id="kb-personal-webhook-name"
          label={t.t("workspace.webhooks.name")}
          value={draft.name}
          error={shown(errors.name)}
          onInput={(value) => act(PersonalWebhooksMessage.ChangedName({ value }))}
        />
        <TextField
          id="kb-personal-webhook-url"
          type="url"
          label={t.t("workspace.webhooks.url")}
          value={draft.url}
          error={shown(errors.url)}
          placeholder="https://"
          onInput={(value) => act(PersonalWebhooksMessage.ChangedUrl({ value }))}
        />
      </div>
      {viewWorkspaceFilter({ draft, ctx, error: shown(errors.workspaceFilterIds), act, t })}
      <WebhookTopicGroups
        prefix="kb-personal-webhook-topic"
        selected={draft.topics}
        error={shown(errors.topics)}
        onToggle={(topic) => act(PersonalWebhooksMessage.ToggledDraftTopic({ topic }))}
        t={t}
      />
      <CardActions>
        <Button
          label={submitLabel}
          variant="primary"
          busy={state.saving}
          onClick={act(PersonalWebhooksMessage.ClickedSubmitDraft())}
        />
      </CardActions>
    </div>
  );
};

const viewWebhook = (
  state: PersonalWebhooksState,
  row: ViewModels.PersonalWebhookRow,
  ctx: PageContext,
  act: Act,
  t: T,
): Markup => {
  const busy = state.busyId !== null;
  const test = state.testResult;
  const deliveryState = deliveriesOf({ map: state.deliveries, id: row.id });
  return (
    <li
      class="@container flex flex-col gap-3 py-4 first:pt-1 last:pb-1"
      data-personal-webhook={row.id}
    >
      <WebhookItemHeader
        checkboxId={`kb-personal-webhook-enabled-${row.id}`}
        name={row.name}
        scopeBadge={textOf(t, row.workspaceScopeLabel)}
        url={row.url}
        topics={Arr.map(row.topics, (l) => textOf(t, l))}
        statusLabel={textOf(t, row.status)}
        failing={row.failing}
        enabled={row.enabled}
        disabled={busy}
        onToggleEnabled={(enabled) =>
          act(PersonalWebhooksMessage.ToggledEnabled({ id: row.id, enabled }))
        }
        t={t}
      />
      {WebhookRotationNotice({
        isRotating: row.isRotating,
        previousSecretExpiresAt: row.previousSecretExpiresAt,
        locale: ctx.locale,
        expireAction: {
          disabled: busy,
          onExpire: act(PersonalWebhooksMessage.ClickedAskExpirePrevious({ id: row.id })),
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
          onClick={act(PersonalWebhooksMessage.ClickedToggleDeliveries({ id: row.id }))}
        />
        <div class={ui.row}>
          <Button
            label={t.t("account.webhooks.edit")}
            small={true}
            variant="ghost"
            disabled={busy}
            onClick={act(PersonalWebhooksMessage.ClickedStartEdit({ id: row.id }))}
          />
          <Button
            label={t.t("workspace.webhooks.test")}
            small={true}
            busy={state.busyId === row.id}
            disabled={busy || !row.enabled}
            onClick={act(PersonalWebhooksMessage.ClickedTest({ id: row.id }))}
          />
          <Button
            label={t.t("workspace.webhooks.rotate.action")}
            small={true}
            disabled={busy}
            onClick={act(PersonalWebhooksMessage.ClickedAskRotate({ id: row.id }))}
          />
          <Button
            label={t.t("workspace.webhooks.delete")}
            small={true}
            variant="danger"
            disabled={busy}
            onClick={act(PersonalWebhooksMessage.ClickedAskDelete({ id: row.id }))}
          />
        </div>
      </div>
      {deliveryState.expanded && (
        <WebhookDeliveriesSection
          state={deliveryState}
          webhookEnabled={row.enabled}
          intro={t.t("account.webhooks.deliveries.intro")}
          locale={ctx.locale}
          onLoadMore={act(PersonalWebhooksMessage.ClickedLoadMoreDeliveries({ id: row.id }))}
          onRedeliver={(deliveryId) =>
            act(PersonalWebhooksMessage.ClickedRedeliver({ webhookId: row.id, deliveryId }))
          }
          t={t}
        />
      )}
    </li>
  );
};

const viewList = (
  state: PersonalWebhooksState,
  ctx: PageContext,
  act: Act,
  t: T,
): Markup | ReadonlyArray<Markup> => {
  const list = state.list;
  const rows = ViewModels.personalWebhookRows({
    webhooks: Remote.dataOf(list)?.webhooks ?? [],
    formatDate: (instant) => Format.formatDateTime({ locale: ctx.locale, instant }),
  });
  if (list._tag === "Failed") return [];
  if (list._tag !== "Loaded" && list._tag !== "Refreshing") {
    return <SkeletonTable headers={[t.t("account.webhooks.title")]} rows={2} />;
  }
  if (rows.length === 0)
    return state.draft === null ? <EmptyState title={t.t("account.webhooks.empty")} /> : [];
  return (
    <ul class="m-0 flex list-none flex-col divide-y divide-outline-variant p-0">
      {Arr.map(rows, (row) => viewWebhook(state, row, ctx, act, t))}
    </ul>
  );
};

const viewDialogs = (state: PersonalWebhooksState, act: Act, t: T): ReadonlyArray<Markup> => {
  const list = Remote.dataOf(state.list)?.webhooks ?? [];
  const deleting = Arr.findFirst(list, (w) => w.id === state.deletingId);
  const expiring = Arr.findFirst(list, (w) => w.id === state.expiringId);
  return [
    ...(state.secret === null
      ? []
      : [
          <WebhookSecretDialog
            id="kb-personal-webhook-secret-dialog"
            secret={state.secret}
            copied={state.secretCopied}
            onCopy={act(PersonalWebhooksMessage.ClickedCopySecret())}
            onDismiss={act(PersonalWebhooksMessage.ClickedDismissSecret())}
            t={t}
          />,
        ]),
    ...(state.rotatingId === null
      ? []
      : [
          <WebhookRotateDialog
            id="kb-personal-webhook-rotate-dialog"
            graceSeconds={state.rotateGraceSeconds}
            busy={state.busyId === state.rotatingId}
            onChangeGrace={(seconds) =>
              act(PersonalWebhooksMessage.ChangedRotateGrace({ seconds }))
            }
            onCancel={act(PersonalWebhooksMessage.ClickedCancelRotate())}
            onConfirm={act(PersonalWebhooksMessage.ClickedConfirmRotate())}
            t={t}
          />,
        ]),
    ...Option.match(expiring, {
      onNone: () => [],
      onSome: (w) => [
        <WebhookExpireDialog
          id="kb-personal-webhook-expire-dialog"
          name={w.name}
          busy={state.busyId === w.id}
          onCancel={act(PersonalWebhooksMessage.ClickedCancelExpirePrevious())}
          onConfirm={act(PersonalWebhooksMessage.ClickedConfirmExpirePrevious())}
          t={t}
        />,
      ],
    }),
    ...Option.match(deleting, {
      onNone: () => [],
      onSome: (w) => [
        <Dialog
          id="kb-personal-webhook-delete-dialog"
          title={t.t("account.webhooks.deleteConfirm", { name: w.name })}
          alert={true}
          body={[]}
          actions={[
            <Button
              label={t.t("workspace.webhooks.cancel")}
              onClick={act(PersonalWebhooksMessage.ClickedCancelDelete())}
            />,
            <Button
              label={t.t("workspace.webhooks.delete")}
              variant="danger"
              onClick={act(PersonalWebhooksMessage.ClickedConfirmDelete())}
            />,
          ]}
          onClose={act(PersonalWebhooksMessage.ClickedCancelDelete())}
        />,
      ],
    }),
  ];
};

export const PersonalWebhooksSection = ({
  state,
  ctx,
  act,
}: {
  readonly state: PersonalWebhooksState;
  readonly ctx: PageContext;
  readonly act: Act;
}): Markup => {
  const t = translator(ctx.locale);
  return (
    <Card>
      <CardTitle
        title={t.t("account.webhooks.title")}
        actions={[
          <Button
            label={
              state.draft === null ? t.t("account.webhooks.add") : t.t("workspace.webhooks.cancel")
            }
            small={true}
            onClick={act(PersonalWebhooksMessage.ClickedToggleCreate())}
          />,
        ]}
      />
      <p class={ui.muted}>{t.t("account.webhooks.intro")}</p>
      {state.actionFailure !== null && (
        <Banner tone="error" text={textOf(t, state.actionFailure.text)} />
      )}
      {state.list._tag === "Failed" && (
        <Banner
          tone="error"
          text={textOf(t, state.list.failure.text)}
          action={
            <Button
              label={t.t("common.action.retry")}
              small={true}
              onClick={act(PersonalWebhooksMessage.ClickedRetry())}
            />
          }
        />
      )}
      {state.draft !== null && viewDraft(state, state.draft, ctx, act, t)}
      {viewList(state, ctx, act, t)}
      {viewDialogs(state, act, t)}
    </Card>
  );
};
