import type { WorkspaceId } from "@kvitbit/domain";
import { Api } from "@kvitbit/ui-port";
import { LocalStore, type LocalStoreService } from "@kvitbit/ui-port/local";
import {
  classifyImportStatusError,
  decodePendingImport,
  encodePendingImport,
  type ImportProvider,
  type ImportSelection,
  importFailureReasonCode,
  isImportConfirmedComplete,
  type PendingImportRecord,
  pendingImportStorageKey,
} from "@kvitbit/ui-port/view-models";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { type Client, failureOf } from "../../app/api";
import { writeClipboard } from "../../app/browser";
import { apiCommand, type PageCommand } from "../../app/commands";
import type { PageContext } from "../../app/page";
import { readTextFile } from "../../app/text-file";
import { canOpenImport } from "./access";
import { ImportMessage } from "./state";

const currentIso = Clock.currentTimeMillis.pipe(
  Effect.map((millis) => DateTime.formatIso(DateTime.makeUnsafe(millis))),
);

export const importRecoveryKey = ({
  ctx,
  workspaceId,
}: {
  readonly ctx: PageContext;
  readonly workspaceId: WorkspaceId;
}): string =>
  pendingImportStorageKey({
    workspaceId,
    userId: ctx.session._tag === "SignedIn" ? ctx.session.user.id : "",
  });

const readPending = (store: LocalStoreService, key: string) =>
  store.keyValue
    .get("local", key)
    .pipe(Effect.map((raw) => raw.pipe(Option.flatMap(decodePendingImport), Option.getOrNull)));

const writePending = (store: LocalStoreService, key: string, record: PendingImportRecord) =>
  Option.match(encodePendingImport(record), {
    onNone: () => Effect.void,
    onSome: (json) => store.keyValue.set("local", key, json),
  });

