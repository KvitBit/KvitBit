import { Command, type Component, Head, Router, Subscription } from "@effect/ui";
import { Html, HtmlHead } from "@effect/ui/html";
import { createSend, renderActions, unwrapActionFor } from "@kvitbit/effect-ui-jsx/runtime";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Fn from "effect/Function";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as Str from "effect/String";
import { createPageviewTracker } from "./app/analytics";
import { invalidateSessionCache, StartupConfig } from "./app/api";
import { apiCommand, type RunApi } from "./app/commands";
import type { Intent, PendingNavigation } from "./app/intent";
import {
  initialNotifications,
  isNotificationMessage,
  type NotificationMessage,
  type NotificationsReturn,
  notificationsSubscription,
  updateNotifications,
} from "./app/notifications";
import type { PageContext } from "./app/page";
import { initialPalette } from "./app/palette/schema";
import { paletteSubscriptions } from "./app/palette/subscription";
import {
  closePalette,
  isPaletteMessage,
  type PaletteMessage,
  type PaletteReturn,
  updatePalette,
} from "./app/palette/update";
import type { Prefs } from "./app/prefs";
import { Flags, Message, Model, type Toast } from "./app/root";
import {
  BrowserRoutes,
  gate,
  href,
  magicSignInCallback,
  routeFromPath,
  signedInHome,
} from "./app/routing";
import { fetchSession, workspaceBySlug } from "./app/session";
import { Shell } from "./app/shell";
import { type RunShell, shellCommand } from "./app/shell-commands";
import {
  accountDeletedCommand,
  activationFor,
  activationOnSettle,
  initialSync,
  isSyncMessage,
  type SyncMessage,
  sessionLossFor,
  startSignOut,
  syncSubscription,
  syncWorkspaceCommand,
  updateSync,
} from "./app/sync";
import { createThemeCssCache, type ThemeCssCache } from "./app/theme";
import { browserDates } from "./app/utc-date";
import { ViewerPreferences } from "./app/viewer-preferences";
import { feedbackSubscription } from "./runtime/feedback-subscription";

import type { BrowserTools } from "./webmcp/context";
import { makeToolLockRegistry } from "./webmcp/register";
import { webMcpSubscriptions } from "./webmcp/subscription";

export { Flags, Message, Model } from "./app/root";

export const browserAnalytics = ({
  origin,
  runSync,
}: {
  readonly origin: string;
  readonly runSync: (effect: Effect.Effect<void>) => void;
}) =>
  Layer.effectDiscard(
    Effect.gen(function* () {
      const router = yield* Router.Router;
      const config = yield* StartupConfig;
      const track = createPageviewTracker({
        runSync,
        origin,
        loadConfig: config.pipe(
          Effect.map((value) => value.analytics),
          Effect.orElseSucceed(() => undefined),
        ),
      });
      yield* track(router.location().url);
      yield* Stream.runForEach(router.changes, ({ url }) => track(url)).pipe(Effect.forkScoped);
    }),
  );

export class Navigate extends Command.Service<Navigate>()("@kvitbit/web/Navigate", {
  args: { path: Schema.String, replace: Schema.Boolean },
  success: Router.Outcome,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const router = yield* Router.Router;
      return ({ path, replace }) => {
        const origin = "https://kvitbit.invalid";
        return Effect.try({
          try: () => new URL(path, origin),
          catch: () => "invalid-navigation-url" as const,
        }).pipe(
          Effect.flatMap((url) =>
            Str.startsWith("/")(path) && url.origin === origin
              ? router.navigate(url.pathname + url.search + url.hash, { replace })
              : Effect.succeed("blocked" as const),
          ),
          Effect.orElseSucceed(() => "blocked" as const),
        );
      };
    }),
  );
}

const navigate = (path: string, replace = false) =>
  Command.asNoop(Navigate.make({ path, replace }));

type ShellMessage = Exclude<Message, NotificationMessage | SyncMessage | PaletteMessage>;
type ShellCommand = Command.Command<Message | Component.Noop, RunApi | RunShell | Navigate>;
interface UpdateReturn {
  readonly model: Model;
  readonly commands?: ReadonlyArray<ShellCommand>;
}

const loadSession = (seq: number, fresh = false) =>
  apiCommand(
    Message,
    "LoadSession",
    Effect.map(
      fresh ? Effect.andThen(invalidateSessionCache, fetchSession) : fetchSession,
      (state) => Message.LoadedSession({ state, seq }),
    ),
  );

