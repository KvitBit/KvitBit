/**
 * Shell notifications (ADR-0009 phase 1): the unread-count poll, the inbox popover and the System
 * Notice bar. Polling only (no SSE): a tick every minute and on window focus while signed in.
 */
import { Command, type Component, Subscription } from "@effect/ui";
import { API_PREFIX, UnreadCountView } from "@kvitbit/api-contract";
import type { NotificationId } from "@kvitbit/domain/contract";
import { ViewModels } from "@kvitbit/ui-port";
import { LocalStore } from "@kvitbit/ui-port/local";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Fn from "effect/Function";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as Str from "effect/String";
import { queuedWrite, request, responseText, settle, site } from "./api";
import { browserServiceWorker, browserUserAgent } from "./browser";
import { apiCommand, type RunApi } from "./commands";
import { pendingIntents } from "./pending";
import * as Remote from "./remote";
import { Message, type Model, type NotificationsState } from "./root";
import { href } from "./routing";

export type NotificationMessage = Extract<
  Message,
  {
    readonly _tag:
      | "TickedNotifications"
      | "PolledUnread"
      | "GotSystemNotices"
      | "FailedSystemNotices"
      | "DismissedSystemNotice"
      | "ToggledInbox"
      | "ClosedInbox"
      | "SelectedInboxTab"
      | "GotInbox"
      | "FailedInbox"
      | "ClickedNotification"
      | "ClickedMarkAllRead"
      | "QueuedMarkRead"
      | "FailedMarkRead"
      | "MarkedRead";
  }
>;

const NOTIFICATION_MESSAGES: ReadonlySet<Message["_tag"]> = new Set([
  "TickedNotifications",
  "PolledUnread",
  "GotSystemNotices",
  "FailedSystemNotices",
  "DismissedSystemNotice",
  "ToggledInbox",
  "ClosedInbox",
  "SelectedInboxTab",
  "GotInbox",
  "FailedInbox",
  "ClickedNotification",
  "ClickedMarkAllRead",
  "QueuedMarkRead",
  "FailedMarkRead",
  "MarkedRead",
]);

export const isNotificationMessage = (message: Message): message is NotificationMessage =>
  NOTIFICATION_MESSAGES.has(message._tag);

export const initialNotifications: NotificationsState = {
  unread: 0,
  etag: null,
  inboxOpen: false,
  tab: "unread",
  items: Remote.idle,
  notices: [],
  noticesRequested: false,
  dismissed: [],
};

export interface NotificationsReturn {
  readonly model: Model;
  readonly commands?: ReadonlyArray<Command.Command<Message | Component.Noop, RunApi>>;
  /** In-app path to open after the update. */
  readonly navigate?: string;
}

// --- Commands ------------------------------------------------------------------------------------

const decodeCount = Schema.decodeUnknownEffect(Schema.fromJsonString(UnreadCountView));

/** The typed client drops non-revision ETags, so the conditional poll reads the header itself. */
export const fetchUnread = Effect.fn("fetchUnread")(
  function* (etag: string | null) {
    const response = yield* site({
      method: "GET",
      path: `${API_PREFIX}/notifications/unread-count`,
      headers: etag === null ? {} : { "if-none-match": etag },
    });
    const { etag: fresh } = response.headers;
    const next = fresh ?? etag;
    if (response.status === 304) return Message.PolledUnread({ count: null, etag: next });
    if (response.status !== 200) return Message.PolledUnread({ count: null, etag });
    const body = yield* decodeCount(responseText(response));
    return Message.PolledUnread({ count: body.count, etag: next });
  },
  (effect, etag) => Effect.orElseSucceed(effect, () => Message.PolledUnread({ count: null, etag })),
);

const cmdPollUnread = (etag: string | null) =>
  apiCommand(Message, "Notifications.UnreadCount", fetchUnread(etag));

const dismissedKey = (key: string): string => `kvitbit.systemNotice.dismissed:${key}`;

const isDismissed = (key: string) =>
  Effect.flatMap(LocalStore, (store) => store.keyValue.get("session", dismissedKey(key))).pipe(
    Effect.map((value) => Option.contains(value, "1")),
  );

