/**
 * Member Alerts inbox, bell badge, account notification preferences and the System Notice
 * (ADR-0009 phase 1): pure presenters shared by Web and Mobile.
 */
import type {
  NotificationPreferences,
  NotificationView,
  PushDeviceView,
  SystemNotices,
} from "@kvitbit/api-contract";
import {
  type AlertParams,
  type AlertSeverity,
  AlertTopic,
  BankMovementId,
  byLocale,
  DocumentId,
  decodeAlertParams,
  type Localized,
  type NotificationChannel,
  type PushPlatform,
  type UnknownAlertParams,
  type WorkspaceSlug,
} from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import * as Option from "effect/Option";
import * as Order from "effect/Order";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import type { Locale } from "../i18n/locale";
import { message } from "../i18n/translate";
import type { Text } from "../text";
import type { Route } from "./routes";

type SystemNotice = (typeof SystemNotices.Type)["notices"][number];

/** Where a notification leads, before the workspace slug is known. */
export type NotificationTarget =
  | { readonly _tag: "Document"; readonly id: DocumentId }
  | { readonly _tag: "BankMovement"; readonly id: BankMovementId }
  | { readonly _tag: "BankMovements" }
  | { readonly _tag: "Templates" }
  | { readonly _tag: "Dashboard" }
  | { readonly _tag: "Settings"; readonly section: "team" | "apiKeys" | "bankAccounts" }
  /** A BYO address book (resource `carddav_server`); links to its address book settings. */
  | { readonly _tag: "CarddavServer"; readonly serverId: string };

export interface NotificationItem {
  readonly id: NotificationView["id"];
  readonly workspaceId: NotificationView["workspaceId"];
  readonly severity: AlertSeverity;
  readonly unread: boolean;
  readonly createdAt: string;
  readonly title: Text;
  readonly body: Text;
  readonly target: NotificationTarget;
}

const decodeDocumentId = Schema.decodeUnknownOption(DocumentId);
const decodeBankMovementId = Schema.decodeUnknownOption(BankMovementId);

const documentTarget = (id: string): NotificationTarget =>
  Option.match(decodeDocumentId(id), {
    onNone: (): NotificationTarget => ({ _tag: "Dashboard" }),
    onSome: (doc): NotificationTarget => ({ _tag: "Document", id: doc }),
  });

const bankMovementTarget = (id: string | null, fallback: NotificationTarget): NotificationTarget =>
  id === null
    ? fallback
    : Option.match(decodeBankMovementId(id), {
        onNone: () => fallback,
        onSome: (movementId): NotificationTarget => ({ _tag: "BankMovement", id: movementId }),
      });

interface Presented {
  readonly title: Text;
  readonly body: Text;
  readonly target: NotificationTarget;
}

const presentBankPaymentMatched = (
  p: Extract<AlertParams, { readonly topic: "bank_payment.matched" }>,
): Presented => ({
  title: message("notifications.topic.bank_payment.matched.title"),
  body:
    p.targetLabel !== null && p.targetLabel !== ""
      ? message("notifications.topic.bank_payment.matched.bodyLabel", {
          amount: p.amount,
          currency: p.currency,
          label: p.targetLabel,
        })
      : message("notifications.topic.bank_payment.matched.body", {
          amount: p.amount,
          currency: p.currency,
        }),
  target: bankMovementTarget(p.movementId, { _tag: "BankMovements" }),
});

const presentBankPaymentUnmatched = (
  p: Extract<AlertParams, { readonly topic: "bank_payment.unmatched" }>,
): Presented => {
  if (p.movementId === null) {
    const authRejected = p.reason === "auth_rejected";
    return {
      title: message(
        authRejected
          ? "notifications.topic.bank_payment.auth_rejected.title"
          : "notifications.topic.bank_payment.parse_failed.title",
      ),
      body: message(
        authRejected
          ? "notifications.topic.bank_payment.auth_rejected.body"
          : "notifications.topic.bank_payment.parse_failed.body",
      ),
      target: { _tag: "Settings", section: "bankAccounts" },
    };
  }
  return {
    title: message("notifications.topic.bank_payment.unmatched.title"),
    body:
      p.amount !== null && p.currency !== null
        ? message("notifications.topic.bank_payment.unmatched.bodyAmount", {
            amount: p.amount,
            currency: p.currency,
          })
        : message("notifications.topic.bank_payment.unmatched.body"),
    target: bankMovementTarget(p.movementId, { _tag: "BankMovements" }),
  };
};

