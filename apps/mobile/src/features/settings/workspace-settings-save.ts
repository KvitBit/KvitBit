import type { WorkspaceId, WorkspaceSettingsPatch, WorkspaceView } from "@kvitbit/domain/contract";
import * as Effect from "effect/Effect";
import { useI18n } from "../../i18n/i18n-provider";
import { unwrapWritten, useApi } from "../../runtime/api-runtime";
import {
  type AutosaveAdapterResult,
  type AutosaveValidation,
  autosaveOutcomeFromError,
  useAutosave,
  whileCurrent,
} from "../shared/use-autosave";
import { type FormErrorState, formErrorFrom, noFormError } from "./settings-feedback";

interface SettingsPayload {
  readonly revision: number;
  readonly patch: WorkspaceSettingsPatch;
}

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

export function useWorkspaceSettingsAutosave({
  workspaceId,
  editable,
  getRevision,
  makePatch,
  validate,
  onAcknowledged,
  onSaved,
  setErrorState,
}: {
  readonly workspaceId: WorkspaceId;
  readonly editable: boolean;
  readonly getRevision: () => number;
  readonly makePatch: () => WorkspaceSettingsPatch;
  readonly validate?: (() => AutosaveValidation) | undefined;
  readonly onAcknowledged: (workspace: WorkspaceView) => void;
  readonly onSaved: (workspace: WorkspaceView) => void;
  readonly setErrorState: (error: FormErrorState) => void;
}) {
  const api = useApi();
  const i18n = useI18n();

  return useAutosave<SettingsPayload, WorkspaceView>({
    adapter: {
      write: Effect.fnUntraced(function* (
        { revision, patch }: SettingsPayload,
        isCurrent: () => boolean,
      ): Effect.fn.Return<AutosaveAdapterResult<WorkspaceView>> {
        if (!editable) return { _tag: "Confirmed" };
        const publishError = whileCurrent(isCurrent)(setErrorState);
        publishError(noFormError);
        const result = yield* writeWorkspaceSettings(api, workspaceId, revision, patch);
        if (result._tag === "Ok") return { _tag: "Confirmed", value: result.value };
        publishError(formErrorFrom(result.error, i18n));
        return autosaveOutcomeFromError(result.error);
      }),
    },
    getPayload: () => ({ revision: getRevision(), patch: makePatch() }),
    validate,
    onAcknowledged,
    onConfirmed: (value) => {
      if (value !== undefined) onSaved(value);
    },
  });
}
