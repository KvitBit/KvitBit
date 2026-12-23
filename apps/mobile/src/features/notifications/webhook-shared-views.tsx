/** Shared presentational building blocks for workspace and personal webhooks (ADR-0016). */
import type { AlertTopic, WebhookDeliveryId } from "@kvitbit/domain/contract";
import { describeError } from "@kvitbit/ui-port/api";
import { formatDateTime } from "@kvitbit/ui-port/format";
import {
  BUSINESS_ALERT_TOPICS,
  OPERATIONAL_ALERT_TOPICS,
  topicLabel,
  WEBHOOK_ROTATE_GRACE_PRESETS,
  type WebhookDeliveryRow,
  webhookDeliveryRows,
  webhookRotationLabel,
} from "@kvitbit/ui-port/view-models";
import * as Arr from "effect/Array";
import * as Option from "effect/Option";
import Copy from "lucide-react-native/icons/copy";
import RotateCw from "lucide-react-native/icons/rotate-cw";
import type { ReactNode } from "react";
import { View } from "react-native";
import { useI18n } from "../../i18n/i18n-provider";
import {
  Badge,
  Banner,
  Button,
  Card,
  cn,
  EmptyState,
  ListSkeleton,
  MetaLine,
  SegmentedChoice,
  SwitchRow,
  Text,
} from "../../ui";
import type { RedeliverNotice, WebhookDeliveriesState } from "./use-webhook-deliveries";

export function SecretCard(props: {
  readonly secret: string;
  readonly onCopy: () => void;
  readonly onDone: () => void;
}) {
  const { t } = useI18n();
  return (
    <Card className="gap-2">
      <Text variant="titleMedium">{t("workspace.webhooks.secret.title")}</Text>
      <Banner tone="warning" text={t("workspace.webhooks.secret.warning")} />
      <Text testID="webhook-secret-value" variant="row" numeric selectable>
        {props.secret}
      </Text>
      <View className="flex-row flex-wrap gap-2">
        <Button
          testID="webhook-copy-secret"
          kind="filled"
          icon={Copy}
          label={t("workspace.webhooks.secret.copy")}
          onPress={props.onCopy}
        />
        <Button kind="text" label={t("workspace.webhooks.secret.done")} onPress={props.onDone} />
      </View>
    </Card>
  );
}

export function TopicSwitchGroups(props: {
  readonly selected: ReadonlyArray<AlertTopic>;
  readonly onToggle: (topic: AlertTopic) => void;
}) {
  const { t, text } = useI18n();
  return (
    <View className="gap-4">
      <View className="gap-0.5">
        <Text variant="labelMedium" color="onSurfaceVariant">
          {t("account.notifications.group.operational")}
        </Text>
        <View>
          {Arr.map(OPERATIONAL_ALERT_TOPICS, (topic) => (
            <SwitchRow
              key={topic}
              label={text(topicLabel(topic))}
              value={props.selected.includes(topic)}
              onChange={() => props.onToggle(topic)}
            />
          ))}
        </View>
      </View>
      <View className="gap-0.5">
        <Text variant="labelMedium" color="onSurfaceVariant">
          {t("account.notifications.group.business")}
        </Text>
        <View>
          {Arr.map(BUSINESS_ALERT_TOPICS, (topic) => (
            <SwitchRow
              key={topic}
              label={text(topicLabel(topic))}
              value={props.selected.includes(topic)}
              onChange={() => props.onToggle(topic)}
            />
          ))}
        </View>
      </View>
    </View>
  );
}

export function RotationStatus(props: {
  readonly previousSecretExpiresAt: string | null;
  readonly isRotating: boolean;
  readonly busy: boolean;
  readonly onExpire: () => void;
}) {
  const { t, text, locale } = useI18n();
  if (!props.isRotating || props.previousSecretExpiresAt === null) return null;
  const formatted = formatDateTime({ locale, instant: props.previousSecretExpiresAt });
  const label = webhookRotationLabel({ previousSecretExpiresAt: formatted });
  return (
    <View className="gap-2">
      <View className="flex-row flex-wrap items-center gap-2">
        <Badge tone="warning" label={t("workspace.webhooks.rotation.badge")} />
        {Option.isSome(label) && (
          <Text variant="bodySmall" color="onSurfaceVariant">
            {text(label.value)}
          </Text>
        )}
      </View>
      <View className="flex-row">
        <Button
          testID="webhook-expire-previous"
          kind="outlined"
          label={t("workspace.webhooks.rotation.expirePrevious")}
          disabled={props.busy}
          onPress={props.onExpire}
        />
      </View>
    </View>
  );
}

