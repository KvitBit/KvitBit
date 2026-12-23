/**
 * Shared pure view helpers for Workspace and Personal webhooks (ADR-0016): grouped topic picker,
 * secret dialog, secret-rotation dialog, expire-previous confirmation dialog, and delivery log.
 */
import type { AlertTopic, WebhookDeliveryId } from "@kvitbit/domain/contract";
import type { Action } from "@kvitbit/effect-ui-jsx/runtime";
import { Format, ViewModels } from "@kvitbit/ui-port";
import * as Arr from "effect/Array";
import * as Option from "effect/Option";
import { textOf, type translator } from "../../app/i18n";
import type { Locale } from "../../app/prefs";
import type { Markup } from "../../ui/html";
import { Icon } from "../../ui/icons";
import {
  Badge,
  type BadgeTone,
  Banner,
  Button,
  Checkbox,
  Dialog,
  EmptyState,
  SelectField,
  SkeletonTable,
} from "../../ui/kit";
import { cn, ui } from "../../ui/styles";
import type { WebhookDeliveriesState } from "./webhook-deliveries";

type T = ReturnType<typeof translator>;

const DELIVERY_BADGE_TONE: Readonly<Record<ViewModels.WebhookDeliveryTone, BadgeTone>> = {
  success: "paid",
  danger: "error",
  warning: "overdue",
};

const renderTopicGroup = ({
  prefix,
  heading,
  topics,
  selected,
  onToggle,
  t,
}: {
  readonly prefix: string;
  readonly heading: string;
  readonly topics: ReadonlyArray<AlertTopic>;
  readonly selected: ReadonlyArray<AlertTopic>;
  readonly onToggle: (topic: AlertTopic) => Action;
  readonly t: T;
}): Markup => (
  <div class="flex flex-col gap-1.5">
    <span class={cn(ui.small, "font-medium text-on-surface-variant")}>{heading}</span>
    <div class="grid grid-cols-1 gap-1.5 @lg:grid-cols-2">
      {Arr.map(topics, (topic) => (
        <Checkbox
          id={`${prefix}-${topic}`}
          label={textOf(t, ViewModels.topicLabel(topic))}
          checked={selected.includes(topic)}
          onToggle={() => onToggle(topic)}
        />
      ))}
    </div>
  </div>
);

export const WebhookTopicGroups = ({
  prefix,
  selected,
  error,
  onToggle,
  t,
}: {
  readonly prefix: string;
  readonly selected: ReadonlyArray<AlertTopic>;
  readonly error: string | undefined;
  readonly onToggle: (topic: AlertTopic) => Action;
  readonly t: T;
}): Markup => (
  <fieldset class="flex flex-col gap-5">
    <legend class="mb-2 font-semibold">{t.t("workspace.webhooks.topics")}</legend>
    {renderTopicGroup({
      prefix,
      heading: t.t("account.notifications.group.operational"),
      topics: ViewModels.OPERATIONAL_ALERT_TOPICS,
      selected,
      onToggle,
      t,
    })}
    {renderTopicGroup({
      prefix,
      heading: t.t("account.notifications.group.business"),
      topics: ViewModels.BUSINESS_ALERT_TOPICS,
      selected,
      onToggle,
      t,
    })}
    {error !== undefined && <Banner tone="error" text={error} />}
  </fieldset>
);

export const WebhookItemHeader = ({
  checkboxId,
  name,
  scopeBadge,
  url,
  topics,
  statusLabel,
  failing,
  enabled,
  disabled,
  onToggleEnabled,
  t,
}: {
  readonly checkboxId: string;
  readonly name: string;
  readonly scopeBadge?: string | undefined;
  readonly url: string;
  readonly topics: ReadonlyArray<string>;
  readonly statusLabel: string;
  readonly failing: boolean;
  readonly enabled: boolean;
  readonly disabled: boolean;
  readonly onToggleEnabled: (enabled: boolean) => Action;
  readonly t: T;
}): Markup => (
  <div class="flex flex-col gap-2 @xl:flex-row @xl:items-start @xl:justify-between @xl:gap-4">
    <div class="flex min-w-0 flex-col gap-1">
      <div class={ui.row}>
        <span class="font-semibold">{name}</span>
        {scopeBadge !== undefined && <Badge label={scopeBadge} tone="outline" />}
        <Badge label={statusLabel} tone={failing ? "error" : "neutral"} />
      </div>
      <span class={cn(ui.small, ui.muted, ui.mono, "break-all")}>{url}</span>
      <span class={cn(ui.small, ui.muted)}>{Arr.join(topics, ", ")}</span>
    </div>
    <div class="flex shrink-0 items-center @xl:h-5">
      <Checkbox
        id={checkboxId}
        label={t.t("workspace.webhooks.enabled")}
        checked={enabled}
        disabled={disabled}
        onToggle={onToggleEnabled}
      />
    </div>
  </div>
);

