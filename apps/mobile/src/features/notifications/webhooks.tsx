/** Workspace webhooks (ADR-0011, ADR-0016); the panel renders only for owners and admins. */
import type { WorkspaceId } from "@kvitbit/domain/contract";
import { describeError, inWorkspace } from "@kvitbit/ui-port/api";
import { formatDateTime } from "@kvitbit/ui-port/format";
import { CachedCollection, type OnlineClient } from "@kvitbit/ui-port/local";
import {
  toggleDraftTopic,
  type WebhookDraft,
  type WebhookRow,
  webhookDraftErrors,
  webhookRows,
  webhookTestText,
} from "@kvitbit/ui-port/view-models";
import * as Arr from "effect/Array";
import History from "lucide-react-native/icons/history";
import KeyRound from "lucide-react-native/icons/key-round";
import Plus from "lucide-react-native/icons/plus";
import Trash2 from "lucide-react-native/icons/trash";
import { useMemo } from "react";
import { View } from "react-native";
import { useI18n } from "../../i18n/i18n-provider";
import { useRemote } from "../../runtime/api-runtime";
import {
  Banner,
  Button,
  Card,
  EmptyState,
  ListSkeleton,
  RemoteView,
  Section,
  SwitchRow,
  Text,
  TextField,
  useOverlay,
} from "../../ui";
import { forkFeatureEffect } from "../shared/ui-effect";
import { useWebhooks, type Webhooks } from "./use-webhooks";
import {
  confirmExpirePreviousSecret,
  confirmWebhookDelete,
  copyWebhookSecret,
} from "./webhook-intents";
import {
  RotateSecretCard,
  RotationStatus,
  SecretCard,
  TopicSwitchGroups,
  WebhookDeliveryLog,
} from "./webhook-shared-views";

export type WebhooksViewProps = Omit<Webhooks, "webhooks" | "remove" | "expirePreviousSecret"> & {
  readonly rows: ReadonlyArray<WebhookRow>;
  readonly onCopySecret: (secret: string) => void;
  readonly onDelete: (row: WebhookRow) => void;
  readonly onExpirePrevious: (row: WebhookRow) => void;
};

function DraftForm(props: {
  readonly draft: WebhookDraft;
  readonly busy: boolean;
  readonly onEdit: (draft: WebhookDraft) => void;
  readonly onCreate: () => void;
  readonly onCancel: () => void;
}) {
  const { t, text } = useI18n();
  const { draft } = props;
  const errors = webhookDraftErrors(draft);
  const show = (e: (typeof errors)["name"]) => (e === undefined ? null : text(e));
  return (
    <Card className="gap-2">
      <TextField
        label={t("workspace.webhooks.name")}
        value={draft.name}
        error={draft.name === "" ? null : show(errors.name)}
        onChangeText={(name) => props.onEdit({ ...draft, name })}
      />
      <TextField
        label={t("workspace.webhooks.url")}
        value={draft.url}
        keyboardType="url"
        autoCapitalize="none"
        autoCorrect={false}
        error={draft.url === "" ? null : show(errors.url)}
        onChangeText={(url) => props.onEdit({ ...draft, url })}
      />
      <Text variant="labelMedium" color="onSurfaceVariant">
        {t("workspace.webhooks.topics")}
      </Text>
      <TopicSwitchGroups
        selected={draft.topics}
        onToggle={(topic) => props.onEdit(toggleDraftTopic({ draft, topic }))}
      />
      {errors.topics !== undefined && <Banner tone="error" text={text(errors.topics)} />}
      <View className="flex-row gap-2">
        <Button
          testID="webhook-create"
          label={t("workspace.webhooks.create")}
          busy={props.busy}
          disabled={
            errors.name !== undefined || errors.url !== undefined || errors.topics !== undefined
          }
          onPress={props.onCreate}
        />
        <Button kind="text" label={t("workspace.webhooks.cancel")} onPress={props.onCancel} />
      </View>
    </Card>
  );
}