const cmdLoadNotices = () =>
  apiCommand(
    Message,
    "Notifications.SystemNotices",
    Effect.flatMap(
      request(
        (c) => c.notifications.systemNotices(),
        (data) => Option.some(data.notices),
        () => Option.none(),
      ),
      Option.match({
        onNone: (): Effect.Effect<Message> => Effect.succeed(Message.FailedSystemNotices()),
        onSome: (notices): Effect.Effect<Message, never, LocalStore> =>
          Effect.map(
            Effect.forEach(
              Arr.map(notices, ViewModels.systemNoticeKey),
              (key) => Effect.map(isDismissed(key), (dismissed) => (dismissed ? [key] : [])),
              { concurrency: 1 },
            ),
            (keys) => Message.GotSystemNotices({ notices, dismissed: Arr.flatten(keys) }),
          ),
      }),
    ),
  );

const cmdLoadInbox = (seq: number, tab: NotificationsState["tab"], today: string) =>
  apiCommand(
    Message,
    "Notifications.List",
    settle(
      Effect.gen(function* () {
        const store = yield* LocalStore;
        const page = yield* store.online((c) =>
          c.notifications.list({ query: tab === "unread" ? { unread: "true" } : {} }),
        );
        const rows = yield* pendingIntents({ _tag: "Account" }).pipe(
          Effect.orElseSucceed(() => []),
        );
        const pending = new Set(
          Arr.flatMap(rows, (row) =>
            row.kind === "notifications.markRead" && row.state._tag !== "Blocked"
              ? [row.payload]
              : [],
          ),
        );
        if (tab === "unread") return Arr.filter(page.items, (item) => !pending.has(item.id));
        return Arr.map(page.items, (item) =>
          item.readAt === null && pending.has(item.id) ? { ...item, readAt: today } : item,
        );
      }),
      (items): Message => Message.GotInbox({ seq, items }),
      (failure): Message => Message.FailedInbox({ seq, failure }),
    ),
  );

const cmdMarkRead = (id: NotificationId) =>
  apiCommand(
    Message,
    "Notifications.MarkRead",
    queuedWrite(
      "notifications.markRead",
      { id },
      {
        confirmed: (): Message => Message.MarkedRead(),
        queued: (): Message => Message.QueuedMarkRead(),
        failed: (): Message => Message.FailedMarkRead({ id }),
      },
    ),
  );

const cmdMarkAllRead = () =>
  apiCommand(
    Message,
    "Notifications.MarkAllRead",
    request(
      (c) => c.notifications.markAllRead(),
      () => Message.MarkedRead(),
      () => Message.MarkedRead(),
    ),
  );

const cmdPersistDismissed = (key: string) =>
  Schema.Undefined.pipe(
    apiCommand(
      "Notifications.PersistDismissed",
      Effect.flatMap(LocalStore, (store) =>
        store.keyValue.set("session", dismissedKey(key), "1"),
      ).pipe(Effect.as(undefined)),
    ),
    Command.asNoop,
  );

// --- Update --------------------------------------------------------------------------------------

const withState = (model: Model, patch: Partial<NotificationsState>): Model => ({
  ...model,
  notifications: { ...model.notifications, ...patch },
});

const loadInbox = (model: Model, tab: NotificationsState["tab"]): NotificationsReturn => {
  const items = Remote.load(model.notifications.items);
  return {
    model: withState(model, { tab, items, inboxOpen: true }),
    commands: [cmdLoadInbox(Remote.seqOf(items), tab, model.today)],
  };
};

/** Local read state after a click or Mark all read (the server confirms on the next poll). */
const markLocal = (model: Model, id: NotificationId | "all"): Model => {
  const items = model.notifications.items;
  if (items._tag !== "Loaded" && items._tag !== "Refreshing") return model;
  const readAt = model.today;
  const data = Arr.map(items.data, (item) =>
    item.readAt === null && (id === "all" || item.id === id) ? { ...item, readAt } : item,
  );
  return withState(model, { items: { ...items, data } });
};

const unreadItem = (model: Model, id: NotificationId) =>
  Arr.findFirst(
    Remote.dataOf(model.notifications.items) ?? [],
    (item) => item.id === id && item.readAt === null,
  );

const workspaceSlug = (model: Model, workspaceId: string) =>
  model.session._tag === "SignedIn"
    ? Arr.findFirst(model.session.workspaces, (w) => w.id === workspaceId).pipe(
        Option.map((w) => w.slug),
      )
    : Option.none();

