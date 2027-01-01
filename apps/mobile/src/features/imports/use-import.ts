import type { Locale, WorkspaceId } from "@kvitbit/domain/contract";
import { type DeliveryObservation, inWorkspace } from "@kvitbit/ui-port/api";
import {
  canDismissImportOutcome,
  classifyImportStatusError,
  correctionPredecessorOf,
  type ImportFile,
  type ImportInspection,
  type ImportProvider,
  type ImportResult,
  type ImportSelection,
  type ImportStatusLookupError,
  type ImportStatusView,
  importCopy,
  importReport,
  isConfirmedImportRejection,
  toggleImportCategory,
} from "@kvitbit/ui-port/view-models";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import { type Dispatch, type SetStateAction, useEffect, useRef, useState } from "react";
import { useI18n } from "../../i18n/i18n-provider";
import { copyToClipboard } from "../../platform/clipboard";
import { type KeyValueStorage, useKeyValueStorage } from "../../platform/key-value-storage";
import { type ApiRunner, useApi } from "../../runtime/api-runtime";
import { useSession } from "../../session/session-provider";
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
  readonly rejectedBeforeAdmission?: boolean;
  readonly tag: "outcome";
  readonly handle: string | null;
  readonly provider: ImportProvider | null;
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
  readonly userId: string | null;
  readonly workspaceId: WorkspaceId;
  readonly predecessor: string | null;
  readonly isCurrentScope: () => boolean;
  readonly files: readonly PickedImportFile[];
  readonly copy: Copy;
  readonly setStep: Dispatch<SetStateAction<ImportStep>>;
  readonly setError: Dispatch<SetStateAction<string | null>>;
  readonly setPreAdmissionFailure: Dispatch<SetStateAction<PreAdmissionFailure | null>>;
  readonly setInclude: Dispatch<SetStateAction<ImportSelection>>;
  readonly setCopyFeedback: Dispatch<SetStateAction<CopyFeedback>>;
  readonly setPredecessor: Dispatch<SetStateAction<string | null>>;
}

const forbiddenMobileOutcome = (): OutcomeStep => ({
  tag: "outcome",
  handle: null,
  provider: null,
  status: null,
  requestId: null,
  delivery: null,
  statusLookupError: "forbidden",
  fallbackReason: null,
  recovered: false,
  preview: null,
  warnings: [],
});

const includeNone: ImportSelection = {
  contacts: false,
  documents: false,
  payments: false,
  expenses: false,
};

interface WizardSetters {
  readonly setFiles: Dispatch<SetStateAction<readonly PickedImportFile[]>>;
  readonly setStep: Dispatch<SetStateAction<ImportStep>>;
  readonly setInclude: Dispatch<SetStateAction<ImportSelection>>;
  readonly setPreAdmissionFailure: Dispatch<SetStateAction<PreAdmissionFailure | null>>;
  readonly setCopyFeedback: Dispatch<SetStateAction<CopyFeedback>>;
  readonly setPredecessor: Dispatch<SetStateAction<string | null>>;
}

interface WizardActionState extends WizardSetters {
  readonly files: readonly PickedImportFile[];
  readonly include: ImportSelection;
  readonly predecessor: string | null;
}

export function useImportWizard() {
  const [step, setStep] = useState<ImportStep>({ tag: "choose" });
  const [files, setFiles] = useState<readonly PickedImportFile[]>([]);
  const [include, setInclude] = useState(includeNone);
  const [preAdmissionFailure, setPreAdmissionFailure] = useState<PreAdmissionFailure | null>(null);
  const [copyFeedback, setCopyFeedback] = useState<CopyFeedback>("idle");
  const [predecessor, setPredecessor] = useState<string | null>(null);
  const setters: WizardSetters = {
    setFiles,
    setStep,
    setInclude,
    setPreAdmissionFailure,
    setCopyFeedback,
    setPredecessor,
  };
  const { setError, pick, storage, userId, workspaceId, api, scopeRef, scopeKey, ...actions } =
    useImportActions({ ...setters, files, include, predecessor });

  useScopeReset({ scopeKey, scopeRef, setError, setters });
  useRestoredPendingImport({ api, storage, userId, workspaceId, scopeRef, scopeKey, setStep });

  return {
    ...actions,
    ...buildWizardTransitions({ files, pick, storage, userId, workspaceId, setError, setters }),
    step,
    files,
    include,
    preAdmissionFailure,
    copyFeedback,
    predecessor,
  };
}

