import type { WorkspaceId } from "@kvitbit/domain";
import { Api } from "@kvitbit/ui-port";
import { LocalStore, type LocalStoreService } from "@kvitbit/ui-port/local";
import {
  classifyImportStatusError,
  type ImportProvider,
  type ImportSelection,
  importFailureReasonCode,
  isConfirmedImportRejection,
  isImportConfirmedComplete,
  type PendingImportRecord,
  pendingImportStorageKey,
} from "@kvitbit/ui-port/view-models";
import * as Arr from "effect/Array";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import { type Client, type Failure, failureOf } from "../../app/api";
import { writeClipboard } from "../../app/browser";
import { apiCommand, type PageCommand } from "../../app/commands";
import type { PageContext } from "../../app/page";
import { readTextFile } from "../../app/text-file";
import { canOpenImport } from "./access";
import {
  hasLegacyCachedDetails,
  persistPreparedSlot,
  readAllPending,
  removePendingHandle,
  updateOpaquePending,
  upsertOpaquePending,
} from "./recovery-store";
import { ImportMessage } from "./state";

export const importRecoveryKey = ({
  ctx,
  workspaceId,
}: {
  readonly ctx: PageContext;
  readonly workspaceId: WorkspaceId;
}): string | null =>
  ctx.session._tag === "SignedIn" && ctx.session.user.id !== ""
    ? pendingImportStorageKey({ workspaceId, userId: ctx.session.user.id })
    : null;

export const preparedExecuteCommand = (input: {
  readonly workspaceId: WorkspaceId;
  readonly storageKey: string | null;
  readonly provider: ImportProvider;
  readonly files: readonly [File, ...File[]];
  readonly include: ImportSelection;
  readonly predecessor: string | null;
}): PageCommand<ImportMessage> =>
  apiCommand(ImportMessage, "Import.Execute", executePreparedImport(input));

export const checkImportStatusCommand = (input: {
  readonly workspaceId: WorkspaceId;
  readonly storageKey: string | null;
  readonly reference: string;
  readonly handle: string | null;
}): PageCommand<ImportMessage> =>
  apiCommand(
    ImportMessage,
    "Import.CheckStatus",
    Effect.gen(function* () {
      const store = yield* LocalStore;
      const checked = yield* callOnline(store, (client) =>
        client.imports.status({
          params: { workspaceId: input.workspaceId },
          payload: { reference: input.reference },
        }),
      );
      if (checked._tag === "Ok") {
        if (input.handle !== null) {
          yield* updatePendingAfterStatus(store, input.storageKey, input.handle, checked.value);
        }
        return ImportMessage.StatusChecked({ reference: input.reference, status: checked.value });
      }
      const lookupError = classifyImportStatusError(checked.error._tag);
      if (lookupError === "forbidden") {
        yield* clearOnForbidden(store, input.storageKey, input.handle);
        return ImportMessage.StatusCheckFailed({
          reference: input.reference,
          error: "forbidden",
          requestId: null,
        });
      }
      return ImportMessage.StatusCheckFailed({
        reference: input.reference,
        error: lookupError,
        requestId: Api.describeError(checked.error).requestId,
      });
    }),
  );

export const restorePendingImportCommand = ({
  ctx,
  workspaceId,
}: {
  readonly ctx: PageContext;
  readonly workspaceId: WorkspaceId;
}): PageCommand<ImportMessage> | null => {
  if (!canOpenImport(ctx)) return null;
  const storageKey = importRecoveryKey({ ctx, workspaceId });
  if (storageKey === null) return null;
  return apiCommand(
    ImportMessage,
    "Import.RestorePending",
    LocalStore.pipe(Effect.flatMap((store) => restoreNextPending(store, workspaceId, storageKey))),
  );
};

export const dismissPendingImportCommand = ({
  storageKey,
  handle,
  workspaceId,
  restoreNext = false,
  dismissed = [],
}: {
  readonly storageKey: string | null;
  readonly handle: string | null;
  readonly workspaceId?: WorkspaceId | undefined;
  readonly dismissed?: readonly string[];
  readonly restoreNext?: boolean | undefined;
}): PageCommand<ImportMessage> =>
  apiCommand(
    ImportMessage,
    "Import.DismissOutcome",
    Effect.gen(function* () {
      const store = yield* LocalStore;
      yield* removePendingHandle({ store, storageKey, handle });
      if (restoreNext && handle !== null && workspaceId !== undefined && storageKey !== null) {
        return yield* restoreNextPending(store, workspaceId, storageKey, [...dismissed, handle]);
      }
      return ImportMessage.NoPending();
    }),
  );

export const copyReferenceCommand = (reference: string): PageCommand<ImportMessage> =>
  apiCommand(
    ImportMessage,
    "Import.CopyReference",
    writeClipboard(reference).pipe(
      Effect.map((copied) => ImportMessage.CopiedReference({ copied })),
    ),
  );