/** Marks the row read, then opens its target in the notification's workspace when it is known. */
const clickNotification = (model: Model, id: NotificationId): NotificationsReturn => {
  const view = Arr.findFirst(Remote.dataOf(model.notifications.items) ?? [], (i) => i.id === id);
  if (Option.isNone(view)) return { model };
  const wasUnread = Option.isSome(unreadItem(model, id));
  const marked = withState(markLocal(model, id), {
    unread: Math.max(0, model.notifications.unread - (wasUnread ? 1 : 0)),
  });
  const slug = workspaceSlug(model, view.value.workspaceId);
  const commands = wasUnread ? [cmdMarkRead(id)] : [];
  if (Option.isNone(slug)) return { model: marked, commands };
  const target = ViewModels.notificationItem(view.value).target;
  return {
    model: withState(marked, { inboxOpen: false }),
    commands,
    navigate: href(ViewModels.notificationRoute({ target, ws: slug.value })),
  };
};

/** Refetches System Notices on every tick so added or expired notices reach open tabs; skips while one is in flight. */
const tick = (model: Model): NotificationsReturn => {
  if (model.session._tag !== "SignedIn") return { model };
  const loadNotices = !model.notifications.noticesRequested;
  return {
    model: loadNotices ? withState(model, { noticesRequested: true }) : model,
    commands: [cmdPollUnread(model.notifications.etag), ...(loadNotices ? [cmdLoadNotices()] : [])],
  };
};

const pollResult = (
  model: Model,
  { count, etag }: { readonly count: number | null; readonly etag: string | null },
): NotificationsReturn => ({
  model: withState(model, { etag, unread: count ?? model.notifications.unread }),
});

const updateInbox = (model: Model, message: NotificationMessage): NotificationsReturn => {
  const state = model.notifications;
  switch (message._tag) {
    case "ToggledInbox":
      return state.inboxOpen
        ? { model: withState(model, { inboxOpen: false }) }
        : loadInbox(model, state.tab);
    case "ClosedInbox":
      return { model: withState(model, { inboxOpen: false }) };
    case "SelectedInboxTab":
      return message.tab === state.tab ? { model } : loadInbox(model, message.tab);
    case "GotInbox":
      return {
        model: withState(model, { items: Remote.succeed(state.items, message.seq, message.items) }),
      };
    case "FailedInbox":
      return {
        model: withState(model, { items: Remote.fail(state.items, message.seq, message.failure) }),
      };
    default:
      return { model };
  }
};

const restoreUnread = (model: Model, id: NotificationId): NotificationsReturn => {
  const { items, unread } = model.notifications;
  if (items._tag !== "Loaded" && items._tag !== "Refreshing")
    return { model, commands: [cmdPollUnread(null)] };
  if (!Arr.some(items.data, (item) => item.id === id && item.readAt === model.today))
    return { model };
  const data = Arr.map(items.data, (item) => (item.id === id ? { ...item, readAt: null } : item));
  return {
    model: withState(model, { items: { ...items, data }, unread: unread + 1, etag: null }),
    commands: [cmdPollUnread(null)],
  };
};

const updateNotificationsImpl = (
  model: Model,
  message: NotificationMessage,
): NotificationsReturn => {
  switch (message._tag) {
    case "TickedNotifications":
      return tick(model);
    case "PolledUnread":
      return pollResult(model, message);
    case "GotSystemNotices":
      return {
        model: withState(model, {
          notices: message.notices,
          dismissed: message.dismissed,
          noticesRequested: false,
        }),
      };
    case "FailedSystemNotices":
      return { model: withState(model, { noticesRequested: false }) };
    case "DismissedSystemNotice":
      return {
        model: withState(model, { dismissed: [...model.notifications.dismissed, message.key] }),
        commands: [cmdPersistDismissed(message.key)],
      };
    case "ClickedNotification":
      return clickNotification(model, message.id);
    case "ClickedMarkAllRead":
      return {
        model: withState(markLocal(model, "all"), { unread: 0 }),
        commands: [cmdMarkAllRead()],
      };
    case "QueuedMarkRead":
      return { model };
    case "FailedMarkRead":
      return restoreUnread(model, message.id);
    case "MarkedRead":
      return { model, commands: [cmdPollUnread(model.notifications.etag)] };
    default:
      return updateInbox(model, message);
  }
};

export const updateNotifications: {
  (message: NotificationMessage): (model: Model) => NotificationsReturn;
  (model: Model, message: NotificationMessage): NotificationsReturn;
} = Fn.dual(2, updateNotificationsImpl);

// --- Subscription --------------------------------------------------------------------------------

const POLL_INTERVAL = "60 seconds";

