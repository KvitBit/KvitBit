/**
 * The shell's side of the local-first store (ADR-0014, ADR-0018): activates the signed-in user's
 * databases, shows the deferred and attention counts, lists deferred and attention intents
 * (discard or resolve), and signs out only after the user agreed to drop unsynced edits.
 */

import { Command, type Component, Subscription } from "@effect/ui";
import { WorkspaceId } from "@kvitbit/domain/contract";
import {
  type Intent,
  isSyncSurfaceIntent,
  isTemplateConflict,
  LocalSession,
  LocalStore,
  type LocalStoreService,
  type OutboxScope,
  TemplateConflicts,
} from "@kvitbit/ui-port/local";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Fn from "effect/Function";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { invalidateSessionCache, sendAuthRequest } from "./api";
import { Message, type Model, type SyncIntent, type SyncScope, type SyncState } from "./root";
import type { SessionState } from "./session";
import { type RunShell, shellCommand } from "./shell-commands";

export const initialSync: SyncState = {
  status: {
    mode: "queueing",
    unsynced: 0,
    deferred: 0,
    attention: 0,
    updatePending: false,
    needsSession: false,
  },
  panelOpen: false,
  intents: [],
  signOut: "idle",
  unsyncedAtSignOut: 0,
};

export type SyncMessage = Extract<
  Message,
  {
    readonly _tag:
      | "GotSyncStatus"
      | "ToggledSyncPanel"
      | "ClosedSyncPanel"
      | "LoadedSyncIntents"
      | "ClickedDiscardIntent"
      | "ClickedResolveIntent"
      | "SettledSyncIntent"
      | "BlockedSignOut"
      | "ConfirmedDiscardSignOut"
      | "CancelledSignOut";
  }
>;

const SYNC_TAGS: ReadonlySet<string> = new Set([
  "GotSyncStatus",
  "ToggledSyncPanel",
  "ClosedSyncPanel",
  "LoadedSyncIntents",
  "ClickedDiscardIntent",
  "ClickedResolveIntent",
  "SettledSyncIntent",
  "BlockedSignOut",
  "ConfirmedDiscardSignOut",
  "CancelledSignOut",
]);

export const isSyncMessage = (message: Message): message is SyncMessage =>
  SYNC_TAGS.has(message._tag);

type SyncCommand = Command.Command<Message | Component.Noop, RunShell>;

export interface SyncReturn {
  readonly model: Model;
  readonly commands?: ReadonlyArray<SyncCommand>;
}

const toScope = (scope: SyncScope): OutboxScope =>
  scope._tag === "Account" ? scope : { _tag: "Workspace", workspaceId: scope.workspaceId };

const scopesOf = (session: SessionState): ReadonlyArray<SyncScope> =>
  session._tag === "SignedIn"
    ? [
        ...Arr.map(session.workspaces, (w) => ({
          _tag: "Workspace" as const,
          workspaceId: WorkspaceId.make(w.id),
        })),
        { _tag: "Account" },
      ]
    : [];

const syncIntent = (scope: SyncScope, intent: Intent): SyncIntent => ({
  scope,
  intentId: intent.id,
  previousKey: intent.requestKey,
  kind: intent.kind,
  state: intent.state._tag,
  targetId: intent.target?._tag === "Server" ? intent.target.id : null,
});

// --- Commands ------------------------------------------------------------------------------------

type SignedIn = Extract<SessionState, { readonly _tag: "SignedIn" }>;

/**
 * Starts syncing the signed-in user's databases (and drops other users' databases). A
 * shared-device session activates ephemeral: online only, nothing cached or queued.
 */
