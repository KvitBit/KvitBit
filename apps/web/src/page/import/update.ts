import type { WorkspaceId } from "@kvitbit/domain";
import {
  canDismissImportOutcome,
  correctionPredecessorOf,
  type ImportFile,
  type ImportInspection,
  type ImportSelection,
  isConfirmedImportRejection,
  isImportConfirmedComplete,
  toggleImportCategory,
} from "@kvitbit/ui-port/view-models";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Fn from "effect/Function";
import { type Client, type Failure, request } from "../../app/api";
import { apiCommand, type PageCommand } from "../../app/commands";
import type { MessageHandlers, PageContext } from "../../app/page";
import { readTextFile } from "../../app/text-file";
import { canOpenImport } from "./access";
import {
  checkImportStatusCommand,
  copyReferenceCommand,
  dismissPendingImportCommand,
  importRecoveryKey,
  nextSavedCommand,
  preparedExecuteCommand,
} from "./recovery";
import { type CopyFeedback, canReturnToImportPreview, ImportMessage, type Wizard } from "./state";

interface Return {
  readonly model: Wizard;
  readonly commands?: readonly PageCommand<ImportMessage>[];
}
type Handlers = MessageHandlers<ImportMessage, Return>;

const uploadHandlers = (
  state: Wizard,
  workspaceId: WorkspaceId,
): Pick<
  Handlers,
  "Choose" | "AddFiles" | "RemoveFile" | "Inspect" | "Inspected" | "InspectFailed"
> => ({
  Choose: ({ provider }) =>
    state._tag === "Choose" ? { model: upload(provider) } : { model: state },
  AddFiles: ({ files }) => {
    if (state._tag !== "Upload" || state.phase !== "idle" || files.length === 0)
      return { model: state };
    return {
      model: upload(
        state.provider,
        [...state.files, ...files],
        state.picker + 1,
        state.predecessor,
      ),
    };
  },
  RemoveFile: ({ index }) =>
    state._tag === "Upload" && state.phase === "idle"
      ? {
          model: upload(
            state.provider,
            Arr.filter(state.files, (_, i) => i !== index),
            state.picker,
            state.predecessor,
          ),
        }
      : { model: state },
  Inspect: () => {
    if (
      state._tag !== "Upload" ||
      state.phase !== "idle" ||
      !Arr.isReadonlyArrayNonEmpty(state.files)
    )
      return { model: state };
    const { provider, files } = state;
    return {
      model: { ...state, phase: "inspecting", failure: null },
      commands: [
        importCommand(
          "Import.Inspect",
          files,
          (client, payloadFiles) =>
            client.imports.inspect({
              params: { workspaceId },
              payload: { provider, files: payloadFiles },
            }),
          (inspection) => ImportMessage.Inspected({ inspection }),
          (failure) => ImportMessage.InspectFailed({ failure }),
        ),
      ],
    };
  },
  Inspected: ({ inspection }) => {
    if (state._tag !== "Upload" || state.phase !== "inspecting") return { model: state };
    const { provider, files, picker, predecessor } = state;
    const base = { provider, files, picker, inspection, include: defaultSelection(inspection) };
    const review = predecessor === undefined ? base : { ...base, predecessor };
    return {
      model:
        inspection.lossyWarnings.length > 0
          ? { _tag: "Lossy", ...review }
          : { _tag: "Preview", ...review, details: "closed", failure: null },
    };
  },
  InspectFailed: ({ failure }) =>
    state._tag === "Upload" && state.phase === "inspecting"
      ? { model: { ...state, phase: "idle", failure } }
      : { model: state },
});

const reviewHandlers = (
  state: Wizard,
  ctx: PageContext,
  workspaceId: WorkspaceId,
): Pick<
  Handlers,
  "Back" | "ReplaceLossy" | "AcceptLossy" | "SetDetails" | "Include" | "Execute"
