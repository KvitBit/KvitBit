import type { WorkspaceId } from "@kvitbit/domain/contract";
import { describeError } from "@kvitbit/ui-port/api";
import {
  type Intent,
  isTemplateConflict,
  type LocalStoreShape,
  OutboxReducer,
  type OutboxScope,
  type TemplateConflict,
  TemplateConflicts,
} from "@kvitbit/ui-port/local";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import { useCallback } from "react";
import { View } from "react-native";
import { type I18n, useI18n } from "../../i18n/i18n-provider";
import { useApi, useManualStoreRemote, useStoreRemote } from "../../runtime/api-runtime";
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
    (store: LocalStoreShape) => TemplateConflicts.read(store, workspaceId),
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
  const { t, text } = useI18n();
  const api = useApi();
  const overlay = useOverlay();
  const label = pendingLabel(intent, t);
  const status = pendingStatus(intent, t);
  const settle = (retry: boolean) =>
    forkFeatureEffect(
      Effect.gen(function* () {
        const result = yield* Effect.promise(() =>
          api.store((store) =>
            retry
              ? store.resolve(scope, intent.id, comparison?.revision ?? null)
              : store.discard(scope, intent.id),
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

export function PendingWrites({ workspaceId }: { readonly workspaceId?: WorkspaceId }) {
  const read = useCallback(
    (store: LocalStoreShape) =>
      store.outbox(
        workspaceId === undefined ? { _tag: "Account" } : { _tag: "Workspace", workspaceId },
      ),
    [workspaceId],
  );
  const { state } = useStoreRemote(read);
  if (state._tag !== "Ready") return null;
  const scope: OutboxScope =
    workspaceId === undefined ? { _tag: "Account" } : { _tag: "Workspace", workspaceId };
  const rows = Arr.filter(state.value, (row) =>
    scope._tag === "Account"
      ? row.kind === "notifications.markRead"
      : row.scope._tag === "Workspace" &&
        row.scope.workspaceId === workspaceId &&
        Str.startsWith(row.kind, "templates."),
  );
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

function pendingLabel(intent: Intent, t: I18n["t"]) {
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
