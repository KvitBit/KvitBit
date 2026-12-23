import { UiSchema } from "@effect/ui";
import { NotificationView, SystemNoticeView } from "@kvitbit/api-contract";
import { NotificationId, WorkspaceId } from "@kvitbit/domain/contract";
import { ViewModels } from "@kvitbit/ui-port";
import { IntentKind, TemplateConflict } from "@kvitbit/ui-port/local";
import * as Schema from "effect/Schema";
import { Failure } from "./api";
import { InitialPageData } from "./initial-data";
import { Intent, PendingNavigation } from "./intent";
import { PALETTE_MESSAGE_FIELDS, PaletteState } from "./palette/schema";
import { Prefs } from "./prefs";
import * as Remote from "./remote";
import { SessionState } from "./session";

export const Toast = Schema.Struct({
  id: Schema.Int,
  text: Schema.String,
  tone: Schema.Literals(["info", "error"]),
});
export type Toast = typeof Toast.Type;

const InboxTab = Schema.Literals(["unread", "all"]);

/** Bell, inbox and System Notice state of a signed-in session (ADR-0009 phase 1). */
export const NotificationsState = Schema.Struct({
  unread: Schema.Int,
  /** Last `ETag` of the unread-count poll, sent back as `If-None-Match`. */
  etag: Schema.NullOr(Schema.String),
  inboxOpen: Schema.Boolean,
  tab: InboxTab,
  items: NotificationView.pipe(Schema.Array, Remote.remoteSchema),
  notices: Schema.Array(SystemNoticeView),
  noticesRequested: Schema.Boolean,
  /** `systemNoticeKey`s dismissed in this browser session. */
  dismissed: Schema.Array(Schema.String),
});
export type NotificationsState = typeof NotificationsState.Type;

/** An outbox scope (ui-port `OutboxScope`): a Workspace's intents or the account's. */
export const SyncScope = Schema.Union([
  Schema.TaggedStruct("Workspace", { workspaceId: WorkspaceId }),
  Schema.TaggedStruct("Account", {}),
]);
export type SyncScope = typeof SyncScope.Type;

const IntentStateTag = Schema.Literals([
  "Queued",
  "InFlight",
  "Backoff",
  "NeedsSignIn",
  "Stale",
  "Blocked",
  "Unconfirmed",
]);

/** An intent that waits on the user, as the sync panel lists it. */
export const SyncIntent = Schema.Struct({
  scope: SyncScope,
  intentId: Schema.String,
  previousKey: Schema.optionalKey(Schema.String),
  kind: IntentKind,
  comparison: Schema.optionalKey(TemplateConflict),
  state: IntentStateTag,
  targetId: Schema.NullOr(Schema.String),
});
export type SyncIntent = typeof SyncIntent.Type;

const SyncStatus = Schema.Struct({
  mode: Schema.Literals(["queueing", "readThrough", "readOnly"]),
  backfill: Schema.optionalKey(
    Schema.Literals(["incomplete", "interrupted", "quota", "denied", "complete"]),
  ),
  /** Every durable intent: guards sign-out (ADR-0014 invariant 5), never drives the badge. */
  unsynced: Schema.Int,
  /** Non-attention, non-`ack` intents outside this tab's interactive send (ADR-0018). */
  deferred: Schema.Int,
  attention: Schema.Int,
  updatePending: Schema.Boolean,
  /** A 401 or a lost session paused syncing until the user signs in again. */
  needsSession: Schema.Boolean,
});

/** Local-first sync state of the shell (ADR-0014): counts, the attention panel, sign-out. */
export const SyncState = Schema.Struct({
  status: SyncStatus,
  panelOpen: Schema.Boolean,
  intents: Schema.Array(SyncIntent),
  /** `confirming`: the outbox is not empty and the user must agree to discard it. */
  signOut: Schema.Literals(["idle", "signingOut", "confirming"]),
  unsyncedAtSignOut: Schema.Int,
});
export type SyncState = typeof SyncState.Type;

