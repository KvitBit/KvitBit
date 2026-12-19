import type { WorkspaceId } from "@kvitbit/domain/contract";
import { describeError } from "@kvitbit/ui-port/api";
import {
  hasReviewConflict,
  type Intent,
  type IntentKind,
  isTemplateConflict,
  type LocalStoreService,
  OutboxReducer,
  type OutboxScope,
  type TemplateConflict,
  TemplateConflicts,
} from "@kvitbit/ui-port/local";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { useCallback } from "react";
import { View } from "react-native";
import { type I18n, useI18n } from "../../i18n/i18n-provider";
import { useApi, useManualStoreRemote, useStoreRemote } from "../../runtime/api-runtime";
import { requestIntentReconciliationCopy } from "../../runtime/request-intent";
import { Button, Text, useOverlay } from "../../ui";
import { forkFeatureEffect } from "../ui-effect";

const named = Schema.decodeUnknownOption(Schema.Struct({ name: Schema.String }));

interface RowProps {
  readonly intent: Intent;
  readonly scope: OutboxScope;
  readonly comparison?: TemplateConflict | undefined;
}

function ConflictRow({
  intent,
  workspaceId,
}: {
  readonly intent: Intent;
  readonly workspaceId: WorkspaceId;
}) {
  const read = useCallback(
    (store: LocalStoreService) => TemplateConflicts.read(store, workspaceId),
    [workspaceId],
  );
  const { state } = useManualStoreRemote(read);
  const comparison =
    state._tag === "Ready" ? TemplateConflicts.compare(intent, state.value) : undefined;
  return (
    <PendingRow
      intent={intent}
      scope={{ _tag: "Workspace", workspaceId }}
      comparison={comparison}
    />
  );
}

function PendingRow({ intent, scope, comparison }: RowProps) {
  const { t, text, local } = useI18n();
  const api = useApi();
  const overlay = useOverlay();
  const label = pendingLabel(intent, t);
  const status =
    intent.state._tag === "Unconfirmed"
      ? local(requestIntentReconciliationCopy)
      : pendingStatus(intent, t);
  const settle = (retry: boolean) =>
    forkFeatureEffect(
      Effect.gen(function* () {
        const result = yield* Effect.promise(() =>
          api.store((store) =>
            retry
              ? store.resolve(scope, intent.id, comparison?.revision ?? null)
              : store.discard(scope, intent.id, intent.requestKey),
          ),
        );
        if (result._tag === "Err") overlay.toast(text(describeError(result.error).text));
      }),
    );
  return (
    <View className="gap-1">
      <Text variant="bodyMedium">
        {label} · {status}
      </Text>
      {comparison !== undefined && (
        <View className="gap-1">
          <Text variant="bodyMedium">
            {t("templates.conflict.current")} · {comparison.revision}
          </Text>
          <Text>{comparison.current}</Text>
          <Text variant="bodyMedium">{t("templates.conflict.attempted")}</Text>
          <Text>{comparison.attempted ?? t("templates.schedule.detach")}</Text>
        </View>
      )}
      <View className="flex-row">
        {(intent.state._tag === "Blocked" || comparison?.canRetry === true) && (
          <Button kind="text" label={t("common.action.retry")} onPress={() => settle(true)} />
        )}
        {intent.state._tag !== "InFlight" && (
          <Button kind="text" label={t("common.action.discard")} onPress={() => settle(false)} />
        )}
      </View>
    </View>
  );
}

// Item and expense lists and the template screen already own their recovery rows.
// Inbox fallbacks expose only operation labels, including for orphaned draft edits.
const recovery = {
  "priceList.create": "records",
  "priceList.update": "records",
  "expenses.record": "records",
  "expenses.edit": "records",
  "templates.create": "templates",
  "templates.update": "templates",
  "templates.removeSchedule": "templates",
  "notifications.markRead": "account",
  "notifications.updatePreferences": "account",
  "account.updatePreferences": "account",
  "workspaceNotifications.updatePreferences": "inbox",
  "workspaceWebhooks.updateWebhook": "inbox",
  "bankMovements.updateFeed": "inbox",
  "contacts.create": "inbox",
  "contacts.update": "inbox",
  "documents.createDraft": "inbox",
  "documents.editDraft": "inbox",
  "documents.discardDraft": "inbox",
  "workspace.updateSettings": "inbox",
  "branding.updateBranding": "inbox",
} satisfies Record<IntentKind, "records" | "templates" | "account" | "inbox">;

