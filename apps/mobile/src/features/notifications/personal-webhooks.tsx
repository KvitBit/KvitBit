/** Account-wide personal webhooks panel (ADR-0016). */
import type { PersonalWebhookView } from "@kvitbit/api-contract";
import type { WorkspaceSummary } from "@kvitbit/domain/contract";
import { describeError } from "@kvitbit/ui-port/api";
import { formatDateTime } from "@kvitbit/ui-port/format";
import type { OnlineClient } from "@kvitbit/ui-port/local";
import {
  isPersonalWebhookDraftValid,
  type PersonalWebhookDraft,
  type PersonalWebhookRow,
  personalWebhookDraftErrors,
  personalWebhookRows,
  setPersonalDraftAllWorkspaces,
  togglePersonalDraftTopic,
  togglePersonalDraftWorkspace,
  webhookTestText,
} from "@kvitbit/ui-port/view-models";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import History from "lucide-react-native/icons/history";
import KeyRound from "lucide-react-native/icons/key-round";
import Pencil from "lucide-react-native/icons/pencil";
import Plus from "lucide-react-native/icons/plus";
import Trash2 from "lucide-react-native/icons/trash";
import { View } from "react-native";
import { useI18n } from "../../i18n/i18n-provider";
import { useRemote } from "../../runtime/api-runtime";
import {
  Badge,
  Banner,
  Button,
  Card,
  EmptyState,
  ListSkeleton,
  RemoteView,
  Section,
  SegmentedChoice,
  SwitchRow,
  Text,
  TextField,
  useOverlay,
} from "../../ui";
import { forkFeatureEffect } from "../shared/ui-effect";
import { type PersonalWebhooksController, usePersonalWebhooks } from "./use-personal-webhooks";
import {
  confirmExpirePreviousSecret,
  confirmPersonalWebhookDelete,
  copyWebhookSecret,
} from "./webhook-intents";
import {
  RotateSecretCard,
  RotationStatus,
  SecretCard,
  TopicSwitchGroups,
  WebhookDeliveryLog,
} from "./webhook-shared-views";

export type PersonalWebhooksViewProps = Omit<
  PersonalWebhooksController,
  "webhooks" | "remove" | "expirePreviousSecret" | "openEdit"
> & {
  readonly rows: ReadonlyArray<PersonalWebhookRow>;
  readonly workspaces: ReadonlyArray<WorkspaceSummary>;
  readonly onEdit: (row: PersonalWebhookRow) => void;
  readonly onCopySecret: (secret: string) => void;
  readonly onDelete: (row: PersonalWebhookRow) => void;
  readonly onExpirePrevious: (row: PersonalWebhookRow) => void;
};

function WorkspaceScopePicker(props: {
  readonly draft: PersonalWebhookDraft;
  readonly workspaces: ReadonlyArray<WorkspaceSummary>;
  readonly onEdit: (draft: PersonalWebhookDraft) => void;
}) {
  const { t } = useI18n();
  const { draft } = props;
  const mode = draft.workspaceFilterIds === null ? "all" : "selected";
  const onModeChange = (next: "all" | "selected") => {
    if (next === "all") return props.onEdit(setPersonalDraftAllWorkspaces(draft));
    if (draft.workspaceFilterIds === null) {
      props.onEdit({ ...draft, workspaceFilterIds: [] });
    }
  };
  return (
    <View className="gap-2">
      <SegmentedChoice<"all" | "selected">
        label={t("account.webhooks.workspaces.label")}
        value={mode}
        choices={[
          { value: "all", label: t("account.webhooks.workspaces.all") },
          { value: "selected", label: t("account.webhooks.workspaces.selectedMode") },
        ]}
        onChange={onModeChange}
      />
      {draft.workspaceFilterIds !== null &&
        Arr.map(props.workspaces, (ws) => (
          <SwitchRow
            key={ws.id}
            label={ws.name}
            value={draft.workspaceFilterIds?.includes(ws.id) ?? false}
            onChange={() =>
              props.onEdit(togglePersonalDraftWorkspace({ draft, workspaceId: ws.id }))
            }
          />
        ))}
    </View>
  );
}

function PersonalWebhookForm(props: {
  readonly draft: PersonalWebhookDraft;
  readonly editing: boolean;
  readonly busy: boolean;
  readonly workspaces: ReadonlyArray<WorkspaceSummary>;
  readonly onEdit: (draft: PersonalWebhookDraft) => void;
  readonly onSubmit: () => void;
  readonly onCancel: () => void;
}) {
  const { t, text } = useI18n();
  const { draft } = props;
  const errors = personalWebhookDraftErrors(draft);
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
      <WorkspaceScopePicker draft={draft} workspaces={props.workspaces} onEdit={props.onEdit} />
      {errors.workspaceFilterIds !== undefined && (
        <Banner tone="error" text={text(errors.workspaceFilterIds)} />
      )}
      <Text variant="labelMedium" color="onSurfaceVariant">
        {t("workspace.webhooks.topics")}
      </Text>
      <TopicSwitchGroups
        selected={draft.topics}
        onToggle={(topic) => props.onEdit(togglePersonalDraftTopic({ draft, topic }))}
      />
      {errors.topics !== undefined && <Banner tone="error" text={text(errors.topics)} />}
      <View className="flex-row gap-2">
        <Button
          testID={props.editing ? "personal-webhook-save" : "personal-webhook-create"}
          label={props.editing ? t("account.webhooks.save") : t("account.webhooks.create")}
          busy={props.busy}
          disabled={!isPersonalWebhookDraftValid(draft)}
          onPress={props.onSubmit}
        />
        <Button kind="text" label={t("workspace.webhooks.cancel")} onPress={props.onCancel} />
      </View>
    </Card>
  );
}