const clearPending = Effect.fn("Import.clearPending")(function* (
  store: LocalStoreService,
  key: string,
  handle: string | null,
) {
  if (handle === null) {
    yield* store.keyValue.remove("local", key);
    return;
  }
  const stored = yield* readPending(store, key);
  if (stored === null || stored.handle === handle) {
    yield* store.keyValue.remove("local", key);
  }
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

const updatePendingAfterStatus = Effect.fn("Import.updatePendingAfterStatus")(function* (
  store: LocalStoreService,
  key: string,
  handle: string,
  status: NonNullable<Extract<ImportMessage, { _tag: "StatusChecked" }>["status"]>,
) {
  if (isImportConfirmedComplete(status)) {
    yield* clearPending(store, key, handle);
    return;
  }
  const existing = yield* readPending(store, key);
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
  yield* writePending(store, key, next);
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
  readonly storageKey: string;
  readonly handle: string;
  readonly provider: ImportProvider;
  readonly include: ImportSelection;
  readonly error: Api.UiError;
}) {
  const delivery = Api.deliveryObservationOf(error);
  const requestId = Api.describeError(error).requestId;
  const fallbackReason = importFailureReasonCode(error);
  const updatedAt = yield* currentIso;

  const submittedRecord: PendingImportRecord =
    requestId === null
      ? {
          handle,
          provider,
          include,
          phase: "submitted",
          updatedAt,
          delivery,
        }
      : {
          handle,
          provider,
          include,
          phase: "submitted",
          updatedAt,
          reference: requestId,
          delivery,
        };
  yield* writePending(store, storageKey, submittedRecord);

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

  return ImportMessage.ExecuteUnconfirmed({
    handle,
    status: null,
    requestId: requestId ?? Api.describeError(checked.error).requestId,
    delivery,
    statusLookupError: classifyImportStatusError(checked.error._tag),
    fallbackReason,
  });
});

const executePreparedImport = Effect.fn("Import.executePrepared")(function* ({
  workspaceId,
  storageKey,
  provider,
  files,
  include,
}: {
  readonly workspaceId: WorkspaceId;
  readonly storageKey: string;
  readonly provider: ImportProvider;
  readonly files: readonly [File, ...File[]];
  readonly include: ImportSelection;
}) {
  const readFiles = yield* Effect.result(Effect.forEach(files, readTextFile, { concurrency: 1 }));
  if (readFiles._tag === "Failure") {
    return ImportMessage.PrepareFailed({ failure: readFiles.failure, reason: "unknown" });
  }
  const payloadFiles = readFiles.success;
  const store = yield* LocalStore;

  const prepared = yield* callOnline(store, (client) =>
    client.imports.prepare({
      params: { workspaceId },
      payload: { provider, files: payloadFiles, include },
    }),
  );
  if (prepared._tag === "Err") {
    return ImportMessage.PrepareFailed({
      failure: failureOf(prepared.error),
      reason: importFailureReasonCode(prepared.error),
    });
  }
  const handle = prepared.value.handle;

  // Persist the server handle before submitting execution so restart or disconnect can recover.
  yield* writePending(store, storageKey, {
    handle,
    provider,
    include,
    phase: "prepared",
    updatedAt: yield* currentIso,
  });

  const executed = yield* callOnline(store, (client) =>
    client.imports.execute({
      params: { workspaceId },
      payload: { provider, files: payloadFiles, include, handle },
    }),
  );
  if (executed._tag === "Ok") {
    const result = executed.value;
    if (isImportConfirmedComplete(result.outcome)) {
      yield* clearPending(store, storageKey, handle);
    } else if (result.outcome !== undefined) {
      yield* updatePendingAfterStatus(store, storageKey, handle, result.outcome);
    }
    return ImportMessage.Executed({ result });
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

export const preparedExecuteCommand = (input: {
  readonly workspaceId: WorkspaceId;
  readonly storageKey: string;
  readonly provider: ImportProvider;
  readonly files: readonly [File, ...File[]];
  readonly include: ImportSelection;
}): PageCommand<ImportMessage> =>
  apiCommand(ImportMessage, "Import.Execute", executePreparedImport(input));

export const checkImportStatusCommand = (input: {
  readonly workspaceId: WorkspaceId;
  readonly storageKey: string;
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
        return ImportMessage.StatusChecked({ status: checked.value });
      }
      return ImportMessage.StatusCheckFailed({
        error: classifyImportStatusError(checked.error._tag),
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
  return apiCommand(
    ImportMessage,
    "Import.RestorePending",
    Effect.gen(function* () {
      const store = yield* LocalStore;
      const pending = yield* readPending(store, storageKey);
      if (pending === null) return ImportMessage.NoPending();
      const checked = yield* callOnline(store, (client) =>
        client.imports.status({
          params: { workspaceId },
          payload: { reference: pending.handle },
        }),
      );
      if (checked._tag === "Ok") {
        yield* updatePendingAfterStatus(store, storageKey, pending.handle, checked.value);
        return ImportMessage.RestoredPending({
          handle: pending.handle,
          status: checked.value,
          requestId: pending.reference ?? null,
          delivery: pending.delivery ?? null,
          statusLookupError: null,
        });
      }
      return ImportMessage.RestoredPending({
        handle: pending.handle,
        status: pending.status ?? null,
        requestId: Api.describeError(checked.error).requestId ?? pending.reference ?? null,
        delivery: pending.delivery ?? null,
        statusLookupError: classifyImportStatusError(checked.error._tag),
      });
    }),
  );
};

export const dismissPendingImportCommand = ({
  storageKey,
  handle,
}: {
  readonly storageKey: string;
  readonly handle: string | null;
}): PageCommand<ImportMessage> =>
  apiCommand(
    ImportMessage,
    "Import.DismissOutcome",
    LocalStore.pipe(
      Effect.flatMap((store) => clearPending(store, storageKey, handle)),
      Effect.as(ImportMessage.NoPending()),
    ),
  );

export const copyReferenceCommand = (reference: string): PageCommand<ImportMessage> =>
  apiCommand(
    ImportMessage,
    "Import.CopyReference",
    writeClipboard(reference).pipe(
      Effect.map((copied) => ImportMessage.CopiedReference({ copied })),
    ),
  );
