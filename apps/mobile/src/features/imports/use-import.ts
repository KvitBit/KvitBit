import type { WorkspaceId } from "@kvitbit/domain/contract";
import { inWorkspace } from "@kvitbit/ui-port/api";
import {
  type ImportFile,
  type ImportInspection,
  type ImportProvider,
  type ImportResult,
  type ImportSelection,
  importCopy,
  importReport,
  toggleImportCategory,
} from "@kvitbit/ui-port/view-models";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import { type Dispatch, type SetStateAction, useRef, useState } from "react";
import { useI18n } from "../../i18n/i18n-provider";
import { type ApiRunner, useApi } from "../../runtime/api-runtime";
import { useOverlay } from "../../ui";
import { useWorkspace } from "../../workspace/workspace-provider";
import { forkFeatureEffect } from "../ui-effect";
import { type PickedImportFile, pickImportFiles, shareImportReport } from "./import-files";

export const importCategories = ["contacts", "documents", "payments", "expenses"] as const;

const payloadFiles = (files: Arr.NonEmptyReadonlyArray<PickedImportFile>) =>
  Arr.map(files, ({ name, content }): ImportFile => ({ name, content }));

const includeAll: ImportSelection = {
  contacts: true,
  documents: true,
  payments: true,
  expenses: true,
};

type ImportStep =
  | { readonly tag: "choose" }
  | { readonly tag: "upload"; readonly provider: ImportProvider }
  | {
      readonly tag: "preview";
      readonly provider: ImportProvider;
      readonly inspection: ImportInspection;
    }
  | { readonly tag: "importing"; readonly include: ImportSelection }
  | { readonly tag: "done"; readonly result: ImportResult };

type Operation = "pick" | "inspect" | "execute" | "share";

function useImportOperation() {
  const active = useRef<Operation | null>(null);
  const [busy, setBusy] = useState<Operation | null>(null);
  const [error, setError] = useState<string | null>(null);
  const run = Effect.fn("imports.nativeOperation")(function* (
    operation: Operation,
    effect: Effect.Effect<unknown>,
  ) {
    if (active.current !== null) return;
    active.current = operation;
    setBusy(operation);
    setError(null);
    yield* Effect.ensuring(
      effect,
      Effect.sync(() => {
        active.current = null;
        setBusy(null);
      }),
    );
  });
  return { busy, error, setError, run };
}

type Preview = Extract<ImportStep, { readonly tag: "preview" }>;
type Copy = ReturnType<typeof importCopy>;

interface ImportRequests {
  readonly api: ApiRunner;
  readonly workspaceId: WorkspaceId;
  readonly files: readonly PickedImportFile[];
  readonly copy: Copy;
  readonly setStep: Dispatch<SetStateAction<ImportStep>>;
  readonly setError: Dispatch<SetStateAction<string | null>>;
}

const requestInspect = Effect.fn("imports.nativeInspect")(function* (
  context: ImportRequests,
  provider: ImportProvider,
  confirm: () => Promise<boolean>,
) {
  if (!Arr.isReadonlyArrayNonEmpty(context.files)) return;
  const payload = { provider, files: payloadFiles(context.files) };
  const result = yield* Effect.promise(() =>
    context.api.run((client) =>
      client.imports.inspect({ params: inWorkspace(context.workspaceId), payload }),
    ),
  );
  if (result._tag !== "Ok") {
    context.setError(context.copy.inspectError);
    return;
  }
  const inspection = result.value;
  if (Arr.isReadonlyArrayNonEmpty(inspection.lossyWarnings)) {
    const confirmed = yield* Effect.promise(confirm);
    if (!confirmed) return;
  }
  context.setStep({ tag: "preview", provider, inspection });
});

const requestExecute = Effect.fn("imports.nativeExecute")(function* (
  context: ImportRequests,
  preview: Preview,
  include: ImportSelection,
  clearFiles: () => void,
) {
  if (!Arr.isReadonlyArrayNonEmpty(context.files)) return;
  const payload = { provider: preview.provider, files: payloadFiles(context.files), include };
  context.setStep({ tag: "importing", include });
  const result = yield* Effect.promise(() =>
    context.api.run((client) =>
      client.imports.execute({ params: inWorkspace(context.workspaceId), payload }),
    ),
  );
  if (result._tag === "Ok") {
    clearFiles();
    context.setStep({ tag: "done", result: result.value });
  } else {
    context.setStep(preview);
    context.setError(context.copy.executeError);
  }
});

const addFiles = ({
  setFiles,
  onError,
}: {
  readonly setFiles: Dispatch<SetStateAction<readonly PickedImportFile[]>>;
  readonly onError: () => void;
}) =>
  pickImportFiles().pipe(
    Effect.tap((incoming) => Effect.sync(() => setFiles((current) => [...current, ...incoming]))),
    Effect.catch(() => Effect.sync(onError)),
  );

function useImportActions(state: {
  readonly files: readonly PickedImportFile[];
  readonly include: ImportSelection;
  readonly setFiles: Dispatch<SetStateAction<readonly PickedImportFile[]>>;
  readonly setStep: Dispatch<SetStateAction<ImportStep>>;
}) {
  const { workspace } = useWorkspace();
  const api = useApi();
  const { locale, local } = useI18n();
  const copy = importCopy(locale);
  const overlay = useOverlay();
  const { busy, error, setError, run } = useImportOperation();
  const requests = { ...state, api, workspaceId: workspace.id, copy, setError };
  const confirm = () =>
    overlay.confirm({
      title: copy.incomplete,
      body: copy.incompleteDetails,
      confirmLabel: copy.continueLossy,
      cancelLabel: copy.useXml,
    });
  return {
    busy,
    error,
    setError,
    addFiles: () =>
      forkFeatureEffect(
        run(
          "pick",
          addFiles({ setFiles: state.setFiles, onError: () => setError(copy.readError) }),
        ),
      ),
    inspect: (provider: ImportProvider) =>
      forkFeatureEffect(run("inspect", requestInspect(requests, provider, confirm))),
    execute: (preview: Preview) =>
      forkFeatureEffect(
        run(
          "execute",
          requestExecute(requests, preview, state.include, () => state.setFiles([])),
        ),
      ),
    share: (result: ImportResult) =>
      forkFeatureEffect(
        run(
          "share",
          shareImportReport(importReport(result.warnings, locale)).pipe(
            Effect.catch(() =>
              Effect.sync(() =>
                setError(
                  local({
                    en: "Couldn’t share the report.",
                    cs: "Přehled se nepodařilo sdílet.",
                  }),
                ),
              ),
            ),
          ),
        ),
      ),
  };
}

export function useImportWizard() {
  const [step, setStep] = useState<ImportStep>({ tag: "choose" });
  const [files, setFiles] = useState<readonly PickedImportFile[]>([]);
  const [include, setInclude] = useState(includeAll);
  const { setError, ...actions } = useImportActions({ files, include, setFiles, setStep });
  return {
    ...actions,
    step,
    files,
    include,
    choose: (provider: ImportProvider) => {
      setFiles([]);
      setInclude(includeAll);
      setError(null);
      setStep({ tag: "upload", provider });
    },
    restart: () => {
      setError(null);
      setFiles([]);
      setStep({ tag: "choose" });
    },
    back: (provider: ImportProvider) => {
      setError(null);
      setStep({ tag: "upload", provider });
    },
    toggle: (category: keyof ImportSelection) => setInclude(toggleImportCategory(category)),
    remove: (index: number) => setFiles((current) => Arr.remove(current, index)),
  };
}
