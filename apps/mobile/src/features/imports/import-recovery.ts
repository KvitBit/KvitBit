import type { WorkspaceId } from "@kvitbit/domain/contract";
import {
  type DeliveryObservation,
  deliveryObservationOf,
  describeError,
  inWorkspace,
  type UiError,
} from "@kvitbit/ui-port/api";
import {
  classifyImportStatusError,
  decodePendingImport,
  encodePendingImport,
  type ImportFile,
  type ImportProvider,
  type ImportResult,
  type ImportSelection,
  type ImportStatusLookupError,
  type ImportStatusView,
  importFailureReasonCode,
  isImportConfirmedComplete,
  type PendingImportRecord,
  pendingImportStorageKey,
} from "@kvitbit/ui-port/view-models";
import type * as Arr from "effect/Array";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import type { KeyValueStorage } from "../../platform/key-value-storage";
import type { ApiRunner } from "../../runtime/api-runtime";

export interface PreAdmissionFailure {
  readonly requestId: string | null;
  readonly delivery: DeliveryObservation;
  readonly reason: string;
}

export type PreparedExecuteOutcome =
  | { readonly _tag: "PreAdmissionFailed"; readonly failure: PreAdmissionFailure }
  | { readonly _tag: "Completed"; readonly result: ImportResult }
  | {
      readonly _tag: "Outcome";
      readonly handle: string;
      readonly status: ImportStatusView | null;
      readonly requestId: string | null;
      readonly delivery: DeliveryObservation;
      readonly statusLookupError: ImportStatusLookupError | null;
      readonly fallbackReason: string | null;
      readonly warnings: ImportResult["warnings"];
    };

export const importRecoverySlot = (workspaceId: WorkspaceId): string =>
  pendingImportStorageKey({ workspaceId });

export const runPreparedNativeExecute = Effect.fn("imports.runPreparedNativeExecute")(
  function* (input: {
    readonly api: ApiRunner;
    readonly storage: KeyValueStorage;
    readonly workspaceId: WorkspaceId;
    readonly provider: ImportProvider;
    readonly files: Arr.NonEmptyReadonlyArray<ImportFile>;
    readonly include: ImportSelection;
    readonly previewWarnings: ImportResult["warnings"];
  }) {
    const slot = importRecoverySlot(input.workspaceId);
    const prepared = yield* Effect.promise(() =>
      input.api.run((client) =>
        client.imports.prepare({
          params: inWorkspace(input.workspaceId),
          payload: { provider: input.provider, files: input.files, include: input.include },
        }),
      ),
    );

    if (prepared._tag !== "Ok") {
      return preAdmissionFailure(prepared.error);
    }
    const handle = prepared.value.handle;

    // Persist the server handle before submitting execute so restart or disconnect can recover.
    yield* writePendingImport({
      storage: input.storage,
      slot,
      record: {
        handle,
        provider: input.provider,
        include: input.include,
        phase: "prepared",
        updatedAt: yield* currentIso,
      },
    });

    const executed = yield* Effect.promise(() =>
      input.api.run((client) =>
        client.imports.execute({
          params: inWorkspace(input.workspaceId),
          payload: { provider: input.provider, files: input.files, include: input.include, handle },
        }),
      ),
    );

    if (executed._tag === "Ok") {
      return yield* settleNativeExecuteSuccess({
        storage: input.storage,
        slot,
        handle,
        result: executed.value,
      });
    }

    return yield* handleNativeExecuteFailure({
      ...input,
      slot,
      handle,
      error: executed.error,
    });
  },
);

export const readPendingImport = ({
  storage,
  slot,
}: {
  readonly storage: KeyValueStorage;
  readonly slot: string;
}) =>
  storage.get(slot).pipe(
    Effect.map((raw) => raw.pipe(Option.flatMap(decodePendingImport), Option.getOrNull)),
    Effect.orElseSucceed(() => null),
  );

const writePendingImport = ({
  storage,
  slot,
  record,
}: {
  readonly storage: KeyValueStorage;
  readonly slot: string;
  readonly record: PendingImportRecord;
}) =>
  Option.match(encodePendingImport(record), {
    onNone: () => Effect.void,
    onSome: (json) => Effect.ignore(storage.set(slot, json)),
  });

export const clearPendingImport = Effect.fn("imports.clearPending")(function* ({
  storage,
  slot,
  handle,
}: {
  readonly storage: KeyValueStorage;
  readonly slot: string;
  readonly handle: string | null;
}) {
  if (handle === null) {
    yield* Effect.ignore(storage.remove(slot));
    return;
  }
  const existing = yield* readPendingImport({ storage, slot });
  if (existing === null || existing.handle === handle) {
    yield* Effect.ignore(storage.remove(slot));
  }
});