> => ({
  Back: () => {
    switch (state._tag) {
      case "Lossy":
      case "Preview":
        return { model: upload(state.provider, state.files, state.picker, state.predecessor) };
      case "Upload":
        return { model: state.phase === "idle" ? { _tag: "Choose" } : state };
      default:
        return { model: state };
    }
  },
  ReplaceLossy: () => {
    if (state._tag !== "Lossy") return { model: state };
    // Inspection returns one detection per upload in the original order.
    const { detectedFiles } = state.inspection;
    const remaining = Arr.filter(state.files, (_, index) => detectedFiles[index]?.lossy !== true);
    return { model: upload(state.provider, remaining, state.picker, state.predecessor) };
  },
  AcceptLossy: () =>
    state._tag === "Lossy" && hasImportSelection(state.include)
      ? { model: { ...state, _tag: "Preview", details: "closed", failure: null } }
      : { model: state },
  SetDetails: ({ details }) =>
    state._tag === "Preview" ? { model: { ...state, details } } : { model: state },
  Include: ({ category }) =>
    state._tag === "Preview"
      ? { model: { ...state, include: toggleImportCategory(state.include, category) } }
      : { model: state },
  Execute: () => {
    if (
      state._tag !== "Preview" ||
      !hasImportSelection(state.include) ||
      !Arr.isReadonlyArrayNonEmpty(state.files)
    )
      return { model: state };
    const { provider, files, picker, inspection, include, predecessor } = state;
    const runningModel =
      predecessor === undefined
        ? { _tag: "Running" as const, provider, files, picker, inspection, include }
        : { _tag: "Running" as const, provider, files, picker, inspection, include, predecessor };
    return {
      model: runningModel,
      commands: [
        preparedExecuteCommand({
          workspaceId,
          storageKey: importRecoveryKey({ ctx, workspaceId }),
          provider,
          files,
          include,
          predecessor: predecessor ?? null,
        }),
      ],
    };
  },
});

const executionOutcomeHandlers = (
  state: Wizard,
): Pick<
  Handlers,
  | "Executed"
  | "PrepareFailed"
  | "ExecuteUnconfirmed"
  | "ExecuteFailed"
  | "RestoredPending"
  | "NoPending"
> => ({
  Executed: ({ result, handle }) => {
    if (state._tag !== "Running") return { model: state };
    if (isImportConfirmedComplete(result.outcome)) {
      const resolvedHandle = handle ?? state.handle;
      return {
        model:
          resolvedHandle === undefined
            ? { _tag: "Done", result }
            : { _tag: "Done", result, handle: resolvedHandle },
      };
    }
    const outcome = result.outcome ?? null;
    return {
      model: {
        _tag: "Outcome",
        handle: handle ?? state.handle ?? null,
        provider: state.provider,
        status: outcome,
        requestId: outcome?.reference ?? null,
        delivery: "response_received",
        statusLookupError: null,
        fallbackReason: outcome?.reason ?? null,
        recovered: false,
        checking: false,
        copyFeedback: "idle",
        preview: reviewSnapshot(state),
        warnings: outcome?.warnings ?? result.warnings,
      },
    };
  },
  PrepareFailed: ({ failure, reason }) =>
    state._tag === "Running"
      ? {
          model: {
            ...reviewSnapshot(state),
            _tag: "Preview",
            details: "closed",
            failure,
            failureReason: reason,
            copyFeedback: "idle",
          },
        }
      : { model: state },
  ExecuteUnconfirmed: ({
    handle,
    status,
    requestId,
    delivery,
    statusLookupError,
    fallbackReason,
  }) => {
    if (state._tag !== "Running") return { model: state };
    if (statusLookupError === "forbidden") return { model: forbiddenOutcome() };
    return {
      model: {
        _tag: "Outcome",
        handle,
        provider: state.provider,
        status,
        requestId,
        delivery,
        statusLookupError,
        fallbackReason,
        rejectedBeforeAdmission: isConfirmedImportRejection({ delivery, fallbackReason }),
        recovered: false,
        checking: false,
        copyFeedback: "idle",
        preview: reviewSnapshot(state),
        warnings: status?.warnings ?? state.inspection.preview.warnings,
      },
    };
  },
  ExecuteFailed: ({ failure }) =>
    state._tag === "Running"
      ? {
          model: {
            _tag: "Outcome",
            handle: state.handle ?? null,
            provider: state.provider,
            status: null,
            requestId: failure.requestId,
            delivery: failure.delivery ?? "response_received",
            statusLookupError: null,
            fallbackReason: null,
            recovered: false,
            checking: false,
            copyFeedback: "idle",
            preview: reviewSnapshot(state),
            warnings: state.inspection.preview.warnings,
          },
        }
      : { model: state },
  RestoredPending: ({
    after,
    multiple,
    rejectedBeforeAdmission,
    dismissed,
    handle,
    provider,
    status,
    requestId,
    delivery,
    statusLookupError,
  }) => {
    if (
      after === undefined
        ? state._tag !== "Choose"
        : state._tag !== "Outcome" || state.handle !== after
    )
      return { model: state };
    if (statusLookupError === "forbidden") return { model: forbiddenOutcome() };
    return {
      model: {
        _tag: "Outcome",
        handle,
        provider,
        status,
        requestId,
        delivery,
        statusLookupError,
        fallbackReason: null,
        recovered: true,
        multiple: multiple ?? false,
        rejectedBeforeAdmission: rejectedBeforeAdmission ?? false,
        dismissed: dismissed ?? [],
        checking: false,
        copyFeedback: "idle",
        preview: null,
        warnings: status?.warnings ?? [],
      },
    };
  },
  NoPending: () => ({ model: state }),
});

