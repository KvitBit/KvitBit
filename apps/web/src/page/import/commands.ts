import { Subscription } from "@effect/ui";
import type { ImportResolution } from "@kvitbit/api-contract";
import type { Locale, WorkspaceId } from "@kvitbit/domain";
import { Api } from "@kvitbit/ui-port";
import { LocalStore, type LocalStoreService } from "@kvitbit/ui-port/local";
import {
  describeImportSessionError,
  type ImportProvider,
  type ImportSelection,
  importSessionPollPolicy,
  isImportSessionClosed,
  pendingImportStorageKey,
} from "@kvitbit/ui-port/view-models";
import * as Arr from "effect/Array";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { type Client, type Failure, request } from "../../app/api";
import { browserConnection, documentVisible, writeClipboard } from "../../app/browser";
import { apiCommand, type PageCommand } from "../../app/commands";
import type { PageContext } from "../../app/page";
import { readTextFile } from "../../app/text-file";
import { ImportMessage, type LoadSource, type SessionActionKind, type Wizard } from "./state";

const LEGACY_RECOVERY_SLOTS = 8;

/** Slot keys previously written by the removed device-local recovery store. */
export const legacyRecoverySlotKeys = ({
  ctx,
  workspaceId,
}: {
  readonly ctx: PageContext;
  readonly workspaceId: WorkspaceId;
}): ReadonlyArray<string> => {
  if (ctx.session._tag !== "SignedIn" || ctx.session.user.id === "") return [];
  const base = pendingImportStorageKey({ workspaceId, userId: ctx.session.user.id });
  return [base, ...Arr.makeBy(LEGACY_RECOVERY_SLOTS - 1, (i) => `${base}:slot:${i + 1}`)];
};