function useScopeReset(params: {
  readonly scopeKey: string;
  readonly scopeRef: { current: string };
  readonly setError: Dispatch<SetStateAction<string | null>>;
  readonly setters: WizardSetters;
}) {
  const { scopeKey, scopeRef, setError, setters } = params;
  const { setStep, setFiles, setInclude, setPreAdmissionFailure, setCopyFeedback, setPredecessor } =
    setters;
  useEffect(() => {
    if (scopeRef.current === scopeKey) return;
    scopeRef.current = scopeKey;
    setStep({ tag: "choose" });
    setFiles([]);
    setInclude(includeNone);
    setError(null);
    setPreAdmissionFailure(null);
    setCopyFeedback("idle");
    setPredecessor(null);
  }, [
    scopeKey,
    scopeRef,
    setError,
    setStep,
    setFiles,
    setInclude,
    setPreAdmissionFailure,
    setCopyFeedback,
    setPredecessor,
  ]);
}

function buildWizardTransitions(params: {
  readonly files: readonly PickedImportFile[];
  readonly pick: (onPicked: (files: readonly PickedImportFile[]) => void) => void;
  readonly storage: KeyValueStorage;
  readonly userId: string | null;
  readonly workspaceId: WorkspaceId;
  readonly setError: Dispatch<SetStateAction<string | null>>;
  readonly setters: WizardSetters;
}) {
  const { files, pick, storage, userId, workspaceId, setError, setters } = params;
  const resetTransient = () => {
    setError(null);
    setters.setPreAdmissionFailure(null);
    setters.setCopyFeedback("idle");
  };
  const clearSlot = (handle: string | null) =>
    forkFeatureEffect(
      clearPendingImport({ storage, slot: importRecoverySlot({ userId, workspaceId }), handle }),
    );
  return {
    choose: (provider: ImportProvider) => {
      resetTransient();
      setters.setFiles([]);
      setters.setInclude(includeNone);
      setters.setPredecessor(null);
      setters.setStep({ tag: "upload", provider });
    },
    replaceLossy: ({ provider, inspection }: ReviewStep) => {
      setters.setStep({ tag: "upload", provider });
      return pick((replacement) => {
        if (replacement.length === 0) return;
        setters.setFiles(
          replaceRejectedFiles({ files, detected: inspection.detectedFiles, replacement }),
        );
      });
    },
    acceptLossy: (review: ReviewStep) => {
      setters.setPreAdmissionFailure(null);
      setters.setStep({ ...review, tag: "preview" });
    },
    returnToPreview: (outcome: OutcomeStep) => {
      if (!canReturnToPreview(outcome)) return;
      resetTransient();
      setters.setPredecessor((current) => eligibleCorrectionPredecessor(outcome.status) ?? current);
      if (outcome.preview !== null) setters.setStep({ ...outcome.preview, tag: "preview" });
      if (outcome.handle !== null) clearSlot(outcome.handle);
    },
    startCorrection: (provider: ImportProvider, attemptId: string, handle: string | null) => {
      resetTransient();
      setters.setFiles([]);
      setters.setInclude(includeNone);
      setters.setPredecessor(attemptId);
      setters.setStep({ tag: "upload", provider });
      if (handle !== null) clearSlot(handle);
    },
    dismissOutcome: (outcome: OutcomeStep) => {
      if (!canDismissImportOutcome(outcome)) return;
      resetTransient();
      setters.setFiles([]);
      setters.setPredecessor(null);
      setters.setStep({ tag: "choose" });
      clearSlot(outcome.handle);
    },
    restart: () => {
      resetTransient();
      setters.setFiles([]);
      setters.setPredecessor(null);
      setters.setStep({ tag: "choose" });
    },
    back: (provider: ImportProvider) => {
      setError(null);
      setters.setPreAdmissionFailure(null);
      setters.setStep({ tag: "upload", provider });
    },
    toggle: (category: keyof ImportSelection) => setters.setInclude(toggleImportCategory(category)),
    remove: (index: number) => setters.setFiles((current) => Arr.remove(current, index)),
  };
}

export const eligibleCorrectionPredecessor = (status: ImportStatusView | null): string | null =>
  status !== null && status.unknown === 0 ? correctionPredecessorOf(status) : null;