const statusOutcomeHandlers = (
  state: Wizard,
  ctx: PageContext,
  workspaceId: WorkspaceId,
): Pick<
  Handlers,
  | "CheckStatus"
  | "StatusChecked"
  | "StatusCheckFailed"
  | "ReturnToPreview"
  | "StartCorrection"
  | "CopyReference"
  | "CopiedReference"
  | "NextPending"
  | "DismissOutcome"
  | "Restart"
> => ({
  CheckStatus: () => checkStatusReturn(state, ctx, workspaceId),
  StatusChecked: ({ reference, status }) =>
    matchesStatusCheck(state, reference)
      ? {
          model: {
            ...state,
            status,
            checking: false,
            statusLookupError: null,
            warnings: status.warnings ?? state.warnings,
          },
        }
      : { model: state },
  StatusCheckFailed: ({ reference, error, requestId }) => {
    if (!matchesStatusCheck(state, reference)) return { model: state };
    if (error === "forbidden") return { model: forbiddenOutcome() };
    // Withhold prior counts, reasons, warnings, and references while reauthorization is unavailable.
    return {
      model: {
        ...state,
        status: null,
        requestId,
        delivery: null,
        fallbackReason: null,
        warnings: [],
        checking: false,
        statusLookupError: error,
        copyFeedback: "idle",
      },
    };
  },
  ReturnToPreview: () => returnToPreviewReturn(state, ctx, workspaceId),
  StartCorrection: () => startCorrectionReturn(state, ctx, workspaceId),
  CopyReference: ({ reference }) => ({
    model: applyCopyFeedback(state, "idle"),
    commands: [copyReferenceCommand(reference)],
  }),
  CopiedReference: ({ copied }) => ({
    model: applyCopyFeedback(state, copied ? "copied" : "failed"),
  }),
  NextPending: () => {
    const storageKey = importRecoveryKey({ ctx, workspaceId });
    if (
      state._tag !== "Outcome" ||
      state.multiple !== true ||
      state.handle === null ||
      storageKey === null
    )
      return { model: state };
    return {
      model: state,
      commands: [
        nextSavedCommand({
          workspaceId,
          storageKey,
          after: state.handle,
          dismissed: state.dismissed ?? [],
        }),
      ],
    };
  },
  DismissOutcome: () =>
    state._tag === "Outcome" && canDismissImportOutcome(state)
      ? {
          model: { _tag: "Choose" },
          commands: [
            dismissPendingImportCommand({
              storageKey: importRecoveryKey({ ctx, workspaceId }),
              handle: state.handle,
              workspaceId,
              restoreNext: state.handle !== null,
              dismissed: state.dismissed ?? [],
            }),
          ],
        }
      : { model: state },
  Restart: () => ({ model: state._tag === "Done" ? { _tag: "Choose" } : state }),
});

const updateImportImpl = (
  state: Wizard,
  message: ImportMessage,
  ctx: PageContext,
  workspaceId: WorkspaceId | undefined,
): Return => {
  if (!canOpenImport(ctx) || workspaceId === undefined) return { model: state };
  return ImportMessage.match(message, {
    ...uploadHandlers(state, workspaceId),
    ...reviewHandlers(state, ctx, workspaceId),
    ...executionOutcomeHandlers(state),
    ...statusOutcomeHandlers(state, ctx, workspaceId),
  });
};

export const updateImport: {
  (
    message: ImportMessage,
    ctx: PageContext,
    workspaceId: WorkspaceId | undefined,
  ): (state: Wizard) => Return;
  (
    state: Wizard,
    message: ImportMessage,
    ctx: PageContext,
    workspaceId: WorkspaceId | undefined,
  ): Return;
} = Fn.dual(4, updateImportImpl);

const importCommand = <A, E>(
  name: string,
  files: readonly [File, ...File[]],
  call: (client: Client, files: readonly [ImportFile, ...ImportFile[]]) => Effect.Effect<A, E>,
  onSuccess: (data: A) => ImportMessage,
  onFailure: (failure: Failure) => ImportMessage,
) =>
  apiCommand(
    ImportMessage,
    name,
    Effect.forEach(files, readTextFile, { concurrency: 1 }).pipe(
      Effect.flatMap((payload) => request((client) => call(client, payload), onSuccess, onFailure)),
      Effect.catch((failure) => Effect.succeed(onFailure(failure))),
    ),
  );

