import type { WorkspaceId } from "@kvitbit/domain";
import {
  type ImportFile,
  type ImportInspection,
  type ImportSelection,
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
  preparedExecuteCommand,
} from "./recovery";
import { type CopyFeedback, ImportMessage, type Wizard } from "./state";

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
    return { model: upload(state.provider, [...state.files, ...files], state.picker + 1) };
  },
  RemoveFile: ({ index }) =>
    state._tag === "Upload" && state.phase === "idle"
      ? {
          model: upload(
            state.provider,
            Arr.filter(state.files, (_, i) => i !== index),
            state.picker,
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
    const { provider, files, picker } = state;
    const review = { provider, files, picker, inspection, include: defaultSelection(inspection) };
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
        return { model: upload(state.provider, state.files, state.picker) };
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
    return { model: upload(state.provider, remaining, state.picker) };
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
    const { provider, files, picker, inspection, include } = state;
    return {
      model: { _tag: "Running", provider, files, picker, inspection, include },
      commands: [
        preparedExecuteCommand({
          workspaceId,
          storageKey: importRecoveryKey({ ctx, workspaceId }),
          provider,
          files,
          include,
        }),
      ],
    };
  },
});

const reviewSnapshot = (state: Extract<Wizard, { _tag: "Running" }>) => ({
  provider: state.provider,
  files: state.files,
  picker: state.picker,
  inspection: state.inspection,
  include: state.include,
});

const applyCopyFeedback = (state: Wizard, feedback: CopyFeedback): Wizard => {
  if (state._tag === "Outcome" || state._tag === "Preview" || state._tag === "Done") {
    return { ...state, copyFeedback: feedback };
  }
  return state;
};

const outcomeHandlers = (
  state: Wizard,
  ctx: PageContext,
  workspaceId: WorkspaceId,
): Omit<
  Handlers,
  keyof ReturnType<typeof uploadHandlers> | keyof ReturnType<typeof reviewHandlers>
> => ({
  Executed: ({ result }) => {
    if (state._tag !== "Running") return { model: state };
    if (isImportConfirmedComplete(result.outcome)) {
      return { model: { _tag: "Done", result } };
    }
    const outcome = result.outcome ?? null;
    return {
      model: {
        _tag: "Outcome",
        handle: state.handle ?? null,
        status: outcome,
        requestId: outcome?.reference ?? null,
        delivery: "response_received",
        statusLookupError: null,
        fallbackReason: outcome?.reason ?? null,
        recovered: false,
        checking: false,
        copyFeedback: "idle",
        preview: reviewSnapshot(state),
        warnings: result.warnings,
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
  }) =>
    state._tag === "Running"
      ? {
          model: {
            _tag: "Outcome",
            handle,
            status,
            requestId,
            delivery,
            statusLookupError,
            fallbackReason,
            recovered: false,
            checking: false,
            copyFeedback: "idle",
            preview: reviewSnapshot(state),
            warnings: state.inspection.preview.warnings,
          },
        }
      : { model: state },
  ExecuteFailed: ({ failure }) =>
    state._tag === "Running"
      ? {
          model: {
            _tag: "Outcome",
            handle: state.handle ?? null,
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
  RestoredPending: ({ handle, status, requestId, delivery, statusLookupError }) =>
    state._tag === "Choose"
      ? {
          model: {
            _tag: "Outcome",
            handle,
            status,
            requestId,
            delivery,
            statusLookupError,
            fallbackReason: null,
            recovered: true,
            checking: false,
            copyFeedback: "idle",
            preview: null,
            warnings: [],
          },
        }
      : { model: state },
  NoPending: () => ({ model: state }),
  CheckStatus: () => {
    if (state._tag !== "Outcome" || state.checking) return { model: state };
    const reference =
      state.handle ?? state.status?.attemptId ?? state.status?.reference ?? state.requestId;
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
  },
  StatusChecked: ({ status }) =>
    state._tag === "Outcome"
      ? {
          model: {
            ...state,
            status,
            checking: false,
            statusLookupError: null,
          },
        }
      : { model: state },
  StatusCheckFailed: ({ error, requestId }) =>
    state._tag === "Outcome"
      ? {
          model: {
            ...state,
            checking: false,
            statusLookupError: error,
            requestId: requestId ?? state.requestId,
          },
        }
      : { model: state },
  ReturnToPreview: () => {
    if (state._tag !== "Outcome" || state.preview === null || state.status?.state === "running") {
      return { model: state };
    }
    return {
      model: {
        ...state.preview,
        _tag: "Preview",
        details: "closed",
        failure: null,
        failureReason: null,
        copyFeedback: "idle",
      },
    };
  },
  CopyReference: ({ reference }) => ({
    model: applyCopyFeedback(state, "idle"),
    commands: [copyReferenceCommand(reference)],
  }),
  CopiedReference: ({ copied }) => ({
    model: applyCopyFeedback(state, copied ? "copied" : "failed"),
  }),
  DismissOutcome: () =>
    state._tag === "Outcome"
      ? {
          model: { _tag: "Choose" },
          commands: [
            dismissPendingImportCommand({
              storageKey: importRecoveryKey({ ctx, workspaceId }),
              handle: state.handle,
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
    ...outcomeHandlers(state, ctx, workspaceId),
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

const upload = (
  provider: Extract<Wizard, { _tag: "Upload" }>["provider"],
  files: ReadonlyArray<File> = [],
  picker = 0,
): Extract<Wizard, { _tag: "Upload" }> => ({
  _tag: "Upload",
  provider,
  files,
  picker,
  phase: "idle",
  failure: null,
});