const forbiddenRestoredPending = (after?: string) =>
  ImportMessage.RestoredPending({
    after,
    handle: null,
    provider: null,
    status: null,
    requestId: null,
    delivery: null,
    statusLookupError: "forbidden",
  });

export const nextSavedCommand = (input: {
  workspaceId: WorkspaceId;
  storageKey: string;
  after: string;
  dismissed: readonly string[];
}) =>
  apiCommand(
    ImportMessage,
    "Import.NextPending",
    LocalStore.pipe(
      Effect.flatMap((store) =>
        restoreNextPending(
          store,
          input.workspaceId,
          input.storageKey,
          input.dismissed,
          input.after,
        ),
      ),
    ),
  );

const recoveryOrder = (
  candidates: readonly PendingImportRecord[],
  dismissed: readonly string[],
  after: string | undefined,
) => {
  // A read-only session can advance even when storage cleanup could not acquire a lock.
  const skipped = new Set(dismissed);
  const remaining = Arr.filter(candidates, (entry) => !skipped.has(entry.handle));
  const pivot = Arr.findFirstIndex(remaining, (entry) => entry.handle === after);
  return pivot._tag === "Some" ? Arr.rotate(remaining, -(pivot.value + 1)) : remaining;
};

const restoreNextPending = Effect.fn("Import.restoreNextPending")(function* (
  store: LocalStoreService,
  workspaceId: WorkspaceId,
  storageKey: string,
  dismissed: readonly string[] = [],
  after?: string,
) {
  const candidates = yield* readAllPending({ store, storageKey });
  let sawDenied = false;
  const ordered = recoveryOrder(candidates, dismissed, after);
  for (const pending of ordered) {
    const cursor = {
      multiple: ordered.length > 1,
      rejectedBeforeAdmission: pending.phase === "rejected",
      after,
    };
    const checked = yield* callOnline(store, (client) =>
      client.imports.status({
        params: { workspaceId },
        payload: { reference: pending.handle },
      }),
    );
    if (checked._tag === "Ok") {
      yield* updatePendingAfterStatus(store, storageKey, pending.handle, checked.value);
      return ImportMessage.RestoredPending({
        ...cursor,
        dismissed,
        handle: pending.handle,
        provider: pending.provider,
        status: checked.value,
        requestId: null,
        delivery: pending.delivery ?? null,
        statusLookupError: null,
      });
    }
    const lookupError = classifyImportStatusError(checked.error._tag);
    if (lookupError === "forbidden") {
      yield* clearOnForbidden(store, storageKey, pending.handle);
      sawDenied = true;
      continue;
    }
    // Withhold all historic counts, reasons, delivery causes, and references until reauthorized.
    if (hasLegacyCachedDetails(pending)) {
      yield* upsertOpaquePending({ store, storageKey, record: pending });
    }
    return ImportMessage.RestoredPending({
      ...cursor,
      dismissed,
      handle: pending.handle,
      provider: pending.provider,
      status: null,
      requestId: Api.describeError(checked.error).requestId,
      delivery: null,
      statusLookupError: lookupError,
    });
  }
  return sawDenied ? forbiddenRestoredPending(after) : ImportMessage.NoPending();
});

const executePreparedImport = Effect.fn("Import.executePrepared")(function* ({
  workspaceId,
  storageKey,
  provider,
  files,
  include,
  predecessor,
}: {
  readonly workspaceId: WorkspaceId;
  readonly storageKey: string | null;
  readonly provider: ImportProvider;
  readonly files: readonly [File, ...File[]];
  readonly include: ImportSelection;
  readonly predecessor: string | null;
}) {
  if (storageKey === null) {
    return ImportMessage.PrepareFailed({
      failure: localStorageFailure(),
      reason: "local_storage",
    });
  }
  const readFiles = yield* Effect.result(Effect.forEach(files, readTextFile, { concurrency: 1 }));
  if (readFiles._tag === "Failure") {
    return ImportMessage.PrepareFailed({ failure: readFiles.failure, reason: "unknown" });
  }
  const payloadFiles = readFiles.success;
  const store = yield* LocalStore;
  const basePayload =
    predecessor !== null
      ? { provider, files: payloadFiles, include, predecessor }
      : { provider, files: payloadFiles, include };

  const prepared = yield* callOnline(store, (client) =>
    client.imports.prepare({
      params: { workspaceId },
      payload: basePayload,
    }),
  );
  if (prepared._tag === "Err") {
    return ImportMessage.PrepareFailed({
      failure: failureOf(prepared.error),
      reason: importFailureReasonCode(prepared.error),
    });
  }
  const handle = prepared.value.handle;

  // Verify the server handle is durably stored in its own slot before submitting execution.
  const persisted = yield* persistPreparedSlot({
    store,
    storageKey,
    record: {
      handle,
      provider,
      include,
      phase: "prepared",
      updatedAt: yield* currentIso,
    },
  });
  if (!persisted) {
    return ImportMessage.PrepareFailed({
      failure: localStorageFailure(),
      reason: "local_storage",
    });
  }

  const executed = yield* callOnline(store, (client) =>
    client.imports.execute({
      params: { workspaceId },
      payload: { ...basePayload, handle },
    }),
  );
  if (executed._tag === "Ok") {
    return yield* settleExecuteSuccess(store, storageKey, handle, executed.value);
  }

  return yield* handleExecuteFailure({
    store,
    workspaceId,
    storageKey,
    handle,
    provider,
    include,
    error: executed.error,
  });
});