function WebhookItem(props: WebhooksViewProps & { readonly row: WebhookRow }) {
  const { t, text } = useI18n();
  const { row } = props;
  const blocked = props.busy !== null;
  const deliveriesOpen = props.deliveries.openId === row.id;
  return (
    <View testID={`webhook-${row.id}`}>
      <Card className="gap-3">
        <View className="gap-1">
          <Text variant="row">{row.name}</Text>
          <Text variant="bodySmall" color="onSurfaceVariant" selectable>
            {row.url}
          </Text>
          {row.topics.length > 0 && (
            <Text variant="bodySmall" color="onSurfaceVariant">
              {Arr.join(Arr.map(row.topics, text), ", ")}
            </Text>
          )}
          <Text variant="bodySmall" color={row.failing ? "error" : "onSurfaceVariant"}>
            {text(row.status)}
          </Text>
        </View>
        <RotationStatus
          previousSecretExpiresAt={row.previousSecretExpiresAt}
          isRotating={row.isRotating}
          busy={blocked}
          onExpire={() => props.onExpirePrevious(row)}
        />
        <SwitchRow
          label={t("workspace.webhooks.enabled")}
          value={row.enabled}
          disabled={blocked}
          onChange={(enabled) => props.setEnabled(row.id, enabled)}
        />
        {props.notice?.id === row.id && (
          <Banner
            tone={props.notice.delivered ? "info" : "error"}
            text={text(webhookTestText(props.notice))}
          />
        )}
        <View className="flex-row flex-wrap gap-2">
          <Button
            label={t("workspace.webhooks.test")}
            kind="outlined"
            busy={props.busy === row.id}
            disabled={blocked}
            className="grow"
            onPress={() => props.test(row.id)}
          />
          <Button
            testID={`webhook-rotate-${row.id}`}
            label={t("workspace.webhooks.rotate.action")}
            kind="outlined"
            icon={KeyRound}
            disabled={blocked}
            className="grow"
            onPress={() => props.openRotate(row.id)}
          />
        </View>
        <View className="flex-row flex-wrap items-center justify-between gap-2 border-t border-outline-variant pt-1">
          <Button
            testID={`webhook-deliveries-${row.id}`}
            label={
              deliveriesOpen
                ? t("workspace.webhooks.deliveries.hide")
                : t("workspace.webhooks.deliveries.show")
            }
            kind="text"
            icon={History}
            className="-ml-3"
            onPress={() => props.toggleDeliveries(row.id)}
          />
          <Button
            label={t("workspace.webhooks.delete")}
            kind="text"
            icon={Trash2}
            disabled={blocked}
            className="-mr-3"
            onPress={() => props.onDelete(row)}
          />
        </View>
        {props.rotatingId === row.id && (
          <RotateSecretCard
            graceSeconds={props.rotateGraceSeconds}
            busy={props.busy === row.id}
            onSelectGrace={props.setRotateGraceSeconds}
            onConfirm={() => props.rotateSecret(row.id)}
            onCancel={props.cancelRotate}
          />
        )}
        {deliveriesOpen && (
          <WebhookDeliveryLog
            intro={t("workspace.webhooks.deliveries.intro")}
            webhookEnabled={row.enabled}
            state={props.deliveries}
            onLoadMore={props.loadMoreDeliveries}
            onRedeliver={(deliveryId) => props.redeliver(row.id, deliveryId)}
          />
        )}
      </Card>
    </View>
  );
}

export function WebhooksView(props: WebhooksViewProps) {
  const { t, text } = useI18n();
  return (
    <Section
      title={t("workspace.webhooks.title")}
      action={
        props.draft === null ? (
          <Button
            testID="webhook-add"
            kind="tonal"
            icon={Plus}
            label={t("workspace.webhooks.add")}
            onPress={props.openDraft}
          />
        ) : undefined
      }
    >
      {props.error !== null && <Banner tone="error" text={text(describeError(props.error).text)} />}
      {props.secret !== null && (
        <SecretCard
          secret={props.secret}
          onCopy={() => props.onCopySecret(props.secret ?? "")}
          onDone={props.dismissSecret}
        />
      )}
      {props.draft !== null && (
        <DraftForm
          draft={props.draft}
          busy={props.busy === "new"}
          onEdit={props.editDraft}
          onCreate={props.create}
          onCancel={props.cancelDraft}
        />
      )}
      {props.rows.length === 0 && props.draft === null && (
        <EmptyState title={t("workspace.webhooks.empty")} />
      )}
      {Arr.map(props.rows, (row) => (
        <WebhookItem key={row.id} {...props} row={row} />
      ))}
    </Section>
  );
}

function LoadedWebhooks(props: Parameters<typeof useWebhooks>[0]) {
  const { locale, t } = useI18n();
  const overlay = useOverlay();
  const hooks = useWebhooks(props);
  return (
    <WebhooksView
      {...hooks}
      rows={webhookRows({
        webhooks: hooks.webhooks,
        formatDate: (instant) => formatDateTime({ locale, instant }),
      })}
      onCopySecret={(secret) => forkFeatureEffect(copyWebhookSecret({ overlay, t, secret }))}
      onDelete={(row) =>
        forkFeatureEffect(confirmWebhookDelete({ overlay, t, row, remove: hooks.remove }))
      }
      onExpirePrevious={(row) =>
        forkFeatureEffect(
          confirmExpirePreviousSecret({
            overlay,
            t,
            row,
            expire: hooks.expirePreviousSecret,
          }),
        )
      }
    />
  );
}

const loadWebhooks = (workspaceId: WorkspaceId) => (api: OnlineClient) =>
  api.workspaceWebhooks.listWebhooks({ params: inWorkspace(workspaceId) });

export function WebhooksPanel(props: { readonly workspaceId: WorkspaceId }) {
  const remote = useRemote({
    call: useMemo(() => loadWebhooks(props.workspaceId), [props.workspaceId]),
    workspaceId: props.workspaceId,
    collections: CachedCollection.literals,
  });
  return (
    <RemoteView
      state={remote.state}
      onRetry={remote.reload}
      loading={<ListSkeleton rows={3} showLeading={false} />}
      preserveStaleOnFailure={false}
    >
      {(value) => (
        <LoadedWebhooks
          workspaceId={props.workspaceId}
          loaded={value.webhooks}
          confirmWrite={remote.confirmWrite}
        />
      )}
    </RemoteView>
  );
}