export const canReturnToPreview = (outcome: OutcomeStep): boolean =>
  outcome.statusLookupError === null &&
  outcome.preview !== null &&
  outcome.status !== null &&
  outcome.status.unknown === 0 &&
  ((outcome.status.state === "prepared" &&
    outcome.rejectedBeforeAdmission === true &&
    outcome.status.committed === 0) ||
    eligibleCorrectionPredecessor(outcome.status) !== null);

const sessionUserId = (session: ReturnType<typeof useSession>["state"]): string | null =>
  session.status === "signed-in" ? session.user.id : null;

const scopeKeyFor = (userId: string | null, workspaceId: WorkspaceId): string =>
  `${userId ?? ""}:${workspaceId}`;

function useImportActions(state: WizardActionState) {
  const { workspace } = useWorkspace();
  const userId = sessionUserId(useSession().state);
  const scopeKey = scopeKeyFor(userId, workspace.id);
  const scopeRef = useRef(scopeKey);
  const api = useApi();
  const storage = useKeyValueStorage();
  const { t, locale } = useI18n();
  const copy = importCopy(locale);
  const { busy, error, setError, run } = useImportOperation();
  const requests: ImportRequests = {
    ...state,
    api,
    storage,
    userId,
    workspaceId: workspace.id,
    isCurrentScope: () => scopeRef.current === scopeKey,
    copy,
    setError,
  };
  return {
    busy,
    error,
    setError,
    storage,
    userId,
    workspaceId: workspace.id,
    api,
    scopeRef,
    scopeKey,
    ...buildImportEffects({
      requests,
      state,
      run,
      locale,
      readError: copy.readError,
      shareError: t("mobile.imports.couldntShareTheReport"),
      setError,
    }),
  };
}

function buildImportEffects(params: {
  readonly requests: ImportRequests;
  readonly state: WizardActionState;
  readonly run: (operation: Operation, effect: Effect.Effect<unknown>) => Effect.Effect<void>;
  readonly locale: Locale;
  readonly readError: string;
  readonly shareError: string;
  readonly setError: Dispatch<SetStateAction<string | null>>;
}) {
  const { requests, state, run, locale, readError, shareError, setError } = params;
  const pick = (onPicked: (files: readonly PickedImportFile[]) => void) =>
    forkFeatureEffect(run("pick", selectFiles({ onPicked, onError: () => setError(readError) })));
  const shareWarnings = (warnings: ImportResult["warnings"]) =>
    forkFeatureEffect(
      run(
        "share",
        shareWarningsEffect(warnings, locale, () => setError(shareError)),
      ),
    );
  return {
    pick,
    addFiles: () => pick((incoming) => state.setFiles((current) => [...current, ...incoming])),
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
  readonly userId: string | null;
  readonly workspaceId: WorkspaceId;
  readonly scopeRef: { current: string };
  readonly scopeKey: string;
  readonly setStep: Dispatch<SetStateAction<ImportStep>>;
}) {
  const { api, storage, userId, workspaceId, scopeRef, scopeKey, setStep } = params;
  useEffect(() => {
    const slot = importRecoverySlot({ userId, workspaceId });
    if (slot === null) return;
    const restore = restorePendingImport({
      api,
      storage,
      slot,
      workspaceId,
      isCurrentScope: () => scopeRef.current === scopeKey,
      setStep,
    });
    return runFeatureCallback({ effect: restore, onExit: () => undefined });
  }, [api, storage, userId, workspaceId, scopeRef, scopeKey, setStep]);
}

const applyRestoredOutcome = (
  isCurrentScope: () => boolean,
  setStep: Dispatch<SetStateAction<ImportStep>>,
  outcome: OutcomeStep,
): void => {
  if (!isCurrentScope()) return;
  setStep((current) => (current.tag === "choose" ? outcome : current));
};