function PersonalWebhookItem(
  props: PersonalWebhooksViewProps & { readonly row: PersonalWebhookRow },
) {
  const { t, text } = useI18n();
  const { row } = props;
  const blocked = props.busy !== null;
  const deliveriesOpen = props.deliveries.openId === row.id;
  return (
    <View testID={`personal-webhook-${row.id}`}>
      <Card className="gap-3">
        <View className="gap-1">
          <View className="flex-row flex-wrap items-center gap-2">
            <Text variant="row">{row.name}</Text>
            <Badge tone="neutral" label={text(row.workspaceScopeLabel)} />
          </View>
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
            testID={`personal-webhook-edit-${row.id}`}
            label={t("account.webhooks.edit")}
            kind="outlined"
            icon={Pencil}
            disabled={blocked}
            className="grow"
            onPress={() => props.onEdit(row)}
          />
          <Button
            testID={`personal-webhook-rotate-${row.id}`}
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
            testID={`personal-webhook-deliveries-${row.id}`}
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
            intro={t("account.webhooks.deliveries.intro")}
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

export function PersonalWebhooksView(props: PersonalWebhooksViewProps) {
  const { t, text } = useI18n();
  const isEditing = props.editingId !== null;
  return (
    <Section
      title={t("account.webhooks.title")}
      action={
        props.draft === null ? (
          <Button
            testID="personal-webhook-add"
            kind="tonal"
            icon={Plus}
            label={t("account.webhooks.add")}
            onPress={props.openDraft}
          />
        ) : undefined
      }
    >
      <Text variant="bodyMedium" color="onSurfaceVariant">
        {t("account.webhooks.intro")}
      </Text>
      {props.error !== null && <Banner tone="error" text={text(describeError(props.error).text)} />}
      {props.secret !== null && (
        <SecretCard
          secret={props.secret}
          onCopy={() => props.onCopySecret(props.secret ?? "")}
          onDone={props.dismissSecret}
        />
      )}
      {props.draft !== null && (
        <PersonalWebhookForm
          draft={props.draft}
          editing={isEditing}
          busy={props.busy === (props.editingId ?? "new")}
          workspaces={props.workspaces}
          onEdit={props.editDraft}
          onSubmit={isEditing ? props.saveEdit : props.create}
          onCancel={props.cancelDraft}
        />
      )}
      {props.rows.length === 0 && props.draft === null && (
        <EmptyState title={t("account.webhooks.empty")} />
      )}
      {Arr.map(props.rows, (row) => (
        <PersonalWebhookItem key={row.id} {...props} row={row} />
      ))}
    </Section>
  );
}

function LoadedPersonalWebhooks(props: {
  readonly loaded: ReadonlyArray<PersonalWebhookView>;
  readonly workspaces: ReadonlyArray<WorkspaceSummary>;
  readonly confirmWrite?: () => void;
}) {
  const { locale, t } = useI18n();
  const overlay = useOverlay();
  const hooks = usePersonalWebhooks({
    loaded: props.loaded,
    confirmWrite: props.confirmWrite,
  });
  return (
    <PersonalWebhooksView
      {...hooks}
      rows={personalWebhookRows({
        webhooks: hooks.webhooks,
        formatDate: (instant) => formatDateTime({ locale, instant }),
      })}
      workspaces={props.workspaces}
      onEdit={(row) =>
        Option.map(
          Arr.findFirst(hooks.webhooks, (w) => w.id === row.id),
          (webhook) => hooks.openEdit(webhook),
        )
      }
      onCopySecret={(secret) => forkFeatureEffect(copyWebhookSecret({ overlay, t, secret }))}
      onDelete={(row) =>
        forkFeatureEffect(confirmPersonalWebhookDelete({ overlay, t, row, remove: hooks.remove }))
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

const loadPersonalWebhooks = (api: OnlineClient) =>
  Effect.all(
    {
      webhooks: api.notifications.listPersonalWebhooks().pipe(Effect.map((r) => r.webhooks)),
      workspaces: api.myWorkspaces.listMine().pipe(Effect.orElseSucceed(() => [])),
    },
    { concurrency: "unbounded" },
  );

export function PersonalWebhooks() {
  const remote = useRemote(loadPersonalWebhooks);
  return (
    <RemoteView
      state={remote.state}
      onRetry={remote.reload}
      loading={<ListSkeleton rows={2} showLeading={false} />}
      preserveStaleOnFailure={false}
    >
      {({ webhooks, workspaces }) => (
        <LoadedPersonalWebhooks
          loaded={webhooks}
          workspaces={workspaces}
          confirmWrite={remote.confirmWrite}
        />
      )}
    </RemoteView>
  );
}
