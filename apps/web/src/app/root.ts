import { UiSchema } from "@effect/ui";
import { ViewModels } from "@kvitbit/ui-port";
import * as Schema from "effect/Schema";
import { InitialPageData } from "./initial-data";
import { Intent, PendingNavigation } from "./intent";
import { Prefs } from "./prefs";
import { SessionState } from "./session";

export const Toast = Schema.Struct({
  id: Schema.Int,
  text: Schema.String,
  tone: Schema.Literals(["info", "error"]),
});
export type Toast = typeof Toast.Type;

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
});
export type Message = typeof Message.Type;