const activateCommand = (session: SignedIn, workspaceId?: string): SyncCommand =>
  Schema.Undefined.pipe(
    shellCommand(
      "Sync.Activate",
      Effect.flatMap(LocalSession, (local) =>
        local
          .activate(session.user.id, { ephemeral: session.sharedDevice === true })
          .pipe(
            Effect.andThen(
              workspaceId === undefined ? Effect.void : local.sync(WorkspaceId.make(workspaceId)),
            ),
          ),
      ).pipe(Effect.as(undefined)),
    ),
    Command.asNoop,
  );

/** Starts the active Workspace feed when navigation enters a different Workspace. */
export const syncWorkspaceCommand = (workspaceId: string): SyncCommand =>
  Schema.Undefined.pipe(
    shellCommand(
      "Sync.Workspace",
      Effect.flatMap(LocalSession, (local) => local.sync(WorkspaceId.make(workspaceId))).pipe(
        Effect.as(undefined),
      ),
    ),
    Command.asNoop,
  );

/** A different user, or the same user switching between shared-device and kept-offline mode. */
const activationChanged = (previous: SessionState, next: SignedIn): boolean =>
  previous._tag !== "SignedIn" ||
  previous.user.id !== next.user.id ||
  (previous.sharedDevice === true) !== (next.sharedDevice === true);

const panelRows = Effect.fn("Sync.panelRows")(function* (
  store: LocalStoreService,
  scope: SyncScope,
) {
  // The sync surface is one of the few raw outbox readers (see outbox-readers.test.ts).
  const awaited = yield* store.awaited;
  const outbox = yield* store.outbox(toScope(scope));
  const rows = Arr.filter(outbox, isSyncSurfaceIntent(awaited));
  const templates =
    scope._tag === "Workspace" && Arr.some(rows, isTemplateConflict)
      ? yield* TemplateConflicts.read(store, scope.workspaceId)
      : [];
  // `InFlight` rows stay listed (their Discard is disabled) so a row never vanishes mid-send.
  return Arr.map(rows, (intent) => {
    const row = syncIntent(scope, intent);
    const comparison = TemplateConflicts.compare(intent, templates);
    return comparison === undefined ? row : { ...row, comparison };
  });
});

const loadIntents = ({ session, sessionSeq }: Model): SyncCommand =>
  shellCommand(
    Message,
    "Sync.Outbox",
    Effect.flatMap(LocalStore, (store) =>
      Effect.forEach(
        scopesOf(session),
        (scope) =>
          panelRows(store, scope).pipe(Effect.orElseSucceed((): ReadonlyArray<SyncIntent> => [])),
        { concurrency: 1 },
      ),
    ).pipe(
      Effect.map((lists) => Message.LoadedSyncIntents({ sessionSeq, intents: Arr.flatten(lists) })),
    ),
  );

const discardCommand = (intent: SyncIntent): SyncCommand =>
  shellCommand(
    Message,
    "Sync.Discard",
    Effect.flatMap(LocalStore, (store) =>
      store.discard(toScope(intent.scope), intent.intentId, intent.previousKey),
    ).pipe(Effect.ignore, Effect.as(Message.SettledSyncIntent())),
  );

const resolveCommand = (intent: SyncIntent): SyncCommand =>
  shellCommand(
    Message,
    "Sync.Resolve",
    Effect.flatMap(LocalStore, (store) =>
      store.resolve(toScope(intent.scope), intent.intentId, intent.comparison?.revision ?? null),
    ).pipe(Effect.ignore, Effect.as(Message.SettledSyncIntent())),
  );

const serverSignOut = sendAuthRequest({ path: "/sign-out", method: "POST", body: {} }).pipe(
  Effect.ignore,
  Effect.as(Message.CompletedSignOut()),
);

/**
 * Wipes the user's local databases, then ends the server session. `keepUnsynced` stops at a
 * non-empty outbox so the shell can ask; a storage failure still signs out (ADR-0014
 * invariant 5 drops this user's cache at the next user's activation).
 */