export const updatePendingAfterStatus = Effect.fn("imports.updatePendingAfterStatus")(function* ({
  storage,
  slot,
  handle,
  status,
}: {
  readonly storage: KeyValueStorage;
  readonly slot: string;
  readonly handle: string;
  readonly status: ImportStatusView;
}) {
  if (isImportConfirmedComplete(status)) {
    yield* clearPendingImport({ storage, slot, handle });
    return;
  }
  const existing = yield* readPendingImport({ storage, slot });
  if (existing === null || existing.handle !== handle) return;
  const next: PendingImportRecord =
    status.attemptId === undefined
      ? {
          ...existing,
          phase: "submitted",
          updatedAt: status.updatedAt,
          reference: status.reference,
          status,
        }
      : {
          ...existing,
          phase: "submitted",
          updatedAt: status.updatedAt,
          reference: status.reference,
          attemptId: status.attemptId,
          status,
        };
  yield* writePendingImport({ storage, slot, record: next });
});

const currentIso = Clock.currentTimeMillis.pipe(
  Effect.map((millis) => DateTime.formatIso(DateTime.makeUnsafe(millis))),
);

const preAdmissionFailure = (error: UiError): PreparedExecuteOutcome => ({
  _tag: "PreAdmissionFailed",
  failure: {
    requestId: describeError(error).requestId,
    delivery: deliveryObservationOf(error),
    reason: importFailureReasonCode(error),
  },
});

const settleNativeExecuteSuccess = Effect.fn("imports.settleNativeExecuteSuccess")(function* ({
  storage,
  slot,
  handle,
  result,
}: {
  readonly storage: KeyValueStorage;
  readonly slot: string;
  readonly handle: string;
  readonly result: ImportResult;
}) {
  if (isImportConfirmedComplete(result.outcome)) {
    yield* clearPendingImport({ storage, slot, handle });
    const completed: PreparedExecuteOutcome = { _tag: "Completed", result };
    return completed;
  }
  const outcome = result.outcome ?? null;
  if (outcome !== null) {
    yield* updatePendingAfterStatus({ storage, slot, handle, status: outcome });
  }
  const partial: PreparedExecuteOutcome = {
    _tag: "Outcome",
    handle,
    status: outcome,
    requestId: outcome?.reference ?? null,
    delivery: "response_received",
    statusLookupError: null,
    fallbackReason: outcome?.reason ?? null,
    warnings: result.warnings,
  };
  return partial;
});

const handleNativeExecuteFailure = Effect.fn("imports.handleNativeExecuteFailure")(function* ({
  api,
  storage,
  workspaceId,
  provider,
  include,
  previewWarnings,
  slot,
  handle,
  error,
}: {
  readonly api: ApiRunner;
  readonly storage: KeyValueStorage;
  readonly workspaceId: WorkspaceId;
  readonly provider: ImportProvider;
  readonly include: ImportSelection;
  readonly previewWarnings: ImportResult["warnings"];
  readonly slot: string;
  readonly handle: string;
  readonly error: UiError;
}) {
  const delivery = deliveryObservationOf(error);
  const requestId = describeError(error).requestId;
  const fallbackReason = importFailureReasonCode(error);
  const submittedAt = yield* currentIso;
  const submittedRecord: PendingImportRecord =
    requestId === null
      ? { handle, provider, include, phase: "submitted", updatedAt: submittedAt, delivery }
      : {
          handle,
          provider,
          include,
          phase: "submitted",
          updatedAt: submittedAt,
          reference: requestId,
          delivery,
        };
  yield* writePendingImport({ storage, slot, record: submittedRecord });

  const checked = yield* Effect.promise(() =>
    api.run((client) =>
      client.imports.status({
        params: inWorkspace(workspaceId),
        payload: { reference: handle },
      }),
    ),
  );

  if (checked._tag === "Ok") {
    yield* updatePendingAfterStatus({ storage, slot, handle, status: checked.value });
    const verified: PreparedExecuteOutcome = {
      _tag: "Outcome",
      handle,
      status: checked.value,
      requestId,
      delivery,
      statusLookupError: null,
      fallbackReason,
      warnings: previewWarnings,
    };
    return verified;
  }

  const unconfirmed: PreparedExecuteOutcome = {
    _tag: "Outcome",
    handle,
    status: null,
    requestId: requestId ?? describeError(checked.error).requestId,
    delivery,
    statusLookupError: classifyImportStatusError(checked.error._tag),
    fallbackReason,
    warnings: previewWarnings,
  };
  return unconfirmed;
});