export function PendingWrites({
  workspaceId,
  inbox = false,
}: {
  readonly workspaceId?: WorkspaceId;
  readonly inbox?: boolean;
}) {
  const read = useCallback(
    (store: LocalStoreService) =>
      store.outbox(
        workspaceId === undefined ? { _tag: "Account" } : { _tag: "Workspace", workspaceId },
      ),
    [workspaceId],
  );
  const { state } = useStoreRemote(read);
  if (state._tag !== "Ready") return null;
  const scope: OutboxScope =
    workspaceId === undefined ? { _tag: "Account" } : { _tag: "Workspace", workspaceId };
  const rows = Arr.filter(inbox ? OutboxReducer.heads(state.value) : state.value, (row) => {
    if (scope._tag === "Account") return recovery[row.kind] === "account";
    if (row.scope._tag !== "Workspace" || row.scope.workspaceId !== workspaceId) return false;
    if (!inbox) return recovery[row.kind] === "templates";
    if (hasEditReminder(row)) return false;
    return recovery[row.kind] === "inbox" && OutboxReducer.needsAttention(row);
  });
  return (
    <>
      {Arr.map(rows, (intent) =>
        scope._tag === "Workspace" && isTemplateConflict(intent) ? (
          <ConflictRow key={intent.id} workspaceId={scope.workspaceId} intent={intent} />
        ) : (
          <PendingRow key={intent.id} scope={scope} intent={intent} />
        ),
      )}
    </>
  );
}

const pendingLabels = new Map<
  IntentKind,
  | "account.appearance.title"
  | "account.notifications.title"
  | "workspace.notifications.title"
  | "workspace.webhooks.title"
  | "settings.bankMailFeed.title"
  | "settings.title"
  | "settings.branding.title"
  | "contacts.editor.title"
  | "documents.editor.titleDraft"
>([
  ["account.updatePreferences", "account.appearance.title"],
  ["notifications.updatePreferences", "account.notifications.title"],
  ["workspaceNotifications.updatePreferences", "workspace.notifications.title"],
  ["workspaceWebhooks.updateWebhook", "workspace.webhooks.title"],
  ["bankMovements.updateFeed", "settings.bankMailFeed.title"],
  ["workspace.updateSettings", "settings.title"],
  ["branding.updateBranding", "settings.branding.title"],
  ["contacts.create", "contacts.editor.title"],
  ["contacts.update", "contacts.editor.title"],
  ["documents.createDraft", "documents.editor.titleDraft"],
  ["documents.editDraft", "documents.editor.titleDraft"],
  ["documents.discardDraft", "documents.editor.titleDraft"],
]);

function pendingLabel(intent: Intent, t: I18n["t"]) {
  const mapped = pendingLabels.get(intent.kind);
  if (mapped !== undefined) return t(mapped);
  const name = named(intent.payload);
  if (Option.isSome(name)) return name.value.name;
  return intent.kind === "templates.removeSchedule"
    ? t("templates.schedule.detach")
    : t("notifications.title");
}
function pendingStatus(intent: Intent, t: I18n["t"]) {
  if (intent.state._tag === "Stale") return t("error.staleRevision.title");
  return OutboxReducer.needsAttention(intent)
    ? t("common.state.saveFailed")
    : t("common.state.waitingToSync");
}

function hasEditReminder(row: Intent) {
  return row.state._tag === "Stale" && row.target?._tag === "Server" && hasReviewConflict(row.kind);
}