const signOutCommand = (mode: "keepUnsynced" | "discardUnsynced"): SyncCommand =>
  shellCommand(
    Message,
    "SignOut",
    Effect.flatMap(LocalSession, (session) => session.signOut(mode)).pipe(
      Effect.match({
        onSuccess: (): number | null => null,
        onFailure: (error): number | null =>
          error._tag === "UnsyncedIntents" ? error.count : null,
      }),
      Effect.flatMap(
        (blocked): Effect.Effect<Message, never, LocalStore> =>
          blocked === null
            ? serverSignOut
            : Effect.succeed(Message.BlockedSignOut({ count: blocked })),
      ),
    ),
  );

// --- Update --------------------------------------------------------------------------------------

const withSync = (model: Model, sync: Partial<SyncState>): Model => ({
  ...model,
  sync: { ...model.sync, ...sync },
});

const updateIntents = (model: Model, message: SyncMessage): SyncReturn | null => {
  switch (message._tag) {
    case "ToggledSyncPanel":
      return model.sync.panelOpen
        ? { model: withSync(model, { panelOpen: false, intents: [] }) }
        : {
            model: withSync(model, { panelOpen: true }),
            commands: [loadIntents(model)],
          };
    case "ClosedSyncPanel":
      return { model: withSync(model, { panelOpen: false, intents: [] }) };
    case "LoadedSyncIntents":
      if (!model.sync.panelOpen || message.sessionSeq !== model.sessionSeq) return { model };
      return { model: withSync(model, { intents: message.intents }) };
    case "ClickedDiscardIntent":
      return { model, commands: [discardCommand(message.intent)] };
    case "ClickedResolveIntent":
      return { model, commands: [resolveCommand(message.intent)] };
    case "SettledSyncIntent":
      return { model, commands: [loadIntents(model)] };
    default:
      return null;
  }
};

const updateSignOut = (model: Model, message: SyncMessage): SyncReturn => {
  switch (message._tag) {
    case "BlockedSignOut":
      return {
        model: withSync(model, { signOut: "confirming", unsyncedAtSignOut: message.count }),
      };
    case "ConfirmedDiscardSignOut":
      // Only the open consent dialog may discard unsynced edits (ADR-0014 invariant 5).
      if (model.sync.signOut !== "confirming") return { model };
      return {
        model: withSync(model, { signOut: "signingOut" }),
        commands: [signOutCommand("discardUnsynced")],
      };
    case "CancelledSignOut":
      return { model: withSync(model, { signOut: "idle", unsyncedAtSignOut: 0 }) };
    default:
      return { model };
  }
};

const updateSyncImpl = (model: Model, message: SyncMessage): SyncReturn => {
  if (message._tag === "GotSyncStatus") {
    const next = withSync(model, { status: message.status });
    // Replies started before another tab changed accounts must not reactivate the old user.
    if (message.status.needsSession && !model.sync.status.needsSession) {
      return {
        model: {
          ...withSync(next, { panelOpen: false, intents: [] }),
          sessionSeq: model.sessionSeq + 1,
          waitingForSession: false,
        },
      };
    }
    return next.sync.panelOpen ? { model: next, commands: [loadIntents(next)] } : { model: next };
  }
  return updateIntents(model, message) ?? updateSignOut(model, message);
};

export const updateSync: {
  (message: SyncMessage): (model: Model) => SyncReturn;
  (model: Model, message: SyncMessage): SyncReturn;
} = Fn.dual(2, updateSyncImpl);

/** Sign-out starts here: the local wipe runs first and may stop for consent. */
export const startSignOut = (model: Model): SyncReturn =>
  model.sync.signOut === "idle"
    ? {
        model: withSync(model, { signOut: "signingOut" }),
        commands: [signOutCommand("keepUnsynced")],
      }
    : { model };

/**
 * Activation when the signed-in user or its shared-device mode changes (sign-in, session load,
 * hydration).
 */
interface ActivationTarget {
  readonly session: SessionState;
  readonly workspaceId?: string | undefined;
}

