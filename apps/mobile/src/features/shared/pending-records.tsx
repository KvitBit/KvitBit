import { WorkspaceId } from "@kvitbit/domain/contract";
import { describeError } from "@kvitbit/ui-port/api";
import type { Intent } from "@kvitbit/ui-port/local";
import * as Effect from "effect/Effect";
import { View } from "react-native";
import { useI18n } from "../../i18n/i18n-provider";
import { useApi } from "../../runtime/api-runtime";
import { requestIntentReconciliationCopy } from "../../runtime/request-intent";
import { Button, Card, ListRow, useOverlay } from "../../ui";
import { runFeatureEffect } from "../ui-effect";
import type { PendingRecord } from "./use-pending-records";

export function PendingRow({
  title,
  subtitle,
  onOpen,
  children,
}: {
  readonly title: string;
  readonly subtitle: string;
  readonly onOpen?: (() => void) | undefined;
  readonly children?: React.ReactNode;
}) {
  return (
    <Card>
      <ListRow
        title={title}
        subtitle={subtitle}
        {...(onOpen !== undefined ? { onPress: onOpen } : {})}
      />
      {children}
    </Card>
  );
}

function useResolution(head: Intent) {
  const api = useApi();
  const overlay = useOverlay();
  const { t, text } = useI18n();
  return (discard: boolean) =>
    runFeatureEffect(
      Effect.gen(function* () {
        if (
          discard &&
          !(yield* Effect.promise(() =>
            overlay.confirm({
              title: t("common.action.discard"),
              body: t("common.state.unsaved"),
              confirmLabel: t("common.action.discard"),
              cancelLabel: t("common.action.cancel"),
              destructive: true,
            }),
          ))
        )
          return;
        if (head.scope._tag !== "Workspace") return;
        const scope = {
          _tag: "Workspace",
          workspaceId: WorkspaceId.make(head.scope.workspaceId),
        } as const;
        const result = yield* Effect.promise(() =>
          api.store((store) =>
            discard ? store.discard(scope, head.id) : store.resolve(scope, head.id, null),
          ),
        );
        if (result._tag === "Err") overlay.toast(text(describeError(result.error).text));
      }),
    );
}

export function PendingRecordRow({
  record,
  title,
  onOpen,
}: {
  readonly record: PendingRecord;
  readonly title: string;
  readonly onOpen?: (() => void) | undefined;
}) {
  const { t, local } = useI18n();
  const resolve = useResolution(record.head);
  const state = record.head.state._tag;
  const labels = {
    Stale: t("common.state.updatedElsewhere"),
    Blocked: t("common.state.saveFailed"),
    Unconfirmed: local(requestIntentReconciliationCopy),
    NeedsSignIn: t("common.action.signIn"),
    InFlight: t("common.state.sending"),
    Queued: t("common.state.waitingToSync"),
    Backoff: t("common.state.waitingToSync"),
  };
  return (
    <PendingRow title={title} subtitle={labels[state]} onOpen={onOpen}>
      <View className="flex-row flex-wrap gap-2">
        {onOpen !== undefined && (
          <Button kind="text" label={t("common.action.edit")} onPress={onOpen} />
        )}
        {state === "Blocked" && (
          <Button kind="text" label={t("common.action.retry")} onPress={() => resolve(false)} />
        )}
        {state !== "InFlight" && (
          <Button kind="text" label={t("common.action.discard")} onPress={() => resolve(true)} />
        )}
      </View>
    </PendingRow>
  );
}
