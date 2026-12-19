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
  ContactId,
  DocumentId,
  decodeAlertParams,
  ExpenseId,
  type Localized,
  type NotificationChannel,
  type PushPlatform,
  topicDefaultEnabled,
  type UnknownAlertParams,
  type WorkspaceSlug,
} from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import * as Match from "effect/Match";
import * as Option from "effect/Option";
import * as Order from "effect/Order";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import type { MessageKey } from "../i18n/catalog";
import type { Locale } from "../i18n/locale";
import { message } from "../i18n/translate";
import type { Text } from "../text";
import type { Route } from "./routes";

type SystemNotice = (typeof SystemNotices.Type)["notices"][number];

/** Where a notification leads, before the workspace slug is known. */
export type NotificationTarget =
  | { readonly _tag: "Document"; readonly id: DocumentId }
  | { readonly _tag: "Expense"; readonly id: ExpenseId }
  | { readonly _tag: "Expenses" }
  | { readonly _tag: "Contact"; readonly id: ContactId }
  | { readonly _tag: "Contacts" }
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

interface Presented {
  readonly title: Text;
  readonly body: Text;
  readonly target: NotificationTarget;
}

const presentKnown = Match.type<AlertParams>().pipe(
  Match.discriminatorsExhaustive("topic")({
    "document.delivery_failed": presentDeliveryFailed,
    "recurring.failed": presentRecurringFailed,
    "export.failed": (): Presented => ({
      title: message("notifications.topic.export.failed.title"),
      body: message("notifications.topic.export.failed.body"),
      target: { _tag: "Dashboard" },
    }),
    "member.joined": (p): Presented => ({
      title: message("notifications.topic.member.joined.title"),
      body: message("notifications.topic.member.joined.body", { role: p.role }),
      target: { _tag: "Settings", section: "team" },
    }),
    "workspace.api_key_created": (p): Presented => ({
      title: message("notifications.topic.workspace.api_key_created.title"),
      body: message("notifications.topic.workspace.api_key_created.body", { name: p.name }),
      target: { _tag: "Settings", section: "apiKeys" },
    }),
    "carddav.server_unstable": (p): Presented => ({
      title: message("notifications.topic.carddav.server_unstable.title"),
      body: message("notifications.topic.carddav.server_unstable.body", {
        name: p.serverName,
        count: p.consecutiveFailures,
      }),
      target: { _tag: "CarddavServer", serverId: p.serverId },
    }),
    "carddav.server_damaged": (p): Presented => ({
      title: message("notifications.topic.carddav.server_damaged.title"),
      body: message("notifications.topic.carddav.server_damaged.body", {
        name: p.serverName,
        count: p.pausedScheduleCount,
      }),
      target: { _tag: "CarddavServer", serverId: p.serverId },
    }),
    "bank_payment.matched": presentBankPaymentMatched,
    "bank_payment.unmatched": presentBankPaymentUnmatched,
    "bank_mail_feed.failed": (p): Presented => {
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
    },
    "document.issued": presentDocumentIssued,
    "document.cancelled": (p): Presented => ({
      title: message("notifications.topic.document.cancelled.title"),
      body: message("notifications.topic.document.cancelled.body", {
        number: p.documentNumber ?? "—",
      }),
      target: documentTarget(p.documentId),
    }),
    "document.paid": (p): Presented => ({
      title: message("notifications.topic.document.paid.title"),
      body: message("notifications.topic.document.paid.body", {
        number: p.documentNumber ?? "—",
        amount: p.paidAmount,
        currency: p.currency,
      }),
      target: documentTarget(p.documentId),
    }),
    "payment.recorded": presentPaymentRecorded,
    "payment.removed": presentPaymentRemoved,
    "expense.created": presentExpenseCreated,
    "expense.deleted": presentExpenseDeleted,
    "contact.created": (p): Presented => ({
      title: message("notifications.topic.contact.created.title"),
      body: message("notifications.topic.contact.created.body", { name: p.name }),
      target: contactTarget(p.contactId),
    }),
    "contact.updated": (p): Presented => ({
      title: message("notifications.topic.contact.updated.title"),
      body: message("notifications.topic.contact.updated.body", { name: p.name }),
      target: contactTarget(p.contactId),
    }),
  }),
);

type ParamsOf<T extends AlertTopic> = Extract<AlertParams, { readonly topic: T }>;