export const WebhookRotationNotice = ({
  isRotating,
  previousSecretExpiresAt,
  locale,
  expireAction,
  t,
}: {
  readonly isRotating: boolean;
  readonly previousSecretExpiresAt: string | null;
  readonly locale: Locale;
  readonly expireAction?: { readonly disabled: boolean; readonly onExpire: Action } | undefined;
  readonly t: T;
}): ReadonlyArray<Markup> => {
  if (!isRotating || previousSecretExpiresAt === null) return [];
  const formatted = Format.formatDateTime({ locale, instant: previousSecretExpiresAt });
  const notice = ViewModels.webhookRotationLabel({ previousSecretExpiresAt: formatted });
  return [
    <div
      class="flex flex-col items-start gap-2 rounded-control border border-outline-variant bg-surface-container-low px-3 py-2 @xl:flex-row @xl:items-center @xl:justify-between"
      data-testid="webhook-rotation-status"
    >
      <div class={cn(ui.row, "min-w-0")}>
        <Badge label={t.t("workspace.webhooks.rotation.badge")} tone="proforma" />
        {Option.match(notice, {
          onNone: () => "",
          onSome: (label) => <span class={cn(ui.small, ui.muted)}>{textOf(t, label)}</span>,
        })}
      </div>
      {expireAction !== undefined && (
        <Button
          label={t.t("workspace.webhooks.rotation.expirePrevious")}
          small={true}
          variant="ghost"
          class="shrink-0"
          disabled={expireAction.disabled}
          onClick={expireAction.onExpire}
        />
      )}
    </div>,
  ];
};

export const WebhookSecretDialog = ({
  id,
  secret,
  copied,
  onCopy,
  onDismiss,
  t,
}: {
  readonly id: string;
  readonly secret: string;
  readonly copied?: boolean | undefined;
  readonly onCopy: Action;
  readonly onDismiss: Action;
  readonly t: T;
}): Markup => (
  <Dialog
    id={id}
    title={t.t("workspace.webhooks.secret.title")}
    body={[
      <Banner tone="info" text={t.t("workspace.webhooks.secret.warning")} />,
      <div class="flex items-center justify-between gap-3 rounded-panel border border-outline bg-surface-container-low p-3">
        <span
          class="min-w-0 flex-1 select-all break-all font-mono text-xs"
          data-testid="webhook-secret"
          data-feedback-private=""
        >
          {secret}
        </span>
        {copied === true && (
          <span
            class="inline-flex shrink-0 items-center text-paid"
            role="status"
            aria-label={t.t("workspace.webhooks.secret.copied")}
            data-testid="webhook-secret-copied"
          >
            <Icon name="check" size={16} />
          </span>
        )}
      </div>,
    ]}
    actions={[
      <Button label={t.t("workspace.webhooks.secret.copy")} onClick={onCopy} />,
      <Button
        label={t.t("workspace.webhooks.secret.done")}
        variant="primary"
        onClick={onDismiss}
      />,
    ]}
    onClose={onDismiss}
  />
);

export const WebhookRotateDialog = ({
  id,
  graceSeconds,
  busy,
  onChangeGrace,
  onCancel,
  onConfirm,
  t,
}: {
  readonly id: string;
  readonly graceSeconds: number;
  readonly busy: boolean;
  readonly onChangeGrace: (seconds: number) => Action | undefined;
  readonly onCancel: Action;
  readonly onConfirm: Action;
  readonly t: T;
}): Markup => (
  <Dialog
    id={id}
    title={t.t("workspace.webhooks.rotate.title")}
    body={[
      <p class={ui.muted}>{t.t("workspace.webhooks.rotate.intro")}</p>,
      <SelectField
        id={`${id}-grace`}
        label={t.t("workspace.webhooks.rotate.gracePeriod")}
        value={String(graceSeconds)}
        options={Arr.map(ViewModels.WEBHOOK_ROTATE_GRACE_PRESETS, (preset) => ({
          value: String(preset.seconds),
          label: textOf(t, preset.label),
        }))}
        onChange={(value) => {
          const parsed = Number.parseInt(value, 10);
          return Number.isInteger(parsed) ? onChangeGrace(parsed) : undefined;
        }}
      />,
    ]}
    actions={[
      <Button label={t.t("workspace.webhooks.cancel")} disabled={busy} onClick={onCancel} />,
      <Button
        label={t.t("workspace.webhooks.rotate.confirm")}
        variant="primary"
        busy={busy}
        onClick={onConfirm}
      />,
    ]}
    onClose={onCancel}
  />
);

