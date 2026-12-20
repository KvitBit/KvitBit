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
  sanitizePendingImportStatus,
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
  readonly delivery: DeliveryObservation | null;
  readonly reason: string;
}

export type PreparedExecuteOutcome =
  | { readonly _tag: "PreAdmissionFailed"; readonly failure: PreAdmissionFailure }
  | { readonly _tag: "Completed"; readonly result: ImportResult }
  | {
      readonly _tag: "Outcome";
      readonly handle: string | null;
      readonly provider: ImportProvider | null;
      readonly status: ImportStatusView | null;
      readonly requestId: string | null;
      readonly delivery: DeliveryObservation | null;
      readonly statusLookupError: ImportStatusLookupError | null;
      readonly fallbackReason: string | null;
      readonly warnings: ImportResult["warnings"];
    };

export const importRecoverySlot = ({
  userId,
  workspaceId,
}: {
  readonly userId: string | null | undefined;
  readonly workspaceId: WorkspaceId;
}): string | null =>
  userId !== undefined && userId !== null && userId !== ""
    ? pendingImportStorageKey({ userId, workspaceId })
    : null;

const localStoragePreAdmissionFailure = (): PreparedExecuteOutcome => ({
  _tag: "PreAdmissionFailed",
  failure: { requestId: null, delivery: null, reason: "local_storage" },
});

export const runPreparedNativeExecute = Effect.fn("imports.runPreparedNativeExecute")(
  function* (input: {
    readonly api: ApiRunner;
    readonly storage: KeyValueStorage;
    readonly userId: string | null;
    readonly workspaceId: WorkspaceId;
    readonly provider: ImportProvider;
    readonly files: Arr.NonEmptyReadonlyArray<ImportFile>;
    readonly include: ImportSelection;
    readonly predecessor: string | null;
    readonly previewWarnings: ImportResult["warnings"];
  }) {
    const slot = importRecoverySlot({ userId: input.userId, workspaceId: input.workspaceId });
    if (slot === null) {
      return localStoragePreAdmissionFailure();
    }
    const basePayload =
      input.predecessor !== null
        ? {
            provider: input.provider,
            files: input.files,
            include: input.include,
            predecessor: input.predecessor,
          }
        : { provider: input.provider, files: input.files, include: input.include };

    const prepared = yield* Effect.promise(() =>
      input.api.run((client) =>
        client.imports.prepare({
          params: inWorkspace(input.workspaceId),
          payload: basePayload,
        }),
      ),
    );

    if (prepared._tag !== "Ok") {
      return preAdmissionFailure(prepared.error);
    }
    const handle = prepared.value.handle;

    // Verify the server handle is durably stored before submitting execution.
    const persisted = yield* persistPendingImportStrict({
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
    if (!persisted) {
      return localStoragePreAdmissionFailure();
    }

    const executed = yield* Effect.promise(() =>
      input.api.run((client) =>
        client.imports.execute({
          params: inWorkspace(input.workspaceId),
          payload: { ...basePayload, handle },
        }),
      ),
    );

    if (executed._tag === "Ok") {
      return yield* settleNativeExecuteSuccess({
        storage: input.storage,
        slot,
        handle,
        provider: input.provider,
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
  readonly slot: string | null;
}) =>
  slot === null
    ? Effect.succeed(null)
    : storage.get(slot).pipe(
        Effect.map((raw) => raw.pipe(Option.flatMap(decodePendingImport), Option.getOrNull)),
        Effect.orElseSucceed(() => null),
      );

const writePendingImport = ({
  storage,
  slot,
  record,
}: {
  readonly storage: KeyValueStorage;
  readonly slot: string | null;
  readonly record: PendingImportRecord;
}) =>
  slot === null
    ? Effect.void
    : Option.match(encodePendingImport(record), {
        onNone: () => Effect.void,
        onSome: (json) => Effect.ignore(storage.set(slot, json)),
      });

const persistPendingImportStrict = Effect.fn("imports.persistPendingStrict")(function* ({
  storage,
  slot,
  record,
}: {
  readonly storage: KeyValueStorage;
  readonly slot: string | null;
  readonly record: PendingImportRecord;
}) {
  if (slot === null) return false;
  const encoded = encodePendingImport(record);
  if (Option.isNone(encoded)) return false;
  const written = yield* storage.set(slot, encoded.value).pipe(
    Effect.as(true),
    Effect.catchCause(() => Effect.succeed(false)),
  );
  if (!written) return false;
  const verified = yield* readPendingImport({ storage, slot });
  return verified !== null && verified.handle === record.handle;
});

export const clearPendingImport = Effect.fn("imports.clearPending")(function* ({
  storage,
  slot,
  handle,
}: {
  readonly storage: KeyValueStorage;
  readonly slot: string | null;
  readonly handle: string | null;
}) {
  if (slot === null) return;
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
  readonly slot: string | null;
  readonly handle: string;
  readonly status: ImportStatusView;
}) {
  if (isImportConfirmedComplete(status)) {
    yield* clearPendingImport({ storage, slot, handle });
    return;
  }
  const existing = yield* readPendingImport({ storage, slot });
  if (existing === null || existing.handle !== handle) return;
  const cachedStatus = sanitizePendingImportStatus(status);
  const next: PendingImportRecord =
    status.attemptId === undefined
      ? {
          ...existing,
          phase: "submitted",
          updatedAt: status.updatedAt,
          reference: status.reference,
          status: cachedStatus,
        }
      : {
          ...existing,
          phase: "submitted",
          updatedAt: status.updatedAt,
          reference: status.reference,
          attemptId: status.attemptId,
          status: cachedStatus,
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
  provider,
  result,
}: {
  readonly storage: KeyValueStorage;
  readonly slot: string;
  readonly handle: string;
  readonly provider: ImportProvider;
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
    provider,
    status: outcome,
    requestId: outcome?.reference ?? null,
    delivery: "response_received",
    statusLookupError: null,
    fallbackReason: outcome?.reason ?? null,
    warnings: outcome?.warnings ?? result.warnings,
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
      provider,
      status: checked.value,
      requestId,
      delivery,
      statusLookupError: null,
      fallbackReason,
      warnings: checked.value.warnings ?? previewWarnings,
    };
    return verified;
  }

  const lookupError = classifyImportStatusError(checked.error._tag);
  if (lookupError === "forbidden") {
    yield* clearPendingImport({ storage, slot, handle });
    const denied: PreparedExecuteOutcome = {
      _tag: "Outcome",
      handle: null,
      provider: null,
      status: null,
      requestId: null,
      delivery: null,
      statusLookupError: "forbidden",
      fallbackReason: null,
      warnings: [],
    };
    return denied;
  }

  const unconfirmed: PreparedExecuteOutcome = {
    _tag: "Outcome",
    handle,
    provider,
    status: null,
    requestId: requestId ?? describeError(checked.error).requestId,
    delivery,
    statusLookupError: lookupError,
    fallbackReason,
    warnings: previewWarnings,
  };
  return unconfirmed;
});
