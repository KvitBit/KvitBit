/** Workspace webhooks (ADR-0011); the panel renders only for owners and admins. */
import type { WorkspaceId } from "@kvitbit/domain/contract";
import { describeError, inWorkspace, type KvitbitApiClient } from "@kvitbit/ui-port/api";
import {
  NOTIFICATION_TOPICS,
  toggleDraftTopic,
  topicLabel,
  type WebhookDraft,
  type WebhookRow,
  webhookDraftErrors,
  webhookRows,
  webhookTestText,
} from "@kvitbit/ui-port/view-models";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import { Copy, Plus, Trash2 } from "lucide-react-native";
import { useMemo } from "react";
import { View } from "react-native";
import { useI18n } from "../../i18n/i18n-provider";
import { useRemote } from "../../runtime/api-runtime";
import {
  Banner,
  Button,
  Card,
  EmptyState,
  RemoteView,
  Section,
  SwitchRow,
  Text,
  TextField,
  useOverlay,
} from "../../ui";
import { copyToClipboard } from "../settings/platform-helpers";
import { forkFeatureEffect } from "../ui-effect";
import { useWebhooks, type Webhooks } from "./use-webhooks";

type WebhookId = WebhookRow["id"];

export type WebhooksViewProps = Omit<Webhooks, "webhooks" | "remove"> & {
  readonly rows: ReadonlyArray<WebhookRow>;
  readonly onCopySecret: (secret: string) => void;
  readonly onDelete: (row: WebhookRow) => void;
};

function SecretCard(props: {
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
        error={draft.url === "" ? null : show(errors.url)}
        onChangeText={(url) => props.onEdit({ ...draft, url })}
      />
      <Text variant="labelMedium" color="onSurfaceVariant">
        {t("workspace.webhooks.topics")}
      </Text>
      {Arr.map(NOTIFICATION_TOPICS, (topic) => (
        <SwitchRow
          key={topic}
          label={text(topicLabel(topic))}
          value={draft.topics.includes(topic)}
          onChange={() => props.onEdit(toggleDraftTopic({ draft, topic }))}
        />
      ))}
      {errors.topics === undefined ? null : <Banner tone="error" text={text(errors.topics)} />}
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
  return (
    <View testID={`webhook-${row.id}`} className="gap-2 py-2">
      <Text variant="row">{row.name}</Text>
      <Text variant="bodySmall" color="onSurfaceVariant" selectable>
        {row.url}
      </Text>
      <Text variant="bodySmall" color={row.failing ? "error" : "onSurfaceVariant"}>
        {text(row.status)}
      </Text>
      <SwitchRow
        label={t("workspace.webhooks.enabled")}
        value={row.enabled}
        disabled={blocked}
        onChange={(enabled) => props.setEnabled(row.id, enabled)}
      />
      {props.notice?.id === row.id ? (
        <Banner
          tone={props.notice.delivered ? "info" : "error"}
          text={text(webhookTestText(props.notice))}
        />
      ) : null}
      <View className="flex-row gap-2">
        <Button
          label={t("workspace.webhooks.test")}
          kind="tonal"
          busy={props.busy === row.id}
          disabled={blocked}
          onPress={() => props.test(row.id)}
        />
        <Button
          label={t("workspace.webhooks.delete")}
          kind="danger"
          icon={Trash2}
          disabled={blocked}
          onPress={() => props.onDelete(row)}
        />
      </View>
    </View>
  );
}

export function WebhooksView(props: WebhooksViewProps) {
  const { t, text } = useI18n();
  return (
    <Section title={t("workspace.webhooks.title")}>
      <Text variant="bodyMedium" color="onSurfaceVariant">
        {t("workspace.webhooks.intro")}
      </Text>
      {props.error === null ? null : (
        <Banner tone="error" text={text(describeError(props.error).text)} />
      )}
      {props.secret === null ? null : (
        <SecretCard
          secret={props.secret}
          onCopy={() => props.onCopySecret(props.secret ?? "")}
          onDone={props.dismissSecret}
        />
      )}
      {props.draft === null ? (
        <Button
          testID="webhook-add"
          kind="tonal"
          icon={Plus}
          label={t("workspace.webhooks.add")}
          onPress={props.openDraft}
        />
      ) : (
        <DraftForm
          draft={props.draft}
          busy={props.busy === "new"}
          onEdit={props.editDraft}
          onCreate={props.create}
          onCancel={props.cancelDraft}
        />
      )}
      {props.rows.length === 0 ? <EmptyState title={t("workspace.webhooks.empty")} /> : null}
      {Arr.map(props.rows, (row) => (
        <WebhookItem key={row.id} {...props} row={row} />
      ))}
    </Section>
  );
}

function LoadedWebhooks(props: Parameters<typeof useWebhooks>[0]) {
  const { t } = useI18n();
  const overlay = useOverlay();
  const hooks = useWebhooks(props);
  const onDelete = (row: WebhookRow) =>
    forkFeatureEffect(
      Effect.gen(function* () {
        const confirmed = yield* Effect.promise(() =>
          overlay.confirm({
            title: t("workspace.webhooks.delete"),
            body: t("workspace.webhooks.deleteConfirm", { name: row.name }),
            confirmLabel: t("workspace.webhooks.delete"),
            cancelLabel: t("workspace.webhooks.cancel"),
            destructive: true,
          }),
        );
        if (confirmed) hooks.remove(row.id satisfies WebhookId);
      }),
    );
  const onCopySecret = (secret: string) =>
    forkFeatureEffect(
      copyToClipboard(secret).pipe(
        Effect.tap((copied) =>
          Effect.sync(() =>
            copied ? overlay.toast(t("workspace.webhooks.secret.copied")) : undefined,
          ),
        ),
      ),
    );
  return (
    <WebhooksView
      {...hooks}
      rows={webhookRows(hooks.webhooks)}
      onCopySecret={onCopySecret}
      onDelete={onDelete}
    />
  );
}

const loadWebhooks = (workspaceId: WorkspaceId) => (api: KvitbitApiClient) =>
  api.workspaceNotifications.listWebhooks({ params: inWorkspace(workspaceId) });

export function WebhooksPanel(props: { readonly workspaceId: WorkspaceId }) {
  const remote = useRemote(useMemo(() => loadWebhooks(props.workspaceId), [props.workspaceId]));
  return (
    <RemoteView state={remote.state} onRetry={remote.reload}>
      {(value) => <LoadedWebhooks workspaceId={props.workspaceId} loaded={value.webhooks} />}
    </RemoteView>
  );
}
