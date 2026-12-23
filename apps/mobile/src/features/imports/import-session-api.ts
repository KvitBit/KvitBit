import type { ImportResolution, ImportSessionView } from "@kvitbit/api-contract";
import {
  ContactId,
  DocumentId,
  ExpenseId,
  type WorkspaceId,
  type WorkspaceSlug,
} from "@kvitbit/domain/contract";
import { inWorkspace } from "@kvitbit/ui-port/api";
import {
  type ImportFile,
  type ImportProvider,
  type ImportRecordLinkTarget,
  type ImportSelection,
  pendingImportStorageKey,
  type UnreadableFileIssue,
} from "@kvitbit/ui-port/view-models";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { randomUUID } from "expo-crypto";
import { navigate } from "../../navigation/routes";
import type { KeyValueStorage } from "../../platform/key-value-storage";
import type { ApiRunner } from "../../runtime/api-runtime";

/** Deletes the legacy device-local pending import key from ADR-0019 migration. */
export const clearLegacyPendingImport = ({
  storage,
  userId,
  workspaceId,
}: {
  readonly storage: KeyValueStorage;
  readonly userId: string | null;
  readonly workspaceId: WorkspaceId;
}): Effect.Effect<void> => {
  if (userId === null || userId === "") return Effect.void;
  const key = pendingImportStorageKey({ userId, workspaceId });
  return Effect.ignore(storage.remove(key));
};

export const makeImportRequestKey = (): string => `import-start:${randomUUID()}`;

export const openRecordTarget = ({
  ws,
  target,
}: {
  readonly ws: WorkspaceSlug;
  readonly target: ImportRecordLinkTarget;
}): void => {
  switch (target.kind) {
    case "document":
      navigate({ _tag: "Document", ws, id: DocumentId.make(target.id), tab: "preview" });
      return;
    case "document_payments":
      navigate({ _tag: "Document", ws, id: DocumentId.make(target.id), tab: "payments" });
      return;
    case "contact":
      navigate({ _tag: "Contact", ws, id: ContactId.make(target.id), mode: "view" });
      return;
    case "expense":
      navigate({ _tag: "Expense", ws, id: ExpenseId.make(target.id), mode: "view" });
      return;
  }
};

/** Resolves the `UnreadableFileIssue` for a file id, synthesizing one for valid files replaced via Unsupported. */
export const fileIssueForReplacement = ({
  session,
  fileId,
}: {
  readonly session: Pick<ImportSessionView, "open" | "files">;
  readonly fileId: string;
}): UnreadableFileIssue | null => {
  const existing = Arr.findFirst(
    session.open,
    (issue): issue is UnreadableFileIssue =>
      issue._tag === "UnreadableFile" && issue.fileId === fileId,
  );
  if (Option.isSome(existing)) return existing.value;
  const file = Arr.findFirst(session.files, (entry) => entry.id === fileId);
  if (Option.isNone(file)) return null;
  return {
    _tag: "UnreadableFile",
    fileId: file.value.id,
    fileName: file.value.name,
    reason: "incomplete",
    contents: file.value.contents,
  };
};

export const fetchSessions = ({
  api,
  workspaceId,
}: {
  readonly api: ApiRunner;
  readonly workspaceId: WorkspaceId;
}) =>
  Effect.promise(() =>
    api.run((client) => client.imports.listSessions({ params: inWorkspace(workspaceId) })),
  );

export const fetchSession = ({
  api,
  workspaceId,
  sessionId,
}: {
  readonly api: ApiRunner;
  readonly workspaceId: WorkspaceId;
  readonly sessionId: string;
}) =>
  Effect.promise(() =>
    api.run((client) => client.imports.getSession({ params: { workspaceId, sessionId } })),
  );

export const postStartSession = ({
  api,
  workspaceId,
  requestKey,
  provider,
  files,
  include,
}: {
  readonly api: ApiRunner;
  readonly workspaceId: WorkspaceId;
  readonly requestKey: string;
  readonly provider: ImportProvider;
  readonly files: Arr.NonEmptyReadonlyArray<ImportFile>;
  readonly include: ImportSelection;
}) =>
  Effect.promise(() =>
    api.run((client) =>
      client.imports.startSession({
        params: inWorkspace(workspaceId),
        payload: { requestKey, provider, files, include },
      }),
    ),
  );

export const postCheckSession = ({
  api,
  workspaceId,
  sessionId,
  resolutions,
}: {
  readonly api: ApiRunner;
  readonly workspaceId: WorkspaceId;
  readonly sessionId: string;
  readonly resolutions: Arr.NonEmptyReadonlyArray<ImportResolution>;
}) =>
  Effect.promise(() =>
    api.run((client) =>
      client.imports.checkSession({
        params: { workspaceId, sessionId },
        payload: { resolutions },
      }),
    ),
  );

export const postResolveSession = ({
  api,
  workspaceId,
  sessionId,
  revision,
  resolutions,
}: {
  readonly api: ApiRunner;
  readonly workspaceId: WorkspaceId;
  readonly sessionId: string;
  readonly revision: number;
  readonly resolutions: Arr.NonEmptyReadonlyArray<ImportResolution>;
}) =>
  Effect.promise(() =>
    api.run((client) =>
      client.imports.resolveSession({
        params: { workspaceId, sessionId },
        payload: { revision, resolutions },
      }),
    ),
  );

export const postPreviewSessionFile = ({
  api,
  workspaceId,
  sessionId,
  fileId,
  revision,
  file,
}: {
  readonly api: ApiRunner;
  readonly workspaceId: WorkspaceId;
  readonly sessionId: string;
  readonly fileId: string;
  readonly revision: number;
  readonly file: ImportFile;
}) =>
  Effect.promise(() =>
    api.run((client) =>
      client.imports.previewSessionFile({
        params: { workspaceId, sessionId, fileId },
        payload: { revision, file },
      }),
    ),
  );

export const postReplaceSessionFile = ({
  api,
  workspaceId,
  sessionId,
  fileId,
  revision,
  file,
}: {
  readonly api: ApiRunner;
  readonly workspaceId: WorkspaceId;
  readonly sessionId: string;
  readonly fileId: string;
  readonly revision: number;
  readonly file: ImportFile;
}) =>
  Effect.promise(() =>
    api.run((client) =>
      client.imports.replaceSessionFile({
        params: { workspaceId, sessionId, fileId },
        payload: { revision, file },
      }),
    ),
  );

export const postAbandonSession = ({
  api,
  workspaceId,
  sessionId,
  revision,
}: {
  readonly api: ApiRunner;
  readonly workspaceId: WorkspaceId;
  readonly sessionId: string;
  readonly revision: number;
}) =>
  Effect.promise(() =>
    api.run((client) =>
      client.imports.abandonSession({
        params: { workspaceId, sessionId },
        payload: { revision },
      }),
    ),
  );

export const postAcknowledgeSession = ({
  api,
  workspaceId,
  sessionId,
}: {
  readonly api: ApiRunner;
  readonly workspaceId: WorkspaceId;
  readonly sessionId: string;
}) =>
  Effect.promise(() =>
    api.run((client) => client.imports.acknowledgeSession({ params: { workspaceId, sessionId } })),
  );