export const WebhookExpireDialog = ({
  id,
  name,
  busy,
  onCancel,
  onConfirm,
  t,
}: {
  readonly id: string;
  readonly name: string;
  readonly busy: boolean;
  readonly onCancel: Action;
  readonly onConfirm: Action;
  readonly t: T;
}): Markup => (
  <Dialog
    id={id}
    title={t.t("workspace.webhooks.rotation.expireConfirm", { name })}
    alert={true}
    body={[]}
    actions={[
      <Button label={t.t("workspace.webhooks.cancel")} disabled={busy} onClick={onCancel} />,
      <Button
        label={t.t("workspace.webhooks.rotation.expirePrevious")}
        variant="danger"
        busy={busy}
        onClick={onConfirm}
      />,
    ]}
    onClose={onCancel}
  />
);

const deliveryMeta = (row: ViewModels.WebhookDeliveryRow, locale: Locale, t: T): string => {
  const parts = Arr.getSomes([
    Option.fromUndefinedOr(row.httpStatusLabel).pipe(Option.map((l) => textOf(t, l))),
    Option.fromUndefinedOr(row.durationLabel).pipe(Option.map((l) => textOf(t, l))),
    Option.some(textOf(t, row.attemptLabel)),
    Option.some(Format.formatDateTime({ locale, instant: row.deliveredAt ?? row.createdAt })),
  ]);
  return Arr.join(parts, " · ");
};

const viewDeliveryRow = ({
  row,
  redeliveringId,
  locale,
  onRedeliver,
  t,
}: {
  readonly row: ViewModels.WebhookDeliveryRow;
  readonly redeliveringId: WebhookDeliveryId | null;
  readonly locale: Locale;
  readonly onRedeliver: (deliveryId: WebhookDeliveryId) => Action;
  readonly t: T;
}): Markup => (
  <li
    key={row.id}
    class="flex flex-col items-start gap-2 rounded-control border border-outline-variant bg-surface-container-low px-3 py-2.5 @lg:flex-row @lg:items-center @lg:justify-between"
    data-delivery={row.id}
  >
    <div class="flex min-w-0 flex-col gap-1">
      <div class={ui.row}>
        <span class="font-medium">{textOf(t, row.topicLabel)}</span>
        <Badge label={textOf(t, row.statusLabel)} tone={DELIVERY_BADGE_TONE[row.tone]} />
        {row.redeliveredFromId !== null && (
          <Badge label={t.t("workspace.webhooks.deliveries.redeliveredBadge")} tone="outline" />
        )}
      </div>
      <span class={cn(ui.small, ui.muted, ui.mono)}>{deliveryMeta(row, locale, t)}</span>
      {row.error !== null && <span class={cn(ui.small, "text-error")}>{row.error}</span>}
    </div>
    <Button
      label={t.t("workspace.webhooks.deliveries.redeliver")}
      small={true}
      variant="ghost"
      class="shrink-0"
      busy={redeliveringId === row.id}
      disabled={!row.canRedeliver || redeliveringId !== null}
      onClick={onRedeliver(row.id)}
    />
  </li>
);

export const WebhookDeliveriesSection = ({
  state,
  webhookEnabled,
  intro,
  locale,
  onLoadMore,
  onRedeliver,
  t,
}: {
  readonly state: WebhookDeliveriesState;
  readonly webhookEnabled: boolean;
  readonly intro: string;
  readonly locale: Locale;
  readonly onLoadMore: Action;
  readonly onRedeliver: (deliveryId: WebhookDeliveryId) => Action;
  readonly t: T;
}): Markup => {
  const rows = ViewModels.webhookDeliveryRows({ deliveries: state.items, webhookEnabled });
  let body: Markup;
  if (state.loading && rows.length === 0) {
    body = <SkeletonTable headers={[t.t("workspace.webhooks.deliveries.title")]} rows={2} />;
  } else if (rows.length === 0) {
    body = <EmptyState title={t.t("workspace.webhooks.deliveries.empty")} />;
  } else {
    body = (
      <ul class="m-0 flex list-none flex-col gap-2 p-0">
        {Arr.map(rows, (row) =>
          viewDeliveryRow({
            row,
            redeliveringId: state.redeliveringId,
            locale,
            onRedeliver,
            t,
          }),
        )}
      </ul>
    );
  }
  return (
    <div
      class="flex flex-col gap-2.5 rounded-panel border border-outline-variant bg-surface-container-lowest p-3"
      data-testid="webhook-deliveries"
    >
      <div class="flex flex-col gap-0.5">
        <strong class="text-xs font-semibold">{t.t("workspace.webhooks.deliveries.title")}</strong>
        <p class={cn(ui.small, ui.muted)}>{intro}</p>
      </div>
      {state.failure !== null && <Banner tone="error" text={textOf(t, state.failure.text)} />}
      {body}
      {state.nextCursor !== null && (
        <div class="flex justify-start">
          <Button
            label={t.t("notifications.loadMore")}
            small={true}
            variant="ghost"
            busy={state.loadingMore}
            disabled={state.loading || state.loadingMore}
            onClick={onLoadMore}
          />
        </div>
      )}
    </div>
  );
};