const contextOf = (model: Model): PageContext => ({
  route: model.route,
  path: model.path,
  today: model.today,
  prefs: model.prefs,
  locale: model.prefs.locale,
  session: model.session,
  workspace:
    "ws" in model.route ? Option.getOrNull(workspaceBySlug(model.session, model.route.ws)) : null,
  initialData: model.initialData,
});

/** A mounted or redirected-to workspace route is a member's, so it becomes the remembered one. */
const rememberWorkspace = (model: Model): UpdateReturn => {
  const route = model.route;
  if (!("ws" in route) || route.ws === model.lastWorkspace) return { model };
  return {
    model: { ...model, lastWorkspace: route.ws },
    commands: [
      Schema.Undefined.pipe(
        shellCommand<undefined>(
          "PersistLastWorkspace",
          Effect.flatMap(ViewerPreferences, (vp) =>
            Effect.as(vp.saveLastWorkspace(route.ws), undefined),
          ),
        ),
        Command.asNoop,
      ),
    ],
  };
};

const mountRoute = (model: Model, path: string): UpdateReturn => {
  const route = routeFromPath(path);
  const access = gate(route, model.session, path, model.lastWorkspace);
  if (access._tag === "Wait") return { model: { ...model, path, route, waitingForSession: true } };
  if (access._tag === "Retry") {
    return {
      model: {
        ...model,
        path,
        route,
        pendingNav: { _tag: "Path", path, replace: true },
        waitingForSession: false,
        switcherOpen: false,
      },
    };
  }
  if (access._tag === "Redirect") {
    const target = href(access.route);
    const remembered = rememberWorkspace({
      ...model,
      path: target,
      route: access.route,
      waitingForSession: false,
      switcherOpen: false,
    });
    return {
      model: remembered.model,
      commands: [navigate(target, true), ...(remembered.commands ?? [])],
    };
  }
  return rememberWorkspace({
    ...model,
    path,
    route,
    waitingForSession: false,
    switcherOpen: false,
  });
};

const pushToast = (model: Model, text: string, tone: Toast["tone"]): Model => ({
  ...model,
  toasts: Arr.takeRight([...model.toasts, { id: model.nextToastId, text, tone }], 3),
  nextToastId: model.nextToastId + 1,
});

const setPrefs = (model: Model, prefs: Prefs): UpdateReturn => ({
  model: { ...model, prefs },
  commands: [
    Schema.Undefined.pipe(
      shellCommand<undefined>(
        "PersistPrefs",
        Effect.flatMap(ViewerPreferences, (vp) => Effect.as(vp.savePrefs(prefs), undefined)),
      ),
      Command.asNoop,
    ),
  ],
});

const signedOut = (model: Model): UpdateReturn => {
  const path = href({ _tag: "SignIn" });
  const next = mountRoute(
    {
      ...model,
      session: { _tag: "Anonymous" },
      sessionNotice: null,
      notifications: initialNotifications,
      sync: initialSync,
      pendingNav: null,
      sessionSeq: model.sessionSeq + 1,
    },
    path,
  );
  return { model: next.model, commands: [navigate(path)] };
};

const reloadSession = (model: Model, pendingNav: PendingNavigation | null): UpdateReturn => {
  const sessionSeq = model.sessionSeq + 1;
  return {
    model: { ...model, pendingNav, sessionSeq, waitingForSession: pendingNav !== null },
    commands: [loadSession(sessionSeq, model.sync.status.needsSession)],
  };
};

const settleSessionRoute = (model: Model, session: Model["session"]): UpdateReturn => {
  const pendingNav = model.pendingNav;
  if (session._tag === "Unavailable" && pendingNav !== null) {
    return { model: { ...model, session, sessionNotice: null, waitingForSession: false } };
  }
  const next = { ...model, session, sessionNotice: null, pendingNav: null };
  if (session._tag !== "SignedIn" || pendingNav === null) return mountRoute(next, model.path);
  const path =
    pendingNav._tag === "Path"
      ? pendingNav.path
      : href(signedInHome(session.workspaces, model.lastWorkspace));
  return path === model.path
    ? mountRoute(next, path)
    : {
        model: next,
        commands: [navigate(path, pendingNav._tag === "Path" ? pendingNav.replace : true)],
      };
};

