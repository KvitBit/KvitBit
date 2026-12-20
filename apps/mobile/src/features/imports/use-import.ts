import type { Locale, WorkspaceId } from "@kvitbit/domain/contract";
import { type DeliveryObservation, describeError, inWorkspace } from "@kvitbit/ui-port/api";
import {
  classifyImportStatusError,
  type ImportFile,
  type ImportInspection,
  type ImportProvider,
  type ImportResult,
  type ImportSelection,
  type ImportStatusLookupError,
  type ImportStatusView,
  importCopy,
  importReport,
  toggleImportCategory,
} from "@kvitbit/ui-port/view-models";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import { type Dispatch, type SetStateAction, useEffect, useRef, useState } from "react";
import { useI18n } from "../../i18n/i18n-provider";
import { copyToClipboard } from "../../platform/clipboard";
import { type KeyValueStorage, useKeyValueStorage } from "../../platform/key-value-storage";
import { type ApiRunner, useApi } from "../../runtime/api-runtime";
import { useWorkspace } from "../../workspace/workspace-provider";
import { forkFeatureEffect, runFeatureCallback } from "../shared/ui-effect";
import { type PickedImportFile, pickImportFiles, shareImportReport } from "./import-files";
import {
  clearPendingImport,
  importRecoverySlot,
  type PreAdmissionFailure,
  readPendingImport,
  runPreparedNativeExecute,
  updatePendingAfterStatus,
} from "./import-recovery";

export const importCategories = ["contacts", "documents", "payments", "expenses"] as const;

interface ReviewStep {
  readonly provider: ImportProvider;
  readonly inspection: ImportInspection;
}

export interface OutcomeStep {
  readonly tag: "outcome";
  readonly handle: string | null;
  readonly status: ImportStatusView | null;
  readonly requestId: string | null;
  readonly delivery: DeliveryObservation | null;
  readonly statusLookupError: ImportStatusLookupError | null;
  readonly fallbackReason: string | null;
  readonly recovered: boolean;
  readonly preview: ReviewStep | null;
  readonly warnings: ImportResult["warnings"];
}

type ImportStep =
  | { readonly tag: "choose" }
  | { readonly tag: "upload"; readonly provider: ImportProvider }
  | (ReviewStep & { readonly tag: "lossy" | "preview" })
  | { readonly tag: "importing"; readonly include: ImportSelection }
  | OutcomeStep
  | { readonly tag: "done"; readonly result: ImportResult };

type Operation = "pick" | "inspect" | "execute" | "status" | "share";
type CopyFeedback = "idle" | "copied" | "failed";
type Copy = ReturnType<typeof importCopy>;

interface ImportRequests {
  readonly api: ApiRunner;
  readonly storage: KeyValueStorage;
  readonly workspaceId: WorkspaceId;
  readonly files: readonly PickedImportFile[];
  readonly copy: Copy;
  readonly setStep: Dispatch<SetStateAction<ImportStep>>;
  readonly setError: Dispatch<SetStateAction<string | null>>;
  readonly setPreAdmissionFailure: Dispatch<SetStateAction<PreAdmissionFailure | null>>;
  readonly setInclude: Dispatch<SetStateAction<ImportSelection>>;
  readonly setCopyFeedback: Dispatch<SetStateAction<CopyFeedback>>;
}

const includeNone: ImportSelection = {
  contacts: false,
  documents: false,
  payments: false,
  expenses: false,
};