export const Model = Schema.Struct({
  path: Schema.String,
  today: Schema.String,
  route: ViewModels.Route,
  prefs: Prefs,
  session: SessionState,
  /** Non-destructive session failure (e.g. 429) kept while preserving an active SignedIn shell. */
  sessionNotice: Schema.NullOr(Failure),
  waitingForSession: Schema.Boolean,
  sessionSeq: Schema.Int,
  pendingNav: Schema.NullOr(PendingNavigation),
  switcherOpen: Schema.Boolean,
  lastWorkspace: Schema.NullOr(Schema.String),
  initialData: Schema.NullOr(InitialPageData),
  toasts: Schema.Array(Toast),
  nextToastId: Schema.Int,
  notifications: NotificationsState,
  sync: SyncState,
  palette: PaletteState,
  /** Bumped after a palette command changes data, so the mounted page remounts and reloads. */
  pageRefresh: Schema.Int,
});
export type Model = typeof Model.Type;

export const Flags = Schema.Struct({
  path: Schema.String,
  today: Schema.String,
  prefs: Prefs,
  session: SessionState,
  lastWorkspace: Schema.String.pipe(Schema.NullOr, Schema.optionalKey),
  initialData: InitialPageData.pipe(Schema.NullOr, Schema.optionalKey),
});
export type Flags = typeof Flags.Type;

// Preloaded documents hold BigDecimal values that only the JSON codec encodes.
const FlagsJson = Schema.toCodecJson(Flags);

/** The `#kb-state` payload: the SSR entry encodes it, the browser entry decodes it to hydrate. */
export const BootstrapJson = <State extends Schema.Top>(state: State) =>
  Schema.fromJsonString(Schema.Struct({ flags: FlagsJson, state }));

export const Message = UiSchema.TaggedEnum({
  ChangedUrl: { path: Schema.String },
  PageIntent: { path: Schema.String, intent: Intent },
  ClickedRetrySession: {},
  LoadedSession: { state: SessionState, seq: Schema.Int },
  ChangedPrefs: { prefs: Prefs },
  ChangedDate: { today: Schema.String },
  ToggledSwitcher: {},
  ClosedSwitcher: {},
  ClickedSignOut: {},
  CompletedSignOut: {},
  DismissedToast: { id: Schema.Int },
  TickedNotifications: {},
  PolledUnread: { count: Schema.NullOr(Schema.Int), etag: Schema.NullOr(Schema.String) },
  GotSystemNotices: {
    notices: Schema.Array(SystemNoticeView),
    dismissed: Schema.Array(Schema.String),
  },
  FailedSystemNotices: {},
  DismissedSystemNotice: { key: Schema.String },
  ToggledInbox: {},
  ClosedInbox: {},
  SelectedInboxTab: { tab: InboxTab },
  GotInbox: { seq: Remote.Seq, items: Schema.Array(NotificationView) },
  FailedInbox: { seq: Remote.Seq, failure: Failure },
  ClickedNotification: { id: NotificationId },
  ClickedMarkAllRead: {},
  MarkedRead: {},
  QueuedMarkRead: {},
  FailedMarkRead: { id: NotificationId },
  GotSyncStatus: { status: SyncStatus },
  ToggledSyncPanel: {},
  ClosedSyncPanel: {},
  LoadedSyncIntents: { sessionSeq: Schema.Int, intents: Schema.Array(SyncIntent) },
  ClickedDiscardIntent: { intent: SyncIntent },
  ClickedResolveIntent: { intent: SyncIntent },
  SettledSyncIntent: {},
  BlockedSignOut: { count: Schema.Int },
  ConfirmedDiscardSignOut: {},
  CancelledSignOut: {},
  ...PALETTE_MESSAGE_FIELDS,
});
export type Message = typeof Message.Type;
