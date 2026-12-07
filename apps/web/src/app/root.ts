import { UiSchema } from "@effect/ui";
import { NotificationView, SystemNoticeView } from "@kvitbit/api-contract";
import { NotificationId } from "@kvitbit/domain/contract";
import { ViewModels } from "@kvitbit/ui-port";
import * as Schema from "effect/Schema";
import { Failure } from "./api";
import { InitialPageData } from "./initial-data";
import { Intent, PendingNavigation } from "./intent";
import { Prefs } from "./prefs";
import * as Remote from "./remote";
import { SessionState } from "./session";

export const Toast = Schema.Struct({
  id: Schema.Int,
  text: Schema.String,
  tone: Schema.Literals(["info", "error"]),
});
export type Toast = typeof Toast.Type;

export const InboxTab = Schema.Literals(["unread", "all"]);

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

export const Model = Schema.Struct({
  path: Schema.String,
  today: Schema.String,
  route: ViewModels.Route,
  prefs: Prefs,
  session: SessionState,
  waitingForSession: Schema.Boolean,
  sessionSeq: Schema.Int,
  pendingNav: Schema.NullOr(PendingNavigation),
  switcherOpen: Schema.Boolean,
  lastWorkspace: Schema.NullOr(Schema.String),
  initialData: Schema.NullOr(InitialPageData),
  toasts: Schema.Array(Toast),
  nextToastId: Schema.Int,
  notifications: NotificationsState,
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
  PressedSwitcherShortcut: {},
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
});
export type Message = typeof Message.Type;