const cleanupLegacyRecords = (
  store: LocalStoreService,
  keys: ReadonlyArray<string>,
): Effect.Effect<void> =>
  Effect.forEach(keys, (key) => store.keyValue.remove("local", key).pipe(Effect.ignore), {
    concurrency: 1,
    discard: true,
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

export const inspectFilesCommand = ({
  workspaceId,
  provider,
  files,
}: {
  readonly workspaceId: WorkspaceId;
  readonly provider: ImportProvider;
  readonly files: readonly [File, ...File[]];
}): PageCommand<ImportMessage> =>
  apiCommand(
    ImportMessage,
    "Import.Inspect",
    Effect.forEach(files, readTextFile, { concurrency: 1 }).pipe(
      Effect.flatMap((payloadFiles) =>
        request(
          (client) =>
            client.imports.inspect({
              params: { workspaceId },
              payload: { provider, files: payloadFiles },
            }),
          (inspection): ImportMessage => ImportMessage.Inspected({ inspection }),
          (failure: Failure) => ImportMessage.InspectFailed({ failure }),
        ),
      ),
      Effect.catch((failure: Failure) => Effect.succeed(ImportMessage.InspectFailed({ failure }))),
    ),
  );

export const listSessionsCommand = ({
  workspaceId,
  ctx,
}: {
  readonly workspaceId: WorkspaceId;
  readonly ctx: PageContext;
}): PageCommand<ImportMessage> => {
  const legacyKeys = legacyRecoverySlotKeys({ ctx, workspaceId });
  return apiCommand(
    ImportMessage,
    "Import.ListSessions",
    Effect.gen(function* () {
      const store = yield* LocalStore;
      yield* cleanupLegacyRecords(store, legacyKeys);
      const result = yield* callOnline(store, (client) =>
        client.imports.listSessions({ params: { workspaceId } }),
      );
      if (result._tag === "Ok") {
        return ImportMessage.SessionsLoaded({ sessions: result.value });
      }
      return ImportMessage.SessionsFailed({
        error: describeImportSessionError({ error: result.error, locale: ctx.locale }),
      });
    }),
  );
};

export const startSessionCommand = ({
  workspaceId,
  provider,
  files,
  include,
  requestKey,
  locale,
}: {
  readonly workspaceId: WorkspaceId;
  readonly provider: ImportProvider;
  readonly files: readonly [File, ...File[]];
  readonly include: ImportSelection;
  readonly requestKey: string | null;
  readonly locale: Locale;
}): PageCommand<ImportMessage> =>
  apiCommand(
    ImportMessage,
    "Import.StartSession",
    Effect.gen(function* () {
      const stableKey = requestKey ?? (yield* Api.uuidV7);
      const read = yield* Effect.result(Effect.forEach(files, readTextFile, { concurrency: 1 }));
      if (read._tag === "Failure") {
        return ImportMessage.SessionStartFailed({
          requestKey: stableKey,
          error: describeImportSessionError({ error: Api.UiError.unexpected(), locale }),
        });
      }
      const store = yield* LocalStore;
      const result = yield* callOnline(store, (client) =>
        client.imports.startSession({
          params: { workspaceId },
          payload: {
            requestKey: stableKey,
            provider,
            files: read.success,
            include,
          },
        }),
      );
      if (result._tag === "Ok") {
        return ImportMessage.SessionStarted({ session: result.value });
      }
      return ImportMessage.SessionStartFailed({
        requestKey: stableKey,
        error: describeImportSessionError({ error: result.error, locale }),
      });
    }),
  );

export const getSessionCommand = ({
  workspaceId,
  sessionId,
  locale,
  source,
  legacyKeys = [],
}: {
  readonly workspaceId: WorkspaceId;
  readonly sessionId: string;
  readonly locale: Locale;
  readonly source: LoadSource;
  readonly legacyKeys?: ReadonlyArray<string> | undefined;
}): PageCommand<ImportMessage> =>
  apiCommand(
    ImportMessage,
    `Import.GetSession.${source}`,
    Effect.gen(function* () {
      const store = yield* LocalStore;
      if (legacyKeys.length > 0) {
        yield* cleanupLegacyRecords(store, legacyKeys);
      }
      const result = yield* callOnline(store, (client) =>
        client.imports.getSession({ params: { workspaceId, sessionId } }),
      );
      if (result._tag === "Ok") {
        return ImportMessage.SessionLoaded({ sessionId, session: result.value, source });
      }
      return ImportMessage.SessionLoadFailed({
        sessionId,
        error: describeImportSessionError({ error: result.error, locale }),
        source,
      });
    }),
  );

export const checkSessionCommand = ({
  workspaceId,
  sessionId,
  issueId,
  seq,
  resolutions,
}: {
  readonly workspaceId: WorkspaceId;
  readonly sessionId: string;
  readonly issueId: string;
  readonly seq: number;
  readonly resolutions: readonly [ImportResolution, ...ImportResolution[]];
}): PageCommand<ImportMessage> =>
  apiCommand(
    ImportMessage,
    "Import.CheckSession",
    Effect.gen(function* () {
      const store = yield* LocalStore;
      const result = yield* callOnline(store, (client) =>
        client.imports.checkSession({
          params: { workspaceId, sessionId },
          payload: { resolutions },
        }),
      );
      if (result._tag === "Ok") {
        return ImportMessage.CheckFinished({
          sessionId,
          issueId,
          seq,
          results: result.value.results,
        });
      }
      return ImportMessage.CheckFailed({ sessionId, issueId, seq });
    }),
  );

export const resolveSessionCommand = ({
  workspaceId,
  sessionId,
  revision,
  resolutions,
  action,
  locale,
}: {
  readonly workspaceId: WorkspaceId;
  readonly sessionId: string;
  readonly revision: number;
  readonly resolutions: readonly [ImportResolution, ...ImportResolution[]];
  readonly action: Extract<SessionActionKind, "use_existing" | "resolve">;
  readonly locale: Locale;
}): PageCommand<ImportMessage> =>
  apiCommand(
    ImportMessage,
    "Import.ResolveSession",
    Effect.gen(function* () {
      const store = yield* LocalStore;
      const result = yield* callOnline(store, (client) =>
        client.imports.resolveSession({
          params: { workspaceId, sessionId },
          payload: { revision, resolutions },
        }),
      );
      if (result._tag === "Ok") {
        return ImportMessage.SessionResolved({ sessionId, session: result.value });
      }
      return ImportMessage.SessionActionFailed({
        sessionId,
        action,
        error: describeImportSessionError({ error: result.error, locale, action }),
      });
    }),
  );

export const previewSessionFileCommand = ({
  workspaceId,
  sessionId,
  fileId,
  issueId,
  revision,
  file,
  locale,
}: {
  readonly workspaceId: WorkspaceId;
  readonly sessionId: string;
  readonly fileId: string;
  readonly issueId: string;
  readonly revision: number;
  readonly file: File;
  readonly locale: Locale;
}): PageCommand<ImportMessage> =>
  apiCommand(
    ImportMessage,
    "Import.PreviewSessionFile",
    Effect.gen(function* () {
      const read = yield* Effect.result(readTextFile(file));
      if (read._tag === "Failure") {
        return ImportMessage.FilePreviewFailed({
          sessionId,
          issueId,
          error: describeImportSessionError({ error: Api.UiError.unexpected(), locale }),
        });
      }
      const store = yield* LocalStore;
      const result = yield* callOnline(store, (client) =>
        client.imports.previewSessionFile({
          params: { workspaceId, sessionId, fileId },
          payload: { revision, file: read.success },
        }),
      );
      if (result._tag === "Ok") {
        return ImportMessage.FilePreviewLoaded({ sessionId, issueId, preview: result.value });
      }
      return ImportMessage.FilePreviewFailed({
        sessionId,
        issueId,
        error: describeImportSessionError({
          error: result.error,
          locale,
          action: "replace_file",
        }),
      });
    }),
  );

export const replaceSessionFileCommand = ({
  workspaceId,
  sessionId,
  fileId,
  revision,
  file,
  locale,
}: {
  readonly workspaceId: WorkspaceId;
  readonly sessionId: string;
  readonly fileId: string;
  readonly revision: number;
  readonly file: File;
  readonly locale: Locale;
}): PageCommand<ImportMessage> =>
  apiCommand(
    ImportMessage,
    "Import.ReplaceSessionFile",
    Effect.gen(function* () {
      const read = yield* Effect.result(readTextFile(file));
      if (read._tag === "Failure") {
        return ImportMessage.SessionActionFailed({
          sessionId,
          action: "replace_file",
          error: describeImportSessionError({ error: Api.UiError.unexpected(), locale }),
        });
      }
      const store = yield* LocalStore;
      const result = yield* callOnline(store, (client) =>
        client.imports.replaceSessionFile({
          params: { workspaceId, sessionId, fileId },
          payload: { revision, file: read.success },
        }),
      );
      if (result._tag === "Ok") {
        return ImportMessage.SessionResolved({ sessionId, session: result.value });
      }
      return ImportMessage.SessionActionFailed({
        sessionId,
        action: "replace_file",
        error: describeImportSessionError({
          error: result.error,
          locale,
          action: "replace_file",
        }),
      });
    }),
  );

export const abandonSessionCommand = ({
  workspaceId,
  sessionId,
  revision,
  locale,
}: {
  readonly workspaceId: WorkspaceId;
  readonly sessionId: string;
  readonly revision: number;
  readonly locale: Locale;
}): PageCommand<ImportMessage> =>
  apiCommand(
    ImportMessage,
    "Import.AbandonSession",
    Effect.gen(function* () {
      const store = yield* LocalStore;
      const result = yield* callOnline(store, (client) =>
        client.imports.abandonSession({
          params: { workspaceId, sessionId },
          payload: { revision },
        }),
      );
      if (result._tag === "Ok") {
        return ImportMessage.SessionAbandoned({ sessionId, session: result.value });
      }
      return ImportMessage.SessionActionFailed({
        sessionId,
        action: "abandon",
        error: describeImportSessionError({ error: result.error, locale, action: "abandon" }),
      });
    }),
  );

export const acknowledgeSessionCommand = ({
  workspaceId,
  sessionId,
}: {
  readonly workspaceId: WorkspaceId;
  readonly sessionId: string;
}): PageCommand<ImportMessage> =>
  apiCommand(
    ImportMessage,
    "Import.AcknowledgeSession",
    Effect.gen(function* () {
      const store = yield* LocalStore;
      yield* callOnline(store, (client) =>
        client.imports.acknowledgeSession({ params: { workspaceId, sessionId } }),
      );
      return ImportMessage.SessionAcknowledged({ sessionId });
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

// --- Subscriptions: polling via importSessionPollPolicy, online/offline, tab visibility ----------

const connectionSubscription = <M>(sessionId: string, wrap: (message: ImportMessage) => M) =>
  Subscription.make("import-session-online", [sessionId] as const, () =>
    Stream.map(browserConnection, (online) => wrap(ImportMessage.OnlineChanged({ online }))),
  );

const visibilitySubscription = <M>(sessionId: string, wrap: (message: ImportMessage) => M) =>
  Subscription.make("import-session-visible", [sessionId] as const, () =>
    Stream.map(documentVisible, () => wrap(ImportMessage.PollTick({ sessionId }))),
  );

const pollSubscription = <M>(
  sessionId: string,
  intervalMs: number,
  wrap: (message: ImportMessage) => M,
) =>
  Subscription.make("import-session-poll", [sessionId, intervalMs] as const, ([id, ms]) =>
    Stream.tick(Duration.millis(ms)).pipe(
      Stream.map(() => wrap(ImportMessage.PollTick({ sessionId: id }))),
    ),
  );

/** Active subscriptions for the import session screen; stops polling when closed or offline. */
export const importSubscriptions = <M>({
  ctx,
  state,
  wrap,
}: {
  readonly ctx: PageContext;
  readonly state: Wizard;
  readonly wrap: (message: ImportMessage) => M;
}): ReadonlyArray<Subscription.Subscription<M>> => {
  if (
    ctx.route._tag !== "Settings" ||
    ctx.route.section !== "importData" ||
    ctx.workspace === null ||
    state._tag !== "Session"
  ) {
    return [];
  }
  const { session, sessionId, online, idlePolls } = state;
  if (session === null || isImportSessionClosed(session.state)) {
    return [];
  }
  const policy = importSessionPollPolicy({ state: session.state, idlePolls, online });
  const subs: Array<Subscription.Subscription<M>> = [connectionSubscription(sessionId, wrap)];
  if (policy.shouldPoll && policy.intervalMs !== null) {
    subs.push(pollSubscription(sessionId, policy.intervalMs, wrap));
    subs.push(visibilitySubscription(sessionId, wrap));
  }
  return subs;
};