/** Polls while signed in: at once, every minute, and when the window regains focus. */
export const notificationsSubscription = ({ session }: Model) =>
  session._tag === "SignedIn"
    ? [
        Subscription.make("notifications-poll", [session.user.id] as const, () =>
          Stream.merge(
            Stream.tick(POLL_INTERVAL),
            Stream.suspend(() => Stream.fromEventListener(globalThis, "focus")),
          ).pipe(Stream.map(() => Message.TickedNotifications())),
        ),
      ]
    : [];

// --- Web Push enrollment -------------------------------------------------------------------------

/** Served from `public/`; scope `/` so it never overlaps the mobile PWA worker under `/app/`. */
export const PUSH_WORKER_URL = "/push-sw.js";

export type WebPushEnrollment =
  | { readonly _tag: "Subscribed"; readonly token: string; readonly deviceLabel: string }
  | { readonly _tag: "Unsupported" }
  | { readonly _tag: "Denied" }
  | { readonly _tag: "Failed" };

const BROWSERS: ReadonlyArray<readonly [RegExp, string]> = [
  [/Edg\//, "Edge"],
  [/OPR\//, "Opera"],
  [/Firefox\//, "Firefox"],
  [/Chrome\//, "Chrome"],
  [/Safari\//, "Safari"],
];

const SYSTEMS: ReadonlyArray<readonly [RegExp, string]> = [
  [/Android/, "Android"],
  [/iPhone|iPad/, "iOS"],
  [/Windows/, "Windows"],
  [/Mac OS X|Macintosh/, "macOS"],
  [/CrOS/, "ChromeOS"],
  [/Linux/, "Linux"],
];

const firstMatch = (table: ReadonlyArray<readonly [RegExp, string]>, userAgent: string) =>
  Arr.findFirst(table, ([pattern]) => pattern.test(userAgent)).pipe(Option.map(([, name]) => name));

/** A short device label such as "Firefox · Linux"; "Browser" when the agent is unknown. */
export const webPushDeviceLabel = (userAgent: string): string =>
  Arr.join(
    Arr.getSomes([firstMatch(BROWSERS, userAgent), firstMatch(SYSTEMS, userAgent)]),
    " · ",
  ) || "Browser";

/** The VAPID key is base64url; `PushManager.subscribe` takes its raw bytes. */
export const vapidKeyBytes = (publicKey: string): Uint8Array<ArrayBuffer> => {
  // atob's forgiving decode accepts the unpadded form.
  const binary = globalThis.atob(Str.replaceAll("_", "/")(Str.replaceAll("-", "+")(publicKey)));
  return Uint8Array.from(binary, (char) => Option.getOrElse(Str.charCodeAt(char, 0), () => 0));
};

const encodeSubscription = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));

const pushFailed: WebPushEnrollment = { _tag: "Failed" };

const tryPush = <A>(evaluate: () => PromiseLike<A>) =>
  Effect.tryPromise({ try: evaluate, catch: () => pushFailed });

/**
 * Asks for notification permission (run from a click), registers the push worker and returns the
 * browser's subscription. An existing subscription is reused, so a retry yields the same token
 * and the server's token-hash upsert keeps one device.
 */
export const enrollWebPush = Effect.fn("enrollWebPush")(
  function* (publicKey: string) {
    const container = browserServiceWorker();
    const permission = globalThis.Notification;
    if (container === undefined || permission === undefined || !("PushManager" in globalThis)) {
      return { _tag: "Unsupported" } satisfies WebPushEnrollment;
    }
    const granted = yield* tryPush(() => permission.requestPermission());
    if (granted !== "granted") return { _tag: "Denied" } satisfies WebPushEnrollment;
    yield* tryPush(() => container.register(PUSH_WORKER_URL, { scope: "/" }));
    const registration = yield* tryPush(() => container.ready);
    const existing = yield* tryPush(() => registration.pushManager.getSubscription());
    const subscription =
      existing ??
      (yield* tryPush(() =>
        registration.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: vapidKeyBytes(publicKey),
        }),
      ));
    const token = yield* encodeSubscription(subscription.toJSON()).pipe(
      Effect.catch((error) =>
        Effect.logWarning("Web push subscription could not be encoded", error).pipe(
          Effect.andThen(Effect.fail(pushFailed)),
        ),
      ),
    );
    return {
      _tag: "Subscribed",
      token,
      deviceLabel: webPushDeviceLabel(browserUserAgent()),
    } satisfies WebPushEnrollment;
  },
  (effect): Effect.Effect<WebPushEnrollment> =>
    Effect.catch(effect, (failure) => Effect.succeed(failure)),
);