export function useImportWizard() {
  const [step, setStep] = useState<ImportStep>({ tag: "choose" });
  const [files, setFiles] = useState<readonly PickedImportFile[]>([]);
  const [include, setInclude] = useState(includeNone);
  const [preAdmissionFailure, setPreAdmissionFailure] = useState<PreAdmissionFailure | null>(null);
  const [copyFeedback, setCopyFeedback] = useState<CopyFeedback>("idle");
  const { setError, pick, storage, workspaceId, api, ...actions } = useImportActions({
    files,
    include,
    setFiles,
    setStep,
    setInclude,
    setPreAdmissionFailure,
    setCopyFeedback,
  });

  useRestoredPendingImport({ api, storage, workspaceId, setStep });

  return {
    ...actions,
    step,
    files,
    include,
    preAdmissionFailure,
    copyFeedback,
    choose: (provider: ImportProvider) => {
      setFiles([]);
      setInclude(includeNone);
      setError(null);
      setPreAdmissionFailure(null);
      setCopyFeedback("idle");
      setStep({ tag: "upload", provider });
    },
    replaceLossy: ({ provider, inspection }: ReviewStep) => {
      setStep({ tag: "upload", provider });
      return pick((replacement) => {
        if (replacement.length === 0) return;
        setFiles(replaceRejectedFiles({ files, detected: inspection.detectedFiles, replacement }));
      });
    },
    acceptLossy: (review: ReviewStep) => {
      setPreAdmissionFailure(null);
      setStep({ ...review, tag: "preview" });
    },
    returnToPreview: (outcome: OutcomeStep) => {
      if (outcome.preview === null || outcome.status?.state === "running") return;
      setPreAdmissionFailure(null);
      setCopyFeedback("idle");
      setStep({ ...outcome.preview, tag: "preview" });
    },
    dismissOutcome: (handle: string | null) => {
      setError(null);
      setPreAdmissionFailure(null);
      setCopyFeedback("idle");
      setFiles([]);
      setStep({ tag: "choose" });
      forkFeatureEffect(
        clearPendingImport({ storage, slot: importRecoverySlot(workspaceId), handle }),
      );
    },
    restart: () => {
      setError(null);
      setPreAdmissionFailure(null);
      setCopyFeedback("idle");
      setFiles([]);
      setStep({ tag: "choose" });
    },
    back: (provider: ImportProvider) => {
      setError(null);
      setPreAdmissionFailure(null);
      setStep({ tag: "upload", provider });
    },
    toggle: (category: keyof ImportSelection) => setInclude(toggleImportCategory(category)),
    remove: (index: number) => setFiles((current) => Arr.remove(current, index)),
  };
}

function useImportActions(state: {
  readonly files: readonly PickedImportFile[];
  readonly include: ImportSelection;
  readonly setFiles: Dispatch<SetStateAction<readonly PickedImportFile[]>>;
  readonly setStep: Dispatch<SetStateAction<ImportStep>>;
  readonly setInclude: Dispatch<SetStateAction<ImportSelection>>;
  readonly setPreAdmissionFailure: Dispatch<SetStateAction<PreAdmissionFailure | null>>;
  readonly setCopyFeedback: Dispatch<SetStateAction<CopyFeedback>>;
}) {
  const { workspace } = useWorkspace();
  const api = useApi();
  const storage = useKeyValueStorage();
  const { t, locale } = useI18n();
  const copy = importCopy(locale);
  const { busy, error, setError, run } = useImportOperation();
  const requests = { ...state, api, storage, workspaceId: workspace.id, copy, setError };
  const pick = (onPicked: (files: readonly PickedImportFile[]) => void) =>
    forkFeatureEffect(
      run("pick", selectFiles({ onPicked, onError: () => setError(copy.readError) })),
    );
  const shareWarnings = (warnings: ImportResult["warnings"]) =>
    forkFeatureEffect(
      run(
        "share",
        shareWarningsEffect(warnings, locale, () =>
          setError(t("mobile.imports.couldntShareTheReport")),
        ),
      ),
    );
  return {
    busy,
    error,
    setError,
    storage,
    workspaceId: workspace.id,
    api,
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
    checkStatus: (outcome: OutcomeStep) =>
      forkFeatureEffect(run("status", requestStatus(requests, outcome))),
    copyReference: (reference: string) =>
      forkFeatureEffect(copyReferenceEffect(reference, state.setCopyFeedback)),
    share: (result: ImportResult) => shareWarnings(result.warnings),
    shareWarnings,
  };
}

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

