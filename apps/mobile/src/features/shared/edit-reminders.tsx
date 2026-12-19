import {
  ContactId,
  DocumentId,
  type WorkspaceId,
  type WorkspaceSummary,
} from "@kvitbit/domain/contract";
import { describeError } from "@kvitbit/ui-port/api";
import { EditConflicts, type LocalStoreService } from "@kvitbit/ui-port/local";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { useCallback, useContext, useEffect, useRef } from "react";
import { View } from "react-native";
import { useI18n } from "../../i18n/i18n-provider";
import { navigate } from "../../navigation/routes";
import { useApi, useManualStoreRemote } from "../../runtime/api-runtime";
import { SessionContext } from "../../session/session-context";
import { Button, useOverlay } from "../../ui";
import { forkFeatureEffect } from "../ui-effect";

import { editReminders } from "./edit-model";
import { useEditorHandoff } from "./editor-handoff-context";

type Reminder = ReturnType<typeof editReminders>[number];

export function EditReminders({ workspace }: { readonly workspace: WorkspaceSummary }) {
  const session = useContext(SessionContext)?.state;
  if (session?.status !== "signed-in") return null;
  return (
    <ScopedReminders
      key={session.user.id + workspace.id}
      workspace={workspace}
      userId={session.user.id}
    />
  );
}

function ScopedReminders({
  workspace,
  userId,
}: {
  readonly workspace: WorkspaceSummary;
  readonly userId: string;
}) {
  const api = useApi();
  const handoff = useEditorHandoff();
  const { subscribe, store } = api;
  const read = useCallback(
    (local: LocalStoreService) => local.outbox({ _tag: "Workspace", workspaceId: workspace.id }),
    [workspace.id],
  );
  const { state, reload } = useManualStoreRemote(read);
  const { t, text } = useI18n();
  const overlay = useOverlay();
  const mounted = useReminderChanges({ subscribe, reload, workspace });
  if (state._tag !== "Ready") return null;
  const open = (row: Reminder) =>
    forkFeatureEffect(
      Effect.gen(function* () {
        const result = yield* Effect.promise(() =>
          store((local) => EditConflicts.read(local, workspace.id, row.kind, row.id)),
        );
        if (!mounted.current) return;
        if (result._tag === "Err") {
          overlay.toast(text(describeError(result.error).text));
          return;
        }
        const review = result.value;
        if (
          review === null ||
          review.userId !== userId ||
          review.intentId !== row.intentId ||
          review.requestKey !== row.requestKey
        ) {
          reload();
          return;
        }
        handoff.requestReview(review.requestKey);
        openEditor(row, workspace);
      }),
    );
  return (
    <>
      {Arr.map(editReminders({ rows: state.value, workspaceId: workspace.id, userId }), (row) => (
        <View key={row.key}>
          <Button
            label={`${row.kind === "contacts.update" ? t("contacts.editor.title") : t("documents.editor.titleDraft")} · ${t("error.staleRevision.title")}`}
            onPress={() => open(row)}
          />
          <DiscardReminder workspaceId={workspace.id} row={row} />
        </View>
      ))}
    </>
  );
}
function openEditor(row: Reminder, workspace: WorkspaceSummary) {
  if (row.kind === "contacts.update") {
    const id = Schema.decodeOption(ContactId)(row.id);
    if (Option.isSome(id))
      navigate({ _tag: "Contact", ws: workspace.slug, id: id.value, mode: "edit" });
  } else {
    const id = Schema.decodeOption(DocumentId)(row.id);
    if (Option.isSome(id)) navigate({ _tag: "DocumentEdit", ws: workspace.slug, id: id.value });
  }
}
function useReminderChanges({
  subscribe,
  reload,
  workspace,
}: {
  readonly subscribe: ReturnType<typeof useApi>["subscribe"];
  readonly reload: () => void;
  readonly workspace: WorkspaceSummary;
}) {
  const mounted = useRef<boolean>(false);
  useEffect(() => {
    mounted.current = true;
    const unsubscribe = subscribe((change) => {
      if (
        change._tag === "Outbox" &&
        change.scope._tag === "Workspace" &&
        change.scope.workspaceId === workspace.id
      )
        reload();
    });
    return () => {
      mounted.current = false;
      unsubscribe();
    };
  }, [subscribe, reload, workspace.id]);
  return mounted;
}

export function DiscardReminder({
  workspaceId,
  row,
}: {
  readonly workspaceId: WorkspaceId;
  readonly row: Pick<Reminder, "intentId" | "requestKey">;
}) {
  const { t, text } = useI18n();
  const overlay = useOverlay();
  const api = useApi();
  const discard = () =>
    forkFeatureEffect(
      Effect.gen(function* () {
        const confirmed = yield* Effect.promise(() =>
          overlay.confirm({
            title: t("common.action.discard"),
            body: t("common.state.unsaved"),
            confirmLabel: t("common.action.discard"),
            cancelLabel: t("common.action.cancel"),
            destructive: true,
          }),
        );
        if (!confirmed) return;
        const result = yield* Effect.promise(() =>
          api.store((store) =>
            store.discard({ _tag: "Workspace", workspaceId }, row.intentId, row.requestKey),
          ),
        );
        if (result._tag === "Err") overlay.toast(text(describeError(result.error).text));
      }),
    );
  return <Button kind="text" label={t("common.action.discard")} onPress={discard} />;
}
