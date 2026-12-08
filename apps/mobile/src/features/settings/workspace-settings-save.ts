import type { WorkspaceId, WorkspaceSettingsPatch, WorkspaceView } from "@kvitbit/domain/contract";
import { ifMatchHeaders, inWorkspace } from "@kvitbit/ui-port/api";
import * as Effect from "effect/Effect";
import { useI18n } from "../../i18n/i18n-provider";
import { useApi } from "../../runtime/api-runtime";
import {
  type AutosaveAdapterResult,
  type AutosaveValidation,
  autosaveOutcomeFromError,
  useAutosave,
} from "../shared/use-autosave";
import { type FormErrorState, formErrorFrom, noFormError } from "./settings-feedback";

interface SettingsPayload {
  readonly revision: number;
  readonly patch: WorkspaceSettingsPatch;
}

export function useWorkspaceSettingsAutosave({
  workspaceId,
  editable,
  getRevision,
  makePatch,
  validate,
  onSaved,
  setErrorState,
}: {
  readonly workspaceId: WorkspaceId;
  readonly editable: boolean;
  readonly getRevision: () => number;
  readonly makePatch: () => WorkspaceSettingsPatch;
  readonly validate?: (() => AutosaveValidation) | undefined;
  readonly onSaved: (workspace: WorkspaceView) => void;
  readonly setErrorState: (error: FormErrorState) => void;
}) {
  const api = useApi();
  const i18n = useI18n();

  return useAutosave<SettingsPayload, WorkspaceView>({
    adapter: {
      write: ({ revision, patch }) => {
        if (!editable) return Effect.succeed({ _tag: "Confirmed" });
        setErrorState(noFormError);
        return Effect.promise(() =>
          api.run((client) =>
            client.workspace.updateSettings({
              params: inWorkspace(workspaceId),
              headers: ifMatchHeaders(revision),
              payload: patch,
            }),
          ),
        ).pipe(
          Effect.map((result): AutosaveAdapterResult<WorkspaceView> => {
            if (result._tag === "Ok") return { _tag: "Confirmed", value: result.value };
            setErrorState(formErrorFrom(result.error, i18n));
            return autosaveOutcomeFromError(result.error);
          }),
        );
      },
    },
    getPayload: () => ({ revision: getRevision(), patch: makePatch() }),
    validate,
    onConfirmed: (value) => {
      if (value !== undefined) onSaved(value);
    },
  });
}