const settleExecuteSuccess = Effect.fn("Import.settleExecuteSuccess")(function* (
  store: LocalStoreService,
  storageKey: string,
  handle: string,
  result: Extract<ImportMessage, { _tag: "Executed" }>["result"],
) {
  if (isImportConfirmedComplete(result.outcome)) {
    yield* removePendingHandle({ store, storageKey, handle });
  } else if (result.outcome !== undefined) {
    yield* updatePendingAfterStatus(store, storageKey, handle, result.outcome);
  }
  return ImportMessage.Executed({ result, handle });
});

const handleExecuteFailure = Effect.fn("Import.handleExecuteFailure")(function* ({
  store,
  workspaceId,
  storageKey,
  handle,
  provider,
  include,
  error,
}: {
  readonly store: LocalStoreService;
  readonly workspaceId: WorkspaceId;
  readonly storageKey: string | null;
  readonly handle: string;
  readonly provider: ImportProvider;
  readonly include: ImportSelection;
  readonly error: Api.UiError;
}) {
  const delivery = Api.deliveryObservationOf(error);
  const requestId = Api.describeError(error).requestId;
  const fallbackReason = importFailureReasonCode(error);
  const updatedAt = yield* currentIso;

  yield* upsertOpaquePending({
    store,
    storageKey,
    record: {
      handle,
      provider,
      include,
      phase: isConfirmedImportRejection({ delivery, fallbackReason }) ? "rejected" : "submitted",
      updatedAt,
      delivery,
    },
  });

  const checked = yield* callOnline(store, (client) =>
    client.imports.status({
      params: { workspaceId },
      payload: { reference: handle },
    }),
  );

  if (checked._tag === "Ok") {
    const status = checked.value;
    yield* updatePendingAfterStatus(store, storageKey, handle, status);
    return ImportMessage.ExecuteUnconfirmed({
      handle,
      status,
      requestId,
      delivery,
      statusLookupError: null,
      fallbackReason,
    });
  }

  const lookupError = classifyImportStatusError(checked.error._tag);
  if (lookupError === "forbidden") {
    yield* clearOnForbidden(store, storageKey, handle);
    return ImportMessage.ExecuteUnconfirmed({
      handle: null,
      status: null,
      requestId: null,
      delivery: null,
      statusLookupError: "forbidden",
      fallbackReason: null,
    });
  }

  return ImportMessage.ExecuteUnconfirmed({
    handle,
    status: null,
    requestId: requestId ?? Api.describeError(checked.error).requestId,
    delivery,
    statusLookupError: lookupError,
    fallbackReason,
  });
});

const updatePendingAfterStatus = Effect.fn("Import.updatePendingAfterStatus")(function* (
  store: LocalStoreService,
  key: string | null,
  handle: string,
  status: NonNullable<Extract<ImportMessage, { _tag: "StatusChecked" }>["status"]>,
) {
  if (isImportConfirmedComplete(status)) {
    yield* removePendingHandle({ store, storageKey: key, handle });
    return;
  }
  yield* updateOpaquePending({ store, storageKey: key, handle, updatedAt: status.updatedAt });
});

const clearOnForbidden = (
  store: LocalStoreService,
  key: string | null,
  handle: string | null,
): Effect.Effect<void> => removePendingHandle({ store, storageKey: key, handle });

const currentIso = Clock.currentTimeMillis.pipe(
  Effect.map((millis) => DateTime.formatIso(DateTime.makeUnsafe(millis))),
);

const localStorageFailure = (): Failure => ({
  tag: "StorageUnavailable",
  surface: "banner",
  text: { key: "error.unknown" },
  issues: [],
  retryable: false,
  staleRevision: false,
  freshBotProof: false,
  requestId: null,
});

type CallOutcome<A> =
  | { readonly _tag: "Ok"; readonly value: A }
  | { readonly _tag: "Err"; readonly error: Api.UiError };

const callOnline = <A, E>(
  store: LocalStoreService,
  call: (client: Client) => Effect.Effect<A, E>,
): Effect.Effect<CallOutcome<A>> =>
  store.online(call).pipe(
    Effect.map((value): CallOutcome<A> => ({ _tag: "Ok", value })),
    Effect.catchCause((cause) =>
      Effect.succeed<CallOutcome<A>>({ _tag: "Err", error: Api.fromCause(cause) }),
    ),
  );