const restorePendingImport = Effect.fn("imports.restorePendingImport")(function* ({
  api,
  storage,
  slot,
  workspaceId,
  isCurrentScope,
  setStep,
}: {
  readonly api: ApiRunner;
  readonly storage: KeyValueStorage;
  readonly slot: string;
  readonly workspaceId: WorkspaceId;
  readonly isCurrentScope: () => boolean;
  readonly setStep: Dispatch<SetStateAction<ImportStep>>;
}) {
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
    applyRestoredOutcome(isCurrentScope, setStep, {
      tag: "outcome",
      handle: pending.handle,
      rejectedBeforeAdmission: pending.phase === "rejected",
      provider: pending.provider,
      status: checked.value,
      requestId: null,
      delivery: null,
      statusLookupError: null,
      fallbackReason: null,
      recovered: true,
      preview: null,
      warnings: checked.value.warnings ?? [],
    });
    return;
  }
  const lookupError = classifyImportStatusError(checked.error._tag);
  if (lookupError === "forbidden") {
    yield* clearPendingImport({ storage, slot, handle: pending.handle });
    applyRestoredOutcome(isCurrentScope, setStep, forbiddenMobileOutcome());
    return;
  }
  // Withhold historic counts, reasons, references and reports until reauthorized, preserving only the private handle.
  applyRestoredOutcome(isCurrentScope, setStep, {
    tag: "outcome",
    handle: pending.handle,
    rejectedBeforeAdmission: pending.phase === "rejected",
    provider: pending.provider,
    status: null,
    requestId: null,
    delivery: null,
    statusLookupError: lookupError,
    fallbackReason: null,
    recovered: true,
    preview: null,
    warnings: [],
  });
});

const payloadFiles = (files: Arr.NonEmptyReadonlyArray<PickedImportFile>) =>
  Arr.map(files, ({ name, content }): ImportFile => ({ name, content }));

const shareWarningsEffect = (
  warnings: ImportResult["warnings"],
  locale: Locale,
  onError: () => void,
) =>
  shareImportReport(importReport(warnings, locale)).pipe(
    Effect.catch((error) =>
      Effect.logWarning("Import report share failed", error).pipe(
        Effect.andThen(Effect.sync(onError)),
      ),
    ),
  );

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
    userId: context.userId,
    workspaceId: context.workspaceId,
    provider: preview.provider,
    files: payloadFiles(context.files),
    include,
    predecessor: context.predecessor,
    previewWarnings: preview.inspection.preview.warnings,
  });
  if (!context.isCurrentScope()) return;
  if (outcome._tag === "Completed") {
    clearFiles();
    context.setPredecessor(null);
    context.setStep({ tag: "done", result: outcome.result });
    return;
  }
  if (outcome._tag === "PreAdmissionFailed") {
    context.setPreAdmissionFailure(outcome.failure);
    context.setStep({ ...preview, tag: "preview" });
    return;
  }
  context.setPredecessor(null);
  if (outcome.statusLookupError === "forbidden") {
    context.setStep(forbiddenMobileOutcome());
    return;
  }
  context.setStep({
    tag: "outcome",
    handle: outcome.handle,
    provider: outcome.provider,
    status: outcome.status,
    requestId: outcome.requestId,
    delivery: outcome.delivery,
    statusLookupError: outcome.statusLookupError,
    fallbackReason: outcome.fallbackReason,
    rejectedBeforeAdmission: isConfirmedImportRejection(outcome),
    recovered: false,
    preview,
    warnings: outcome.warnings,
  });
});

const requestStatus = Effect.fn("imports.nativeStatus")(function* (
  context: ImportRequests,
  outcome: OutcomeStep,
) {
  if (outcome.statusLookupError === "forbidden") return;
  const reference =
    outcome.handle ?? outcome.status?.attemptId ?? outcome.status?.reference ?? outcome.requestId;
  if (reference === null) return;
  const slot = importRecoverySlot({ userId: context.userId, workspaceId: context.workspaceId });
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
        slot,
        handle: outcome.handle,
        status: checked.value,
      });
    }
    if (!context.isCurrentScope()) return;
    context.setStep((current) =>
      current === outcome
        ? {
            ...current,
            status: checked.value,
            requestId: null,
            delivery: null,
            statusLookupError: null,
            fallbackReason: null,
            warnings: checked.value.warnings ?? [],
          }
        : current,
    );
    return;
  }
  const lookupError = classifyImportStatusError(checked.error._tag);
  if (lookupError === "forbidden") {
    yield* clearPendingImport({ storage: context.storage, slot, handle: outcome.handle });
    if (!context.isCurrentScope()) return;
    context.setStep((current) => (current === outcome ? forbiddenMobileOutcome() : current));
    return;
  }
  if (!context.isCurrentScope()) return;
  // Withhold previous counts, cause, references and warnings when reauthorization is unavailable.
  context.setStep((current) =>
    current === outcome
      ? {
          ...current,
          status: null,
          requestId: null,
          delivery: null,
          statusLookupError: lookupError,
          fallbackReason: null,
          warnings: [],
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
    Effect.catch((error) =>
      Effect.logWarning("Import file pick failed", error).pipe(
        Effect.andThen(Effect.sync(onError)),
      ),
    ),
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