const activationForImpl = (
  previous: SessionState,
  nextOrTarget: SessionState | ActivationTarget,
): ReadonlyArray<SyncCommand> => {
  const target: ActivationTarget =
    "session" in nextOrTarget ? nextOrTarget : { session: nextOrTarget };
  const next = target.session;
  return next._tag === "SignedIn" && activationChanged(previous, next)
    ? [activateCommand(next, target.workspaceId)]
    : [];
};

export const activationFor: {
  (next: SessionState | ActivationTarget): (previous: SessionState) => ReadonlyArray<SyncCommand>;
  (previous: SessionState, next: SessionState | ActivationTarget): ReadonlyArray<SyncCommand>;
} = Fn.dual(2, activationForImpl);

/**
 * Activation for a settled session: on a user change, or for the same user signing in again
 * after a 401 paused syncing (`needsSession`).
 */
const activationOnSettleImpl = (
  model: Model,
  nextOrTarget: SessionState | ActivationTarget,
): ReadonlyArray<SyncCommand> => {
  const target: ActivationTarget =
    "session" in nextOrTarget ? nextOrTarget : { session: nextOrTarget };
  const next = target.session;
  const changed = activationFor(model.session, target);
  if (changed.length > 0 || next._tag !== "SignedIn" || !model.sync.status.needsSession) {
    return changed;
  }
  return [activateCommand(next, target.workspaceId)];
};

export const activationOnSettle: {
  (next: SessionState | ActivationTarget): (model: Model) => ReadonlyArray<SyncCommand>;
  (model: Model, next: SessionState | ActivationTarget): ReadonlyArray<SyncCommand>;
} = Fn.dual(2, activationOnSettleImpl);

/** The account was deleted: its outbox can never sync, so wipe every local database now. */
export const accountDeletedCommand: SyncCommand = Schema.Undefined.pipe(
  shellCommand(
    "Sync.AccountDeleted",
    Effect.flatMap(LocalSession, (session) => session.signOut("discardUnsynced")).pipe(
      Effect.ignore,
      Effect.as(undefined),
    ),
  ),
  Command.asNoop,
);

/** The session ended without a sign-out (expired or revoked): pause syncing, wipe caches. */
const sessionLostCommand: SyncCommand = Schema.Undefined.pipe(
  shellCommand(
    "Sync.SessionLost",
    Effect.flatMap(LocalSession, (session) => session.onSessionLost).pipe(Effect.as(undefined)),
  ),
  Command.asNoop,
);

/**
 * A server-confirmed anonymous session after a signed-in one (a reload) or at boot (`Unknown`)
 * means the caches on this origin belong to an earlier session: wipe them. sign-out goes
 * elsewhere. `Unknown` and `Unavailable` never reach here as `next`, so a loading or failed
 * session load wipes nothing.
 */
export const sessionLossFor: {
  (next: SessionState): (previous: SessionState) => ReadonlyArray<SyncCommand>;
  (previous: SessionState, next: SessionState): ReadonlyArray<SyncCommand>;
} = Fn.dual(
  2,
  (previous: SessionState, next: SessionState): ReadonlyArray<SyncCommand> =>
    next._tag === "Anonymous" && (previous._tag === "SignedIn" || previous._tag === "Unknown")
      ? [sessionLostCommand]
      : [],
);

// --- Subscription --------------------------------------------------------------------------------

export const syncSubscription = ({ session }: Model) =>
  session._tag === "SignedIn"
    ? [
        Subscription.make("sync-status", [session.user.id] as const, () =>
          LocalSession.pipe(
            Effect.map((local) => local.status),
            Stream.unwrap,
            Stream.tap((status) =>
              Effect.when(invalidateSessionCache, Effect.succeed(status.needsSession)),
            ),
            Stream.map((status) => Message.GotSyncStatus({ status })),
          ),
        ),
      ]
    : [];