export function RotateSecretCard(props: {
  readonly graceSeconds: number;
  readonly busy: boolean;
  readonly onSelectGrace: (seconds: number) => void;
  readonly onConfirm: () => void;
  readonly onCancel: () => void;
}) {
  const { t, text } = useI18n();
  const choices = Arr.map(WEBHOOK_ROTATE_GRACE_PRESETS, (preset) => ({
    value: String(preset.seconds),
    label: text(preset.label),
  }));
  const onChange = (value: string) => {
    Option.map(
      Arr.findFirst(WEBHOOK_ROTATE_GRACE_PRESETS, (p) => String(p.seconds) === value),
      (preset) => props.onSelectGrace(preset.seconds),
    );
  };
  return (
    <View className="gap-2 border-t border-outline-variant pt-3">
      <Text variant="titleSmall">{t("workspace.webhooks.rotate.title")}</Text>
      <Text variant="bodySmall" color="onSurfaceVariant">
        {t("workspace.webhooks.rotate.intro")}
      </Text>
      <SegmentedChoice
        label={t("workspace.webhooks.rotate.gracePeriod")}
        value={String(props.graceSeconds)}
        choices={choices}
        onChange={onChange}
      />
      <View className="flex-row flex-wrap gap-2">
        <Button
          testID="webhook-rotate-confirm"
          label={t("workspace.webhooks.rotate.confirm")}
          busy={props.busy}
          onPress={props.onConfirm}
        />
        <Button
          kind="text"
          label={t("workspace.webhooks.cancel")}
          disabled={props.busy}
          onPress={props.onCancel}
        />
      </View>
    </View>
  );
}

function RedeliverNoticeBanner(props: { readonly notice: RedeliverNotice }) {
  const { t } = useI18n();
  const { notice } = props;
  return (
    <Banner
      tone={notice.delivered ? "info" : "error"}
      text={
        notice.delivered
          ? t("workspace.webhooks.deliveries.redelivered")
          : t("workspace.webhooks.deliveries.redeliverFailed", { error: notice.error ?? "—" })
      }
    />
  );
}

function DeliveryRowItem(props: {
  readonly row: WebhookDeliveryRow;
  readonly isLast: boolean;
  readonly redelivering: boolean;
  readonly disabled: boolean;
  readonly onRedeliver: () => void;
}) {
  const { t, text, locale } = useI18n();
  const { row } = props;
  const metaParts = Arr.getSomes([
    Option.fromNullishOr(row.httpStatusLabel).pipe(Option.map(text)),
    Option.some(text(row.attemptLabel)),
    Option.fromNullishOr(row.durationLabel).pipe(Option.map(text)),
    Option.some(formatDateTime({ locale, instant: row.deliveredAt ?? row.createdAt })),
  ]);
  return (
    <View
      testID={`webhook-delivery-${row.id}`}
      className={cn("gap-1.5 py-2.5", !props.isLast && "border-b border-outline-variant")}
    >
      <View className="flex-row items-center justify-between gap-2">
        <Text variant="row" className="min-w-0 flex-1">
          {text(row.topicLabel)}
        </Text>
        {row.canRedeliver && (
          <Button
            testID={`webhook-redeliver-${row.id}`}
            kind="text"
            icon={RotateCw}
            label={t("workspace.webhooks.deliveries.redeliver")}
            busy={props.redelivering}
            disabled={props.disabled}
            className="-my-2 -mr-3 shrink-0"
            onPress={props.onRedeliver}
          />
        )}
      </View>
      <View className="flex-row flex-wrap items-center gap-1.5">
        <Badge tone={row.tone} label={text(row.statusLabel)} />
        {row.redeliveredFromId !== null && (
          <Badge tone="info" label={t("workspace.webhooks.deliveries.redeliveredBadge")} />
        )}
      </View>
      <MetaLine parts={metaParts} />
      {row.error !== null && (
        <Text variant="bodySmall" color="error">
          {row.error}
        </Text>
      )}
    </View>
  );
}

export function WebhookDeliveryLog<Id extends string>(props: {
  readonly intro: string;
  readonly webhookEnabled: boolean;
  readonly state: WebhookDeliveriesState<Id>;
  readonly onLoadMore: () => void;
  readonly onRedeliver: (deliveryId: WebhookDeliveryId) => void;
}) {
  const { t, text } = useI18n();
  const { state } = props;
  const rows = webhookDeliveryRows({
    deliveries: state.items,
    webhookEnabled: props.webhookEnabled,
  });
  let body: ReactNode;
  if (state.loading && rows.length === 0) {
    body = <ListSkeleton rows={2} showLeading={false} />;
  } else if (rows.length === 0) {
    body = <EmptyState title={t("workspace.webhooks.deliveries.empty")} />;
  } else {
    body = Arr.map(rows, (row, idx) => (
      <DeliveryRowItem
        key={row.id}
        row={row}
        isLast={idx === rows.length - 1 && state.nextCursor === null}
        redelivering={state.redeliveringId === row.id}
        disabled={state.redeliveringId !== null}
        onRedeliver={() => props.onRedeliver(row.id)}
      />
    ));
  }
  return (
    <View className="gap-2 border-t border-outline-variant pt-3">
      <View className="gap-0.5">
        <Text variant="titleSmall">{t("workspace.webhooks.deliveries.title")}</Text>
        <Text variant="bodySmall" color="onSurfaceVariant">
          {props.intro}
        </Text>
      </View>
      {state.error !== null && <Banner tone="error" text={text(describeError(state.error).text)} />}
      {state.notice !== null && <RedeliverNoticeBanner notice={state.notice} />}
      {body}
      {state.nextCursor !== null && (
        <Button
          testID="webhook-deliveries-load-more"
          kind="text"
          label={t("notifications.loadMore")}
          busy={state.loading}
          onPress={props.onLoadMore}
        />
      )}
    </View>
  );
}
