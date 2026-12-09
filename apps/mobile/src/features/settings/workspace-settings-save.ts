import type { WorkspaceId, WorkspaceSettingsPatch, WorkspaceView } from "@kvitbit/domain/contract";
import * as Effect from "effect/Effect";
import { useState } from "react";
import { useI18n } from "../../i18n/i18n-provider";
import { unwrapWritten, useApi } from "../../runtime/api-runtime";
import { useOverlay } from "../../ui";
import { type FormErrorState, formErrorFrom, noFormError } from "./settings-feedback";

function writeWorkspaceSettings(
  api: ReturnType<typeof useApi>,
  workspaceId: WorkspaceId,
  revision: number,
  payload: WorkspaceSettingsPatch,
) {
  return Effect.promise(() =>
    api.store((store) =>
      store
        .write("workspace.updateSettings", {
          workspaceId,
          expectedRevision: revision,
          payload,
        })
        .pipe(Effect.flatMap(unwrapWritten({ store, scope: { _tag: "Workspace", workspaceId } }))),
    ),
  );
}

export function useWorkspaceSettingsSave({
  workspaceId,
  onSaved,
  setErrorState,
}: {
  readonly workspaceId: WorkspaceId;
  readonly onSaved: (workspace: WorkspaceView) => void;
  readonly setErrorState: (error: FormErrorState) => void;
}) {
  const api = useApi();
  const i18n = useI18n();
  const overlay = useOverlay();
  const [saving, setSaving] = useState(false);

  const save = Effect.fn("workspace-settings.save")(function* (
    revision: number,
    makePatch: () => WorkspaceSettingsPatch,
  ) {
    setSaving(true);
    setErrorState(noFormError);
    const result = yield* writeWorkspaceSettings(api, workspaceId, revision, makePatch());
    setSaving(false);
    if (result._tag === "Ok") {
      onSaved(result.value);
      overlay.toast(i18n.t("common.toast.saved"));
    } else {
      setErrorState(formErrorFrom(result.error, i18n));
    }
  });

  return { saving, save };
}