function presentDeliveryFailed(p: ParamsOf<"document.delivery_failed">): Presented {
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

function presentRecurringFailed(p: ParamsOf<"recurring.failed">): Presented {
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
}

function presentDocumentIssued(p: ParamsOf<"document.issued">): Presented {
  return {
    title: message("notifications.topic.document.issued.title"),
    body:
      p.contactName === null
        ? message("notifications.topic.document.issued.body", {
            number: p.documentNumber,
            amount: p.grossAmount,
            currency: p.currency,
          })
        : message("notifications.topic.document.issued.bodyContact", {
            number: p.documentNumber,
            contact: p.contactName,
            amount: p.grossAmount,
            currency: p.currency,
          }),
    target: documentTarget(p.documentId),
  };
}

function presentPaymentRecorded(p: ParamsOf<"payment.recorded">): Presented {
  return {
    title: message("notifications.topic.payment.recorded.title"),
    body:
      p.documentNumber === null
        ? message("notifications.topic.payment.recorded.body", {
            amount: p.amount,
            currency: p.currency,
          })
        : message("notifications.topic.payment.recorded.bodyDocument", {
            amount: p.amount,
            currency: p.currency,
            number: p.documentNumber,
          }),
    target: paymentTarget(p.targetKind, p.targetId),
  };
}

function presentPaymentRemoved(p: ParamsOf<"payment.removed">): Presented {
  return {
    title: message("notifications.topic.payment.removed.title"),
    body:
      p.documentNumber === null
        ? message("notifications.topic.payment.removed.body", {
            amount: p.amount,
            currency: p.currency,
          })
        : message("notifications.topic.payment.removed.bodyDocument", {
            amount: p.amount,
            currency: p.currency,
            number: p.documentNumber,
          }),
    target: paymentTarget(p.targetKind, p.targetId),
  };
}

function presentExpenseCreated(p: ParamsOf<"expense.created">): Presented {
  const detail = expenseDetail(p);
  return {
    title: message("notifications.topic.expense.created.title"),
    body:
      detail === null
        ? message("notifications.topic.expense.created.body")
        : message("notifications.topic.expense.created.bodyDetail", { detail }),
    target: expenseTarget(p.expenseId),
  };
}

function presentExpenseDeleted(p: ParamsOf<"expense.deleted">): Presented {
  const detail = expenseDetail(p);
  return {
    title: message("notifications.topic.expense.deleted.title"),
    body:
      detail === null
        ? message("notifications.topic.expense.deleted.body")
        : message("notifications.topic.expense.deleted.bodyDetail", { detail }),
    target: { _tag: "Expenses" },
  };
}

const decodeDocumentId = Schema.decodeUnknownOption(DocumentId);
const decodeExpenseId = Schema.decodeUnknownOption(ExpenseId);
const decodeContactId = Schema.decodeUnknownOption(ContactId);
const decodeBankMovementId = Schema.decodeUnknownOption(BankMovementId);

function documentTarget(id: string): NotificationTarget {
  return Option.match(decodeDocumentId(id), {
    onNone: (): NotificationTarget => ({ _tag: "Dashboard" }),
    onSome: (doc): NotificationTarget => ({ _tag: "Document", id: doc }),
  });
}

function bankMovementTarget(id: string | null, fallback: NotificationTarget): NotificationTarget {
  return id === null
    ? fallback
    : Option.match(decodeBankMovementId(id), {
        onNone: () => fallback,
        onSome: (movementId): NotificationTarget => ({ _tag: "BankMovement", id: movementId }),
      });
}

function presentBankPaymentMatched(p: ParamsOf<"bank_payment.matched">): Presented {
  return {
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
  };
}

function presentBankPaymentUnmatched(p: ParamsOf<"bank_payment.unmatched">): Presented {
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
}

function expenseTarget(id: string): NotificationTarget {
  return Option.match(decodeExpenseId(id), {
    onNone: (): NotificationTarget => ({ _tag: "Expenses" }),
    onSome: (expense): NotificationTarget => ({ _tag: "Expense", id: expense }),
  });
}

function contactTarget(id: string): NotificationTarget {
  return Option.match(decodeContactId(id), {
    onNone: (): NotificationTarget => ({ _tag: "Contacts" }),
    onSome: (contact): NotificationTarget => ({ _tag: "Contact", id: contact }),
  });
}

function paymentTarget(targetKind: "document" | "expense", targetId: string): NotificationTarget {
  return targetKind === "document" ? documentTarget(targetId) : expenseTarget(targetId);
}

function expenseDetail({
  description,
  supplierName,
  amount,
  currency,
}: {
  readonly description: string | null;
  readonly supplierName?: string | null;
  readonly amount: string | null;
  readonly currency: string | null;
}): string | null {
  const label = description ?? supplierName ?? null;
  const formattedAmount = amount !== null && currency !== null ? `${amount} ${currency}` : null;
  if (label !== null && formattedAmount !== null) return `${label} (${formattedAmount})`;
  return label ?? formattedAmount;
}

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
    case "Expense":
      return { _tag: "Expense", ws, id: target.id, mode: "view" };
    case "Expenses":
      return { _tag: "Expenses", ws, query: {} };
    case "Contact":
      return { _tag: "Contact", ws, id: target.id, mode: "view" };
    case "Contacts":
      return { _tag: "Contacts", ws, query: {} };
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
export const OPERATIONAL_ALERT_TOPICS: ReadonlyArray<AlertTopic> = Arr.filter(
  NOTIFICATION_TOPICS,
  topicDefaultEnabled,
);
export const BUSINESS_ALERT_TOPICS: ReadonlyArray<AlertTopic> = Arr.filter(
  NOTIFICATION_TOPICS,
  (topic) => !topicDefaultEnabled(topic),
);
export const NOTIFICATION_CHANNELS: ReadonlyArray<NotificationChannel> = ["email", "in_app"];

export interface NotificationChannelOptions {
  readonly push?: boolean;
  readonly webhook?: boolean;
}

/**
 * The preference columns: push shows when server push is enabled (ADR-0010), and webhook shows
 * when personal webhooks are enabled (ADR-0016). Pass a boolean for push only, or an options
 * object to enable push and/or personal webhooks.
 */
export const notificationChannels = (
  input: boolean | NotificationChannelOptions,
): ReadonlyArray<NotificationChannel> => {
  const push = Predicate.isBoolean(input) ? input : (input.push ?? false);
  const webhook = Predicate.isBoolean(input) ? false : (input.webhook ?? false);
  return [
    ...NOTIFICATION_CHANNELS,
    ...(push ? (["push"] as const) : []),
    ...(webhook ? (["webhook"] as const) : []),
  ];
};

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

const TOPIC_LABELS = {
  "document.delivery_failed": "account.notifications.topic.document.delivery_failed",
  "recurring.failed": "account.notifications.topic.recurring.failed",
  "export.failed": "account.notifications.topic.export.failed",
  "member.joined": "account.notifications.topic.member.joined",
  "workspace.api_key_created": "account.notifications.topic.workspace.api_key_created",
  "carddav.server_unstable": "account.notifications.topic.carddav.server_unstable",
  "carddav.server_damaged": "account.notifications.topic.carddav.server_damaged",
  "bank_payment.matched": "account.notifications.topic.bank_payment.matched",
  "bank_payment.unmatched": "account.notifications.topic.bank_payment.unmatched",
  "bank_mail_feed.failed": "account.notifications.topic.bank_mail_feed.failed",
  "document.issued": "account.notifications.topic.document.issued",
  "document.cancelled": "account.notifications.topic.document.cancelled",
  "document.paid": "account.notifications.topic.document.paid",
  "payment.recorded": "account.notifications.topic.payment.recorded",
  "payment.removed": "account.notifications.topic.payment.removed",
  "expense.created": "account.notifications.topic.expense.created",
  "expense.deleted": "account.notifications.topic.expense.deleted",
  "contact.created": "account.notifications.topic.contact.created",
  "contact.updated": "account.notifications.topic.contact.updated",
} as const satisfies { readonly [T in AlertTopic]: MessageKey };

export const topicLabel = (topic: AlertTopic): Text => ({ key: TOPIC_LABELS[topic] });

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

/** One row per topic with a cell per channel; a missing row uses `topicDefaultEnabled(topic)`. */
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
        enabled: locked || (p?.enabled ?? topicDefaultEnabled(topic)),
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

/** Stable dismissal key: a changed notice version shows again after a dismissal. */
export const systemNoticeKey = (notice: LocalizableSystemNotice): string =>
  `${notice.id}:${notice.version}`;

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