/** Settles the route for a session and activates the local store when the user changed. */
const settleSession = (model: Model, session: Model["session"]): UpdateReturn => {
  if (
    session._tag === "Unavailable" &&
    session.failure.tag === "RateLimited" &&
    model.session._tag === "SignedIn"
  ) {
    return {
      model: { ...model, waitingForSession: false, sessionNotice: session.failure },
    };
  }
  // Comparisons contain workspace data. Drop them on every session transition.
  const settled = settleSessionRoute(
    { ...model, sync: { ...model.sync, panelOpen: false, intents: [] } },
    session,
  );
  const workspaceId = contextOf(settled.model).workspace?.id;
  const activation = { session, workspaceId };
  const activated = activationOnSettle(model, activation);
  const workspaceChanged = workspaceId !== contextOf(model).workspace?.id;
  return {
    model: settled.model,
    commands: [
      ...(settled.commands ?? []),
      ...activated,
      ...(activated.length === 0 && workspaceChanged && workspaceId !== undefined
        ? [syncWorkspaceCommand(workspaceId)]
        : []),
      ...sessionLossFor(model.session, session),
    ],
  };
};

const applyIntent = (model: Model, intent: Intent): UpdateReturn => {
  switch (intent._tag) {
    case "Navigate":
      return { model, commands: [navigate(intent.path, intent.replace)] };
    case "Toast":
      return { model: pushToast(model, intent.text, intent.tone) };
    case "SetPrefs":
      return setPrefs(model, intent.prefs);
    case "ReloadSession":
      return reloadSession(model, intent.destination ?? model.pendingNav);
    case "AccountDeleted": {
      // Only account deletion emits this intent; its local data must not outlive it.
      const out = signedOut(model);
      return { model: out.model, commands: [...(out.commands ?? []), accountDeletedCommand] };
    }
  }
};

const initRoute = (flags: Flags): UpdateReturn => {
  const initial = mountRoute(
    {
      path: flags.path,
      today: flags.today,
      route: routeFromPath(flags.path),
      prefs: flags.prefs,
      session: flags.session,
      sessionNotice: null,
      waitingForSession: false,
      sessionSeq: 1,
      pendingNav: null,
      switcherOpen: false,
      lastWorkspace: flags.lastWorkspace ?? null,
      initialData: flags.initialData ?? null,
      toasts: [],
      nextToastId: 1,
      notifications: initialNotifications,
      sync: initialSync,
      palette: initialPalette,
      pageRefresh: 0,
    },
    flags.path,
  );
  if (flags.path === magicSignInCallback && flags.session._tag !== "Anonymous") {
    const callback: Model = {
      ...initial.model,
      pendingNav: { _tag: "DefaultSignedIn" },
      waitingForSession: true,
    };
    return flags.session._tag === "Unknown"
      ? { model: callback, commands: [loadSession(callback.sessionSeq)] }
      : settleSession(callback, flags.session);
  }
  return flags.session._tag === "Unknown"
    ? { model: initial.model, commands: [...(initial.commands ?? []), loadSession(1)] }
    : initial;
};

export const init = (flags: Flags): UpdateReturn => {
  const initial = initRoute(flags);
  return {
    model: initial.model,
    commands: [
      ...(initial.commands ?? []),
      ...activationFor(
        { _tag: "Unknown" },
        {
          session: flags.session,
          workspaceId: contextOf(initial.model).workspace?.id,
        },
      ),
      // An anonymous boot (server-rendered flags) also wipes caches a previous session left.
      ...sessionLossFor({ _tag: "Unknown" }, flags.session),
    ],
  };
};

const fromNotifications = ({ model, commands = [], navigate: path }: NotificationsReturn) => ({
  model,
  commands: path === undefined ? commands : [...commands, navigate(path)],
});

const changeRoute = (model: Model, path: string): UpdateReturn => {
  if (path === model.path) return { model };
  const mounted = mountRoute({ ...model, pendingNav: null, initialData: null }, path);
  const workspaceId = contextOf(mounted.model).workspace?.id;
  if (workspaceId === undefined || workspaceId === contextOf(model).workspace?.id) return mounted;
  return {
    ...mounted,
    commands: [...(mounted.commands ?? []), syncWorkspaceCommand(workspaceId)],
  };
};

