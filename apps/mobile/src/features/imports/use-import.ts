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
import { useWorkspace } from "../../workspace/workspace-provider";
import { forkFeatureEffect } from "../ui-effect";
import { type PickedImportFile, pickImportFiles, shareImportReport } from "./import-files";

export const importCategories = ["contacts", "documents", "payments", "expenses"] as const;

const payloadFiles = (files: Arr.NonEmptyReadonlyArray<PickedImportFile>) =>
  Arr.map(files, ({ name, content }): ImportFile => ({ name, content }));

const includeNone: ImportSelection = {
  contacts: false,
  documents: false,
  payments: false,
  expenses: false,
};

interface ReviewStep {
  readonly provider: ImportProvider;
  readonly inspection: ImportInspection;
}

type ImportStep =
  | { readonly tag: "choose" }
  | { readonly tag: "upload"; readonly provider: ImportProvider }
  | (ReviewStep & { readonly tag: "lossy" | "preview" })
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

type Copy = ReturnType<typeof importCopy>;

interface ImportRequests {
  readonly api: ApiRunner;
  readonly workspaceId: WorkspaceId;
  readonly files: readonly PickedImportFile[];
  readonly copy: Copy;
  readonly setStep: Dispatch<SetStateAction<ImportStep>>;
  readonly setError: Dispatch<SetStateAction<string | null>>;
  readonly setInclude: Dispatch<SetStateAction<ImportSelection>>;
}

const requestInspect = Effect.fn("imports.nativeInspect")(function* (
  context: ImportRequests,
  provider: ImportProvider,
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
  context.setInclude(initialSelection(inspection.preview));
  context.setStep({
    tag: Arr.isReadonlyArrayNonEmpty(inspection.lossyWarnings) ? "lossy" : "preview",
    provider,
    inspection,
  });
});

const requestExecute = Effect.fn("imports.nativeExecute")(function* (
  context: ImportRequests,
  preview: ReviewStep,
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
    context.setStep({ ...preview, tag: "preview" });
    context.setError(context.copy.executeError);
  }
});

const selectFiles = ({
  onPicked,
  onError,
}: {
  readonly onPicked: (files: readonly PickedImportFile[]) => void;
  readonly onError: () => void;
}) =>
  pickImportFiles().pipe(
    Effect.tap((incoming) => Effect.sync(() => onPicked(incoming))),
    Effect.catch(() => Effect.sync(onError)),
  );

const initialSelection = (preview: ImportInspection["preview"]): ImportSelection => {
  const contacts = preview.contactsTotal > 0;
  const documents = contacts && preview.invoicesCount + preview.proformasCount > 0;
  const expenses = preview.expensesCount > 0;
  return {
    contacts,
    documents,
    expenses,
    payments: preview.paymentsCount > 0 && (documents || expenses),
  };
};

const replaceRejectedFiles = ({
  files,
  detected,
  replacement,
}: {
  readonly files: readonly PickedImportFile[];
  readonly detected: ImportInspection["detectedFiles"];
  readonly replacement: readonly PickedImportFile[];
}): readonly PickedImportFile[] => [
  ...Arr.filter(files, (_, index) => detected[index]?.lossy !== true),
  ...replacement,
];

function useImportActions(state: {
  readonly files: readonly PickedImportFile[];
  readonly include: ImportSelection;
  readonly setFiles: Dispatch<SetStateAction<readonly PickedImportFile[]>>;
  readonly setStep: Dispatch<SetStateAction<ImportStep>>;
  readonly setInclude: Dispatch<SetStateAction<ImportSelection>>;
}) {
  const { workspace } = useWorkspace();
  const api = useApi();
  const { locale, local } = useI18n();
  const copy = importCopy(locale);
  const { busy, error, setError, run } = useImportOperation();
  const requests = { ...state, api, workspaceId: workspace.id, copy, setError };
  const pick = (onPicked: (files: readonly PickedImportFile[]) => void) =>
    forkFeatureEffect(
      run("pick", selectFiles({ onPicked, onError: () => setError(copy.readError) })),
    );
  return {
    busy,
    error,
    setError,
    addFiles: () => pick((incoming) => state.setFiles((current) => [...current, ...incoming])),
    pick,
    inspect: (provider: ImportProvider) =>
      forkFeatureEffect(run("inspect", requestInspect(requests, provider))),
    execute: (preview: ReviewStep) =>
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
                    pl: "Nie udało się udostępnić raportu.",
                    sk: "Prehľad sa nepodarilo zdieľať.",
                    uk: "Не вдалося поділитися звітом.",
                    vi: "Không thể chia sẻ báo cáo.",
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
  const [include, setInclude] = useState(includeNone);
  const { setError, pick, ...actions } = useImportActions({
    files,
    include,
    setFiles,
    setStep,
    setInclude,
  });
  return {
    ...actions,
    step,
    files,
    include,
    choose: (provider: ImportProvider) => {
      setFiles([]);
      setInclude(includeNone);
      setError(null);
      setStep({ tag: "upload", provider });
    },
    replaceLossy: ({ provider, inspection }: ReviewStep) => {
      setStep({ tag: "upload", provider });
      return pick((replacement) => {
        if (replacement.length === 0) return;
        setFiles(replaceRejectedFiles({ files, detected: inspection.detectedFiles, replacement }));
      });
    },
    acceptLossy: (review: ReviewStep) => setStep({ ...review, tag: "preview" }),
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