const presentKnown = (p: AlertParams): Presented => {
  switch (p.topic) {
    case "document.delivery_failed": {
      const number = p.documentNumber ?? "—";
      return {
        title: message("notifications.topic.document.delivery_failed.title"),
        body:
          p.reason === null
            ? message("notifications.topic.document.delivery_failed.body", { number })
            : message("notifications.topic.document.delivery_failed.bodyReason", {
                number,
                reason: p.reason,
              }),
        target: documentTarget(p.documentId),
      };
    }
    case "recurring.failed":
      return {
        title: message("notifications.topic.recurring.failed.title"),
        body:
          p.reason === null
            ? message("notifications.topic.recurring.failed.body", { occurrence: p.occurrence })
            : message("notifications.topic.recurring.failed.bodyReason", {
                occurrence: p.occurrence,
                reason: p.reason,
              }),
        target: { _tag: "Templates" },
      };
    case "export.failed":
      return {
        title: message("notifications.topic.export.failed.title"),
        body: message("notifications.topic.export.failed.body"),
        target: { _tag: "Dashboard" },
      };
    case "member.joined":
      return {
        title: message("notifications.topic.member.joined.title"),
        body: message("notifications.topic.member.joined.body", { role: p.role }),
        target: { _tag: "Settings", section: "team" },
      };
    case "workspace.api_key_created":
      return {
        title: message("notifications.topic.workspace.api_key_created.title"),
        body: message("notifications.topic.workspace.api_key_created.body", { name: p.name }),
        target: { _tag: "Settings", section: "apiKeys" },
      };
    case "carddav.server_unstable":
      return {
        title: message("notifications.topic.carddav.server_unstable.title"),
        body: message("notifications.topic.carddav.server_unstable.body", {
          name: p.serverName,
          count: p.consecutiveFailures,
        }),
        target: { _tag: "CarddavServer", serverId: p.serverId },
      };
    case "carddav.server_damaged":
      return {
        title: message("notifications.topic.carddav.server_damaged.title"),
        body: message("notifications.topic.carddav.server_damaged.body", {
          name: p.serverName,
          count: p.pausedScheduleCount,
        }),
        target: { _tag: "CarddavServer", serverId: p.serverId },
      };
    case "bank_payment.matched":
      return presentBankPaymentMatched(p);
    case "bank_payment.unmatched":
      return presentBankPaymentUnmatched(p);
    case "bank_mail_feed.failed": {
      const authRejected = p.reason === "auth_rejected";
      return {
        title: message(
          authRejected
            ? "notifications.topic.bank_payment.auth_rejected.title"
            : "notifications.topic.bank_payment.parse_failed.title",
        ),
        body: message(
          authRejected
            ? "notifications.topic.bank_payment.auth_rejected.body"
            : "notifications.topic.bank_payment.parse_failed.body",
        ),
        target: { _tag: "Settings", section: "bankAccounts" },
      };
    }
  }
};

const presentUnknown = (_: UnknownAlertParams): Presented => ({
  title: message("notifications.topic.unknown.title"),
  body: message("notifications.topic.unknown.body"),
  target: { _tag: "Dashboard" },
});

/** One inbox row; a topic or params version this build does not know renders generically. */
export const notificationItem = (view: NotificationView): NotificationItem => {
  const params = decodeAlertParams(view);
  const presented = params.version === "unknown" ? presentUnknown(params) : presentKnown(params);
  return {
    id: view.id,
    workspaceId: view.workspaceId,
    severity: view.severity,
    unread: view.readAt === null,
    createdAt: view.createdAt,
    ...presented,
  };
};

/** The route of a target inside the workspace the notification belongs to. */
export const notificationRoute = ({
  target,
  ws,
}: {
  readonly target: NotificationTarget;
  readonly ws: WorkspaceSlug;
}): Route => {
  switch (target._tag) {
    case "Document":
      return { _tag: "Document", ws, id: target.id, tab: "history" };
    case "BankMovement":
      return { _tag: "BankMovement", ws, id: target.id };
    case "BankMovements":
      return { _tag: "BankMovements", ws, query: {} };
    case "Templates":
      return { _tag: "Templates", ws };
    case "Dashboard":
      return { _tag: "Dashboard", ws };
    case "Settings":
      return { _tag: "Settings", ws, section: target.section };
    case "CarddavServer":
      return { _tag: "Settings", ws, section: "addressBooks", serverId: target.serverId };
  }
};

export const UNREAD_BADGE_CAP = 99;

/** Badge label: none at zero, `99+` above the cap. */
export const unreadBadge = (count: number): string | undefined => {
  if (count <= 0) return undefined;
  return count > UNREAD_BADGE_CAP ? `${UNREAD_BADGE_CAP}+` : String(count);
};