const defaultSelection = (inspection: ImportInspection): ImportSelection => {
  const counts = inspection.preview;
  const contacts = counts.contactsTotal > 0;
  const documents = contacts && counts.invoicesCount + counts.proformasCount > 0;
  const expenses = counts.expensesCount > 0;
  return {
    contacts,
    documents,
    expenses,
    payments: counts.paymentsCount > 0 && (documents || expenses),
  };
};

export const hasImportSelection = (include: ImportSelection): boolean =>
  include.contacts || include.documents || include.payments || include.expenses;

const reviewSnapshot = (state: Extract<Wizard, { _tag: "Running" }>) =>
  state.predecessor === undefined
    ? {
        provider: state.provider,
        files: state.files,
        picker: state.picker,
        inspection: state.inspection,
        include: state.include,
      }
    : {
        provider: state.provider,
        files: state.files,
        picker: state.picker,
        inspection: state.inspection,
        include: state.include,
        predecessor: state.predecessor,
      };

const forbiddenOutcome = (): Extract<Wizard, { _tag: "Outcome" }> => ({
  _tag: "Outcome",
  handle: null,
  provider: null,
  status: null,
  requestId: null,
  delivery: null,
  statusLookupError: "forbidden",
  fallbackReason: null,
  recovered: false,
  checking: false,
  copyFeedback: "idle",
  preview: null,
  warnings: [],
});

const applyCopyFeedback = (state: Wizard, feedback: CopyFeedback): Wizard => {
  if (state._tag === "Outcome" || state._tag === "Preview" || state._tag === "Done") {
    return { ...state, copyFeedback: feedback };
  }
  return state;
};

type Outcome = Extract<Wizard, { _tag: "Outcome" }>;
const statusReference = (state: Outcome) =>
  state.handle ?? state.status?.attemptId ?? state.status?.reference ?? state.requestId;
const matchesStatusCheck = (state: Wizard, reference: string): state is Outcome =>
  state._tag === "Outcome" && state.checking && statusReference(state) === reference;

const checkStatusReturn = (state: Wizard, ctx: PageContext, workspaceId: WorkspaceId): Return => {
  if (state._tag !== "Outcome" || state.checking || state.statusLookupError === "forbidden") {
    return { model: state };
  }
  const reference = statusReference(state);
  if (reference === null) return { model: state };
  return {
    model: { ...state, checking: true, statusLookupError: null },
    commands: [
      checkImportStatusCommand({
        workspaceId,
        storageKey: importRecoveryKey({ ctx, workspaceId }),
        reference,
        handle: state.handle,
      }),
    ],
  };
};

const returnToPreviewReturn = (
  state: Wizard,
  ctx: PageContext,
  workspaceId: WorkspaceId,
): Return => {
  if (state._tag !== "Outcome" || state.preview === null || !canReturnToImportPreview(state)) {
    return { model: state };
  }
  const predecessor = correctionPredecessorOf(state.status) ?? state.preview.predecessor ?? null;
  return {
    commands: [
      dismissPendingImportCommand({
        storageKey: importRecoveryKey({ ctx, workspaceId }),
        handle: state.handle,
      }),
    ],
    model: {
      ...state.preview,
      _tag: "Preview",
      predecessor,
      details: "closed",
      failure: null,
      failureReason: null,
      copyFeedback: "idle",
    },
  };
};

const startCorrectionReturn = (
  state: Wizard,
  ctx: PageContext,
  workspaceId: WorkspaceId,
): Return => {
  if (state._tag === "Outcome" && state.statusLookupError !== "forbidden") {
    const predecessor = correctionPredecessorOf(state.status);
    if (predecessor === null || state.provider === null) return { model: state };
    return {
      model: upload(state.provider, [], 0, predecessor),
      commands: [
        dismissPendingImportCommand({
          storageKey: importRecoveryKey({ ctx, workspaceId }),
          handle: state.handle,
        }),
      ],
    };
  }
  if (state._tag === "Done") {
    const predecessor = correctionPredecessorOf(state.result.outcome ?? null);
    if (predecessor === null) return { model: state };
    return { model: upload(state.result.provider, [], 0, predecessor) };
  }
  return { model: state };
};

const upload = (
  provider: Extract<Wizard, { _tag: "Upload" }>["provider"],
  files: ReadonlyArray<File> = [],
  picker = 0,
  predecessor?: string | null,
): Extract<Wizard, { _tag: "Upload" }> =>
  predecessor === undefined || predecessor === null
    ? { _tag: "Upload", provider, files, picker, phase: "idle", failure: null }
    : { _tag: "Upload", provider, files, picker, predecessor, phase: "idle", failure: null };