function useRestoredPendingImport(params: {
  readonly api: ApiRunner;
  readonly storage: KeyValueStorage;
  readonly workspaceId: WorkspaceId;
  readonly setStep: Dispatch<SetStateAction<ImportStep>>;
}) {
  const { api, storage, workspaceId, setStep } = params;
  useEffect(() => {
    const slot = importRecoverySlot(workspaceId);
    const restore = Effect.gen(function* () {
      const pending = yield* readPendingImport({ storage, slot });
      if (pending === null) return;
      const checked = yield* Effect.promise(() =>
        api.run((client) =>
          client.imports.status({
            params: inWorkspace(workspaceId),
            payload: { reference: pending.handle },
          }),
        ),
      );
      if (checked._tag === "Ok") {
        yield* updatePendingAfterStatus({
          storage,
          slot,
          handle: pending.handle,
          status: checked.value,
        });
        setStep((current) =>
          current.tag === "choose"
            ? {
                tag: "outcome",
                handle: pending.handle,
                status: checked.value,
                requestId: pending.reference ?? null,
                delivery: pending.delivery ?? null,
                statusLookupError: null,
                fallbackReason: null,
                recovered: true,
                preview: null,
                warnings: [],
              }
            : current,
        );
        return;
      }
      const lookupError = classifyImportStatusError(checked.error._tag);
      const requestId = describeError(checked.error).requestId ?? pending.reference ?? null;
      setStep((current) =>
        current.tag === "choose"
          ? {
              tag: "outcome",
              handle: pending.handle,
              status: pending.status ?? null,
              requestId,
              delivery: pending.delivery ?? null,
              statusLookupError: lookupError,
              fallbackReason: null,
              recovered: true,
              preview: null,
              warnings: [],
            }
          : current,
      );
    });
    return runFeatureCallback({ effect: restore, onExit: () => undefined });
  }, [api, storage, workspaceId, setStep]);
}

const payloadFiles = (files: Arr.NonEmptyReadonlyArray<PickedImportFile>) =>
  Arr.map(files, ({ name, content }): ImportFile => ({ name, content }));

const shareWarningsEffect = (
  warnings: ImportResult["warnings"],
  locale: Locale,
  onError: () => void,
) =>
  shareImportReport(importReport(warnings, locale)).pipe(Effect.catch(() => Effect.sync(onError)));

const copyReferenceEffect = (
  reference: string,
  setCopyFeedback: Dispatch<SetStateAction<CopyFeedback>>,
) =>
  copyToClipboard(reference).pipe(
    Effect.tap((copied) => Effect.sync(() => setCopyFeedback(copied ? "copied" : "failed"))),
  );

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
  context.setPreAdmissionFailure(null);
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
  context.setPreAdmissionFailure(null);
  context.setCopyFeedback("idle");
  context.setStep({ tag: "importing", include });
  const outcome = yield* runPreparedNativeExecute({
    api: context.api,
    storage: context.storage,
    workspaceId: context.workspaceId,
    provider: preview.provider,
    files: payloadFiles(context.files),
    include,
    previewWarnings: preview.inspection.preview.warnings,
  });
  if (outcome._tag === "Completed") {
    clearFiles();
    context.setStep({ tag: "done", result: outcome.result });
    return;
  }
  if (outcome._tag === "PreAdmissionFailed") {
    context.setPreAdmissionFailure(outcome.failure);
    context.setStep({ ...preview, tag: "preview" });
    return;
  }
  context.setStep({
    tag: "outcome",
    handle: outcome.handle,
    status: outcome.status,
    requestId: outcome.requestId,
    delivery: outcome.delivery,
    statusLookupError: outcome.statusLookupError,
    fallbackReason: outcome.fallbackReason,
    recovered: false,
    preview,
    warnings: outcome.warnings,
  });
});

const requestStatus = Effect.fn("imports.nativeStatus")(function* (
  context: ImportRequests,
  outcome: OutcomeStep,
) {
  const reference =
    outcome.handle ?? outcome.status?.attemptId ?? outcome.status?.reference ?? outcome.requestId;
  if (reference === null) return;
  const checked = yield* Effect.promise(() =>
    context.api.run((client) =>
      client.imports.status({
        params: inWorkspace(context.workspaceId),
        payload: { reference },
      }),
    ),
  );
  if (checked._tag === "Ok") {
    if (outcome.handle !== null) {
      yield* updatePendingAfterStatus({
        storage: context.storage,
        slot: importRecoverySlot(context.workspaceId),
        handle: outcome.handle,
        status: checked.value,
      });
    }
    context.setStep((current) =>
      current.tag === "outcome"
        ? { ...current, status: checked.value, statusLookupError: null }
        : current,
    );
    return;
  }
  const lookupError = classifyImportStatusError(checked.error._tag);
  const requestId = describeError(checked.error).requestId;
  context.setStep((current) =>
    current.tag === "outcome"
      ? {
          ...current,
          statusLookupError: lookupError,
          requestId: requestId ?? current.requestId,
        }
      : current,
  );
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