export const bellLabel = (count: number): Text =>
  count > 0 ? message("notifications.bellUnread", { count }) : message("notifications.bell");

export type InboxTab = "unread" | "all";

export const inboxEmptyText = (tab: InboxTab): Text =>
  tab === "unread" ? message("notifications.empty.unread") : message("notifications.empty.all");

/** Marks one row (or all rows) read locally after a successful POST. */
export const markItemsRead = ({
  items,
  id,
}: {
  readonly items: ReadonlyArray<NotificationItem>;
  readonly id: NotificationItem["id"] | "all";
}): ReadonlyArray<NotificationItem> =>
  Arr.map(items, (item) => (id === "all" || item.id === id ? { ...item, unread: false } : item));

// --- Preferences ---------------------------------------------------------------------------------

export const NOTIFICATION_TOPICS: ReadonlyArray<AlertTopic> = AlertTopic.literals;
export const NOTIFICATION_CHANNELS: ReadonlyArray<NotificationChannel> = ["email", "in_app"];

/** The preference columns; push shows only when the server has push enabled (ADR-0010). */
export const notificationChannels = (pushEnabled: boolean): ReadonlyArray<NotificationChannel> =>
  pushEnabled ? [...NOTIFICATION_CHANNELS, "push"] : NOTIFICATION_CHANNELS;

export interface PreferenceCell {
  readonly channel: NotificationChannel;
  readonly enabled: boolean;
  /** In-app cell of a topic with `mandatoryInApp`: shown checked and locked. */
  readonly locked: boolean;
  readonly label: Text;
}

export interface PreferenceRow {
  readonly topic: AlertTopic;
  readonly label: Text;
  readonly cells: ReadonlyArray<PreferenceCell>;
}

type Preferences = typeof NotificationPreferences.Type;
type PreferenceView = Preferences["preferences"][number];

export const topicLabel = (topic: AlertTopic): Text => {
  switch (topic) {
    case "document.delivery_failed":
      return message("account.notifications.topic.document.delivery_failed");
    case "recurring.failed":
      return message("account.notifications.topic.recurring.failed");
    case "export.failed":
      return message("account.notifications.topic.export.failed");
    case "member.joined":
      return message("account.notifications.topic.member.joined");
    case "workspace.api_key_created":
      return message("account.notifications.topic.workspace.api_key_created");
    case "carddav.server_unstable":
      return message("account.notifications.topic.carddav.server_unstable");
    case "carddav.server_damaged":
      return message("account.notifications.topic.carddav.server_damaged");
    case "bank_payment.matched":
      return message("account.notifications.topic.bank_payment.matched");
    case "bank_payment.unmatched":
      return message("account.notifications.topic.bank_payment.unmatched");
    case "bank_mail_feed.failed":
      return message("account.notifications.topic.bank_mail_feed.failed");
  }
};

export const channelLabel = (channel: NotificationChannel): Text => {
  switch (channel) {
    case "email":
      return message("account.notifications.channel.email");
    case "in_app":
      return message("account.notifications.channel.in_app");
    case "push":
      return message("account.notifications.channel.push");
    case "webhook":
      return message("account.notifications.channel.webhook");
  }
};

const findPreference = (
  prefs: ReadonlyArray<PreferenceView>,
  topic: AlertTopic,
  channel: NotificationChannel,
): PreferenceView | undefined =>
  Option.getOrUndefined(Arr.findFirst(prefs, (p) => p.topic === topic && p.channel === channel));

/** One row per topic with a cell per channel; a missing row reads as enabled. */
export const preferenceRowsFor = ({
  prefs,
  channels,
}: {
  readonly prefs: Preferences;
  readonly channels: ReadonlyArray<NotificationChannel>;
}): ReadonlyArray<PreferenceRow> =>
  Arr.map(NOTIFICATION_TOPICS, (topic) => ({
    topic,
    label: topicLabel(topic),
    cells: Arr.map(channels, (channel) => {
      const p = findPreference(prefs.preferences, topic, channel);
      const locked = p?.mandatory ?? false;
      return {
        channel,
        enabled: locked || (p?.enabled ?? true),
        locked,
        label: channelLabel(channel),
      };
    }),
  }));

/** Rows for the email and in-app channels. */
export const preferenceRows = (prefs: Preferences): ReadonlyArray<PreferenceRow> =>
  preferenceRowsFor({ prefs, channels: NOTIFICATION_CHANNELS });

/** The PATCH body for one toggle, or None when the cell is locked. */
export interface PreferenceToggle {
  readonly rows: ReadonlyArray<PreferenceRow>;
  readonly topic: AlertTopic;
  readonly channel: NotificationChannel;
  readonly enabled: boolean;
}