const updateShell = (model: Model, message: ShellMessage): UpdateReturn => {
  switch (message._tag) {
    case "ChangedUrl":
      return changeRoute(updateSync(model, Message.ClosedSyncPanel()).model, message.path);
    case "PageIntent":
      return !model.waitingForSession && message.path === model.path
        ? applyIntent(model, message.intent)
        : { model };
    case "LoadedSession":
      return message.seq === model.sessionSeq ? settleSession(model, message.state) : { model };
    case "ClickedRetrySession":
      return !model.waitingForSession &&
        (model.session._tag === "Unavailable" || model.sessionNotice !== null)
        ? reloadSession({ ...model, sessionNotice: null }, model.pendingNav)
        : { model };
    case "ChangedPrefs":
      return setPrefs(model, message.prefs);
    case "ChangedDate":
      return { model: message.today === model.today ? model : { ...model, today: message.today } };
    case "ToggledSwitcher":
      return { model: { ...model, switcherOpen: !model.switcherOpen } };
    case "ClosedSwitcher":
      return { model: { ...model, switcherOpen: false } };
    case "ClickedSignOut":
      return startSignOut(model);
    case "CompletedSignOut":
      return signedOut(model);
    case "DismissedToast":
      return { model: { ...model, toasts: Arr.filter(model.toasts, (t) => t.id !== message.id) } };
  }
};

/** Applies the palette's follow-up shell messages (toast, navigation, sign-out) in order. */
const fromPalette = (result: PaletteReturn): UpdateReturn =>
  Arr.reduce(
    result.follow ?? [],
    { model: result.model, commands: result.commands ?? [] },
    (done: UpdateReturn, message: Message): UpdateReturn => {
      const next = updateImpl(done.model, message);
      return { model: next.model, commands: [...(done.commands ?? []), ...(next.commands ?? [])] };
    },
  );

function dispatch(model: Model, message: Message): UpdateReturn {
  if (isPaletteMessage(message)) return fromPalette(updatePalette(model, message));
  if (isNotificationMessage(message)) return fromNotifications(updateNotifications(model, message));
  return isSyncMessage(message) ? updateSync(model, message) : updateShell(model, message);
}

/** The open palette holds the session's records, so a session that ends closes it. */
const closeOnSessionEnd = (before: Model, next: UpdateReturn): UpdateReturn => {
  const ended =
    before.session._tag === "SignedIn" &&
    next.model.session._tag !== "SignedIn" &&
    next.model.palette.open;
  if (!ended) return next;
  const closed = closePalette(next.model);
  return { model: closed.model, commands: [...(next.commands ?? []), ...(closed.commands ?? [])] };
};

function updateImpl(model: Model, message: Message): UpdateReturn {
  return closeOnSessionEnd(model, dispatch(model, message));
}

export const update: {
  (message: Message): (model: Model) => UpdateReturn;
  (model: Model, message: Message): UpdateReturn;
} = Fn.dual(2, updateImpl);
const changedDate = Subscription.make(
  "prague-date",
  browserDates.pipe(Stream.map((today) => Message.ChangedDate({ today }))),
);

export const makeApp = (options?: {
  readonly browser?: BrowserTools;
  readonly themeCache?: ThemeCssCache;
}) => {
  const owner = Symbol("App");
  const send = createSend<Message>(owner);
  const browserTools = options?.browser;
  const toolLocks = browserTools?.locks ?? makeToolLockRegistry();
  const cssCache = options?.themeCache ?? createThemeCssCache();
  return Html.component({
    name: "Kvitbit",
    props: Flags,
    model: Model,
    message: Message,
    restore: false,
  }).make({
    init: ($) => {
      const result = init($.props);
      return $.set(result.model).run(...(result.commands ?? []));
    },
    update: ($, message) => {
      const result = update($.model, unwrapActionFor(owner, message));
      return $.set(result.model).run(...(result.commands ?? []));
    },
    subscriptions: ({ model }) => [
      Router.subscription(
        BrowserRoutes,
        Option.getOrElse(BrowserRoutes.parse(model.path), () =>
          BrowserRoutes.ErrorPage({ params: { kind: "not-found" } }),
        ),
        (route) => Message.ChangedUrl({ path: BrowserRoutes.print(route) }),
      ),
      ...paletteSubscriptions(model),
      changedDate,
      ...feedbackSubscription(model),
      ...notificationsSubscription(model),
      ...syncSubscription(model),
      ...webMcpSubscriptions({ browser: browserTools, locks: toolLocks, page: contextOf(model) }),
    ],
    view: (h, model) =>
      renderActions(
        h,
        Shell({ handle: h, model, ctx: contextOf(model), send, themeCache: cssCache }),
      ),
    head: ({ model }) => [Head.title("Kvitbit"), HtmlHead.lang(model.prefs.locale)],
  });
};