const findCell = ({ rows, topic, channel }: PreferenceToggle): Option.Option<PreferenceCell> =>
  Option.flatMap(
    Arr.findFirst(rows, (r) => r.topic === topic),
    (row) => Arr.findFirst(row.cells, (c) => c.channel === channel),
  );

export const preferencePatch = (
  toggle: PreferenceToggle,
): Option.Option<{
  readonly preferences: readonly [
    {
      readonly topic: AlertTopic;
      readonly channel: NotificationChannel;
      readonly enabled: boolean;
    },
  ];
}> => {
  const { topic, channel, enabled } = toggle;
  return findCell(toggle).pipe(
    Option.filter((cell) => !cell.locked),
    Option.map(() => ({ preferences: [{ topic, channel, enabled }] as const })),
  );
};

/** Optimistic local update of one toggle. */
export const setPreference = ({
  rows,
  topic,
  channel,
  enabled,
}: PreferenceToggle): ReadonlyArray<PreferenceRow> =>
  Arr.map(rows, (row) =>
    row.topic !== topic
      ? row
      : {
          ...row,
          cells: Arr.map(row.cells, (c) =>
            c.channel === channel && !c.locked ? { ...c, enabled } : c,
          ),
        },
  );

// --- Push devices (ADR-0010) --------------------------------------------------------------------

export interface PushDeviceRow {
  readonly id: PushDeviceView["id"];
  readonly label: string;
  readonly platform: Text;
  readonly lastSeenAt: string;
}

const platformLabel = (platform: PushPlatform): Text => {
  switch (platform) {
    case "android_fcm":
      return message("account.pushDevices.platform.android_fcm");
    case "ios_apns":
      return message("account.pushDevices.platform.ios_apns");
    case "web_push":
      return message("account.pushDevices.platform.web_push");
  }
};

/** Connected devices, most recently seen first. */
export const pushDeviceRows = (
  devices: ReadonlyArray<PushDeviceView>,
): ReadonlyArray<PushDeviceRow> =>
  Arr.map(
    Arr.sort(
      devices,
      Order.mapInput(Order.flip(Order.String), (d: PushDeviceView) => d.lastSeenAt),
    ),
    (d) => ({
      id: d.id,
      label: d.deviceLabel,
      platform: platformLabel(d.platform),
      lastSeenAt: d.lastSeenAt,
    }),
  );

/** The notice after a test push: delivered to the push service, or not. */
export const pushTestText = (sent: boolean): Text =>
  sent ? message("account.pushDevices.testSent") : message("account.pushDevices.testFailed");

// --- System Notice -------------------------------------------------------------------------------

/** Fallback language when a System Notice only carries Czech and English copy. */
const SYSTEM_NOTICE_LANGUAGE: Localized<"cs" | "en"> = {
  cs: "cs",
  en: "en",
  pl: "en",
  sk: "cs",
  uk: "en",
  vi: "en",
};

type LocalizableSystemNotice = Omit<SystemNotice, "text"> & {
  readonly text: { readonly cs: string; readonly en: string } & Readonly<
    Partial<Record<Locale, string | undefined>>
  >;
};

const EXTRA_NOTICE_LOCALES = ["pl", "sk", "uk", "vi"] as const;

/** Stable dismissal key: a changed notice text shows again after a dismissal. */
export const systemNoticeKey = (notice: LocalizableSystemNotice): string => {
  const base = `${notice.id}:${notice.severity}:${notice.text.en}:${notice.text.cs}`;
  const extra = Arr.filterMap(EXTRA_NOTICE_LOCALES, (l) => {
    const value = notice.text[l];
    return value === undefined ? Result.failVoid : Result.succeed(`${l}=${value}`);
  });
  return extra.length === 0 ? base : `${base}:${Arr.join(extra, ":")}`;
};

export const systemNoticeText = ({
  notice,
  locale,
}: {
  readonly notice: LocalizableSystemNotice;
  readonly locale: Locale;
}): string => {
  const direct = notice.text[locale];
  if (direct !== undefined && direct !== "") return direct;
  return notice.text[byLocale(locale, SYSTEM_NOTICE_LANGUAGE)];
};

/** Notices not yet dismissed in this session. */
export const visibleSystemNotices = <N extends LocalizableSystemNotice>({
  notices,
  dismissed,
}: {
  readonly notices: ReadonlyArray<N>;
  readonly dismissed: ReadonlySet<string>;
}): ReadonlyArray<N> => Arr.filter(notices, (n) => !dismissed.has(systemNoticeKey(n)));
