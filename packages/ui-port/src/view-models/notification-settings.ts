/**
 * Phase 3 notification settings (ADR-0011, ADR-0016): email digest cadence, time zone, quiet hours,
 * per-Workspace overrides, Workspace webhooks (rotation + delivery log), and Personal webhooks.
 * Pure presenters shared by Web and Mobile.
 */
import {
  type NotificationPreferences,
  type PersonalWebhookCreateInput,
  type PersonalWebhookPatchInput,
  type PersonalWebhookView,
  WEBHOOK_ROTATE_GRACE_DEFAULT_SECONDS,
  WEBHOOK_ROTATE_GRACE_MAX_SECONDS,
  type WebhookDeliveryStatus,
  type WebhookDeliveryView,
  type WebhookRotateInput,
  type WebhookView,
  type WorkspaceNotificationPreferences,
} from "@kvitbit/api-contract";
import { roleCan } from "@kvitbit/core/contract";
import {
  AlertTopic,
  type DigestMode,
  type NotificationChannel,
  type Role,
  topicDefaultEnabled,
  WEBHOOK_TEST_TOPIC,
  type WorkspaceId,
} from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import { message } from "../i18n/translate";
import type { Text } from "../text";
import {
  channelLabel,
  NOTIFICATION_TOPICS,
  OPERATIONAL_ALERT_TOPICS,
  topicLabel,
} from "./notifications";

type Preferences = typeof NotificationPreferences.Type;
type QuietHours = Preferences["quietHours"];
type WorkspacePreferences = typeof WorkspaceNotificationPreferences.Type;
type WorkspacePreferenceView = WorkspacePreferences["preferences"][number];

// --- Digest cadence ------------------------------------------------------------------------------

export const DIGEST_MODES: ReadonlyArray<DigestMode> = ["instant", "daily", "weekly", "off"];

export const digestModeLabel = (mode: DigestMode): Text => {
  switch (mode) {
    case "instant":
      return message("account.notifications.digest.instant");
    case "daily":
      return message("account.notifications.digest.daily");
    case "weekly":
      return message("account.notifications.digest.weekly");
    case "off":
      return message("account.notifications.digest.off");
  }
};

export interface DigestRow {
  readonly topic: AlertTopic;
  readonly label: Text;
  readonly mode: DigestMode;
}

/** Email cadence per topic; a missing email row reads as `instant`. */
export const digestRows = (prefs: Preferences): ReadonlyArray<DigestRow> =>
  Arr.map(NOTIFICATION_TOPICS, (topic) => ({
    topic,
    label: topicLabel(topic),
    mode: Option.match(
      Arr.findFirst(prefs.preferences, (p) => p.topic === topic && p.channel === "email"),
      { onNone: (): DigestMode => "instant", onSome: (p) => p.digestMode },
    ),
  }));

const emailEnabled = (prefs: Preferences, topic: AlertTopic): boolean =>
  Option.match(
    Arr.findFirst(prefs.preferences, (p) => p.topic === topic && p.channel === "email"),
    { onNone: () => topicDefaultEnabled(topic), onSome: (p) => p.enabled },
  );

/** The PATCH body for a cadence change; it keeps the email toggle as it is. */
export const digestPatch = ({
  prefs,
  topic,
  mode,
}: {
  readonly prefs: Preferences;
  readonly topic: AlertTopic;
  readonly mode: DigestMode;
}) => ({
  preferences: [
    { topic, channel: "email" as const, enabled: emailEnabled(prefs, topic), digestMode: mode },
  ],
});

export const setDigest = ({
  rows,
  topic,
  mode,
}: {
  readonly rows: ReadonlyArray<DigestRow>;
  readonly topic: AlertTopic;
  readonly mode: DigestMode;
}): ReadonlyArray<DigestRow> => Arr.map(rows, (r) => (r.topic === topic ? { ...r, mode } : r));

// --- Time zone and quiet hours -------------------------------------------------------------------

export const DEFAULT_TIME_ZONE = "Europe/Prague";
const FALLBACK_TIME_ZONES = [DEFAULT_TIME_ZONE, "Europe/London", "UTC", "America/New_York"];

/** IANA zones the runtime knows; a short fallback list where `Intl.supportedValuesOf` is missing. */
export const supportedTimeZones = (): ReadonlyArray<string> =>
  "supportedValuesOf" in Intl ? Intl.supportedValuesOf("timeZone") : FALLBACK_TIME_ZONES;

/** Sorted, unique choices that always include the saved zone and the default. */
export const timeZoneOptions = ({
  supported,
  current,
}: {
  readonly supported: ReadonlyArray<string>;
  readonly current: string;
}): ReadonlyArray<string> =>
  Arr.sort(Arr.dedupe([...supported, current, DEFAULT_TIME_ZONE]), (a: string, b: string) => {
    if (a < b) return -1;
    return a > b ? 1 : 0;
  });

const CLOCK = /^([01][0-9]|2[0-3]):[0-5][0-9]$/;

export const isClockTime = (value: string): boolean => CLOCK.test(value);

/** The PATCH body for quiet hours, or a validation message for a malformed time. */
export const quietHoursPatch = (
  quiet: QuietHours,
):
  | { readonly ok: true; readonly patch: { readonly quietHours: QuietHours } }
  | {
      readonly ok: false;
      readonly error: Text;
    } =>
  isClockTime(quiet.start) && isClockTime(quiet.end)
    ? { ok: true, patch: { quietHours: quiet } }
    : { ok: false, error: message("account.notifications.quietHours.invalid") };

export const quietHoursSummary = (quiet: QuietHours): Text =>
  quiet.enabled
    ? message("account.notifications.quietHours.summary", { start: quiet.start, end: quiet.end })
    : message("account.notifications.quietHours.off");

// --- Per-Workspace overrides ---------------------------------------------------------------------

export interface OverrideCell {
  readonly channel: NotificationChannel;
  readonly label: Text;
  readonly enabled: boolean;
  readonly locked: boolean;
  readonly inherited: boolean;
  /** "Account default" or "Custom for this workspace". */
  readonly source: Text;
}

export interface OverrideRow {
  readonly topic: AlertTopic;
  readonly label: Text;
  readonly cells: ReadonlyArray<OverrideCell>;
  readonly digestMode: DigestMode;
}

const findWorkspacePref = (
  prefs: WorkspacePreferences,
  topic: AlertTopic,
  channel: NotificationChannel,
): WorkspacePreferenceView | undefined =>
  Option.getOrUndefined(
    Arr.findFirst(prefs.preferences, (p) => p.topic === topic && p.channel === channel),
  );

const overrideCell = (
  prefs: WorkspacePreferences,
  topic: AlertTopic,
  channel: NotificationChannel,
): OverrideCell => {
  const p = findWorkspacePref(prefs, topic, channel);
  const locked = p?.mandatory ?? false;
  const inherited = p?.inherited ?? true;
  return {
    channel,
    label: channelLabel(channel),
    enabled: locked || (p?.enabled ?? topicDefaultEnabled(topic)),
    locked,
    inherited,
    source: inherited
      ? message("workspace.notifications.inherited")
      : message("workspace.notifications.overridden"),
  };
};

/** One row per topic; a missing row inherits the account preference. */
export const overrideRows = ({
  prefs,
  channels,
}: {
  readonly prefs: WorkspacePreferences;
  readonly channels: ReadonlyArray<NotificationChannel>;
}): ReadonlyArray<OverrideRow> =>
  Arr.map(NOTIFICATION_TOPICS, (topic) => ({
    topic,
    label: topicLabel(topic),
    cells: Arr.map(channels, (channel) => overrideCell(prefs, topic, channel)),
    digestMode: findWorkspacePref(prefs, topic, "email")?.digestMode ?? "instant",
  }));

export interface OverrideIntent {
  readonly topic: AlertTopic;
  readonly channel: NotificationChannel;
}

const findOverrideCell = (
  rows: ReadonlyArray<OverrideRow>,
  { topic, channel }: OverrideIntent,
): Option.Option<OverrideCell> =>
  Option.flatMap(
    Arr.findFirst(rows, (r) => r.topic === topic),
    (row) => Arr.findFirst(row.cells, (c) => c.channel === channel),
  );

/** PATCH body that overrides one cell; None for a locked cell. */
export const overrideTogglePatch = ({
  rows,
  topic,
  channel,
  enabled,
}: OverrideIntent & {
  readonly rows: ReadonlyArray<OverrideRow>;
  readonly enabled: boolean;
}) =>
  findOverrideCell(rows, { topic, channel }).pipe(
    Option.filter((c) => !c.locked),
    Option.map(() => ({ preferences: [{ topic, channel, enabled }] as const })),
  );

/** PATCH body that drops an override; None when the cell already inherits. */
export const overrideResetPatch = ({
  rows,
  topic,
  channel,
}: OverrideIntent & { readonly rows: ReadonlyArray<OverrideRow> }) =>
  findOverrideCell(rows, { topic, channel }).pipe(
    Option.filter((c) => !c.inherited),
    Option.map(() => ({
      preferences: [{ topic, channel, inherit: true as const }] as const,
    })),
  );

// --- Webhooks ------------------------------------------------------------------------------------

/** Webhook management follows the shared Core policy (`webhook.manage`). */
export const canManageWebhooks = (role: Role): boolean => roleCan(role, "webhook.manage");

export interface WebhookRotationCheck {
  readonly previousSecretExpiresAt: string | null;
  /** Optional current time (ISO timestamp or epoch ms) to evaluate grace-window expiry. */
  readonly now?: string | number;
}

/**
 * True when a webhook has an active previous signing secret. When `now` is provided, returns
 * true only while `previousSecretExpiresAt` is strictly in the future relative to `now`.
 */
export const isWebhookRotating = (input: WebhookRotationCheck): boolean => {
  if (input.previousSecretExpiresAt === null) return false;
  if (input.now === undefined) return true;
  const expires = DateTime.make(input.previousSecretExpiresAt);
  const current = DateTime.make(input.now);
  return Option.isSome(expires) && Option.isSome(current)
    ? DateTime.isGreaterThan(expires.value, current.value)
    : false;
};

/** Grace-window notice while rotating, or None once expired or inactive. */
export const webhookRotationLabel = (input: WebhookRotationCheck): Option.Option<Text> =>
  input.previousSecretExpiresAt !== null && isWebhookRotating(input)
    ? Option.some(
        message("workspace.webhooks.rotation.graceUntil", {
          date: input.previousSecretExpiresAt,
        }),
      )
    : Option.none();

export interface WebhookRotateGracePreset {
  readonly seconds: number;
  readonly label: Text;
}

export const WEBHOOK_ROTATE_GRACE_PRESETS: ReadonlyArray<WebhookRotateGracePreset> = [
  { seconds: 0, label: message("workspace.webhooks.rotate.graceImmediate") },
  { seconds: 3_600, label: message("workspace.webhooks.rotate.grace1h") },
  {
    seconds: WEBHOOK_ROTATE_GRACE_DEFAULT_SECONDS,
    label: message("workspace.webhooks.rotate.grace24h"),
  },
  {
    seconds: WEBHOOK_ROTATE_GRACE_MAX_SECONDS,
    label: message("workspace.webhooks.rotate.grace7d"),
  },
];

/** Validates the rotate-secret payload (`0 <= gracePeriodSeconds <= 7 days`). */
export const webhookRotateBody = (
  gracePeriodSeconds?: number,
): Option.Option<WebhookRotateInput> => {
  if (gracePeriodSeconds === undefined) return Option.some({});
  if (
    !Number.isInteger(gracePeriodSeconds) ||
    gracePeriodSeconds < 0 ||
    gracePeriodSeconds > WEBHOOK_ROTATE_GRACE_MAX_SECONDS
  ) {
    return Option.none();
  }
  return Option.some({ gracePeriodSeconds });
};

export interface WebhookRow {
  readonly id: WebhookView["id"];
  readonly name: string;
  readonly url: string;
  readonly enabled: boolean;
  readonly topics: ReadonlyArray<Text>;
  readonly status: Text;
  readonly failing: boolean;
  readonly previousSecretExpiresAt: string | null;
  readonly isRotating: boolean;
}

const HTTP_ERROR_CODE = /^http_(\d{3})$/;

const formatWebhookError = (error: string): string =>
  Option.match(Str.match(HTTP_ERROR_CODE)(error), {
    onNone: () => error,
    onSome: (match) => `HTTP ${match[1] ?? ""}`,
  });

const formatDeliveryError = (delivery: {
  readonly httpStatus: number | null;
  readonly error: string | null;
}): string | null => {
  if (delivery.error === null) return null;
  if (delivery.httpStatus !== null && delivery.error === `http_${delivery.httpStatus}`) {
    return null;
  }
  return formatWebhookError(delivery.error);
};

const webhookStatus = (
  w: {
    readonly enabled: boolean;
    readonly lastDeliveredAt: string | null;
    readonly lastError: string | null;
  },
  formatDate?: (instant: string) => string,
): Text => {
  if (!w.enabled) return message("workspace.webhooks.status.disabled");
  if (w.lastError !== null)
    return message("workspace.webhooks.status.error", { error: formatWebhookError(w.lastError) });
  if (w.lastDeliveredAt !== null) {
    const date = formatDate === undefined ? w.lastDeliveredAt : formatDate(w.lastDeliveredAt);
    return message("workspace.webhooks.status.delivered", { date });
  }
  return message("workspace.webhooks.status.never");
};

export type WebhookRowsInput =
  | ReadonlyArray<WebhookView>
  | {
      readonly webhooks: ReadonlyArray<WebhookView>;
      readonly now?: string | number;
      readonly formatDate?: (instant: string) => string;
    };

export const webhookRows = (input: WebhookRowsInput): ReadonlyArray<WebhookRow> => {
  const webhooks = "webhooks" in input ? input.webhooks : input;
  const now = "webhooks" in input ? input.now : undefined;
  const formatDate = "webhooks" in input ? input.formatDate : undefined;
  return Arr.map(webhooks, (w) => ({
    id: w.id,
    name: w.name,
    url: w.url,
    enabled: w.enabled,
    topics: Arr.map(w.topics, topicLabel),
    status: webhookStatus(w, formatDate),
    failing: w.enabled && w.lastError !== null,
    previousSecretExpiresAt: w.previousSecretExpiresAt,
    isRotating: isWebhookRotating(
      now === undefined
        ? { previousSecretExpiresAt: w.previousSecretExpiresAt }
        : { previousSecretExpiresAt: w.previousSecretExpiresAt, now },
    ),
  }));
};

export interface WebhookDraft {
  readonly name: string;
  readonly url: string;
  readonly topics: ReadonlyArray<AlertTopic>;
}

export const emptyWebhookDraft: WebhookDraft = { name: "", url: "", topics: NOTIFICATION_TOPICS };

const HTTPS_URL = /^https:\/\/[^\s]+$/;

export interface WebhookDraftErrors {
  readonly name: Text | undefined;
  readonly url: Text | undefined;
  readonly topics: Text | undefined;
}

const nameError = (name: string): Text | undefined =>
  name.length === 0 || name.length > 120 ? message("workspace.webhooks.error.name") : undefined;

const urlError = (url: string): Text | undefined =>
  HTTPS_URL.test(url) && url.length <= 2048 ? undefined : message("workspace.webhooks.error.url");

/** Field errors of a draft; every field undefined when it can be sent. */
export const webhookDraftErrors = (draft: WebhookDraft): WebhookDraftErrors => ({
  name: nameError(Str.trim(draft.name)),
  url: urlError(Str.trim(draft.url)),
  topics: draft.topics.length === 0 ? message("workspace.webhooks.error.topics") : undefined,
});

export const isWebhookDraftValid = (draft: WebhookDraft): boolean => {
  const errors = webhookDraftErrors(draft);
  return errors.name === undefined && errors.url === undefined && errors.topics === undefined;
};

/** The create body, or None while the draft has errors. */
export const webhookCreateBody = (draft: WebhookDraft) => {
  const [first, ...rest] = draft.topics;
  return first === undefined || !isWebhookDraftValid(draft)
    ? Option.none()
    : Option.some({
        name: Str.trim(draft.name),
        url: Str.trim(draft.url),
        topics: [first, ...rest] as const,
      });
};

const toggledTopics = (
  current: ReadonlyArray<AlertTopic>,
  topic: AlertTopic,
): ReadonlyArray<AlertTopic> =>
  current.includes(topic)
    ? Arr.filter(current, (t) => t !== topic)
    : Arr.filter(NOTIFICATION_TOPICS, (t) => t === topic || current.includes(t));

export const toggleDraftTopic = ({
  draft,
  topic,
}: {
  readonly draft: WebhookDraft;
  readonly topic: AlertTopic;
}): WebhookDraft => ({
  ...draft,
  topics: toggledTopics(draft.topics, topic),
});

export const webhookTestText = (result: {
  readonly delivered: boolean;
  readonly status: number | null;
  readonly error: string | null;
}): Text => {
  if (result.delivered)
    return message("workspace.webhooks.test.delivered", { status: String(result.status ?? "—") });
  return message("workspace.webhooks.test.failed", {
    error: result.error ?? String(result.status ?? "—"),
  });
};

/** Local list update after a successful PATCH or create. */
export const upsertWebhook = ({
  webhooks,
  webhook,
}: {
  readonly webhooks: ReadonlyArray<WebhookView>;
  readonly webhook: WebhookView;
}): ReadonlyArray<WebhookView> =>
  Arr.some(webhooks, (w) => w.id === webhook.id)
    ? Arr.map(webhooks, (w) => (w.id === webhook.id ? webhook : w))
    : [...webhooks, webhook];

// --- Webhook delivery log (ADR-0016 §3.2 & §4.2) -------------------------------------------------

export type WebhookDeliveryTone = "success" | "danger" | "warning";

export interface WebhookDeliveryRow {
  readonly id: WebhookDeliveryView["id"];
  readonly eventId: string;
  readonly topic: string;
  readonly topicLabel: Text;
  readonly status: WebhookDeliveryStatus;
  readonly statusLabel: Text;
  readonly tone: WebhookDeliveryTone;
  readonly httpStatus: number | null;
  readonly httpStatusLabel: Text | undefined;
  readonly attempt: number;
  readonly attemptLabel: Text;
  readonly durationMs: number | null;
  readonly durationLabel: Text | undefined;
  readonly error: string | null;
  readonly redeliveredFromId: WebhookDeliveryView["redeliveredFromId"];
  readonly deliveredAt: string | null;
  readonly createdAt: string;
  readonly canRedeliver: boolean;
}

const isAlertTopic = Schema.is(AlertTopic);

export const webhookDeliveryTopicLabel = (topic: string): Text => {
  if (topic === WEBHOOK_TEST_TOPIC) return message("workspace.webhooks.deliveries.topicTest");
  if (isAlertTopic(topic)) return topicLabel(topic);
  return message("notifications.topic.unknown.title");
};

export const webhookDeliveryStatusLabel = (status: WebhookDeliveryStatus): Text => {
  switch (status) {
    case "delivered":
      return message("workspace.webhooks.deliveries.status.delivered");
    case "failed":
      return message("workspace.webhooks.deliveries.status.failed");
    case "rejected":
      return message("workspace.webhooks.deliveries.status.rejected");
  }
};

export const webhookDeliveryStatusTone = (status: WebhookDeliveryStatus): WebhookDeliveryTone => {
  switch (status) {
    case "delivered":
      return "success";
    case "failed":
      return "danger";
    case "rejected":
      return "warning";
  }
};

export type WebhookDeliveryRowInput =
  | WebhookDeliveryView
  | {
      readonly delivery: WebhookDeliveryView;
      /** Disabled webhooks cannot redeliver stored events. Defaults to `true`. */
      readonly webhookEnabled?: boolean;
    };

export const webhookDeliveryRow = (input: WebhookDeliveryRowInput): WebhookDeliveryRow => {
  const delivery = "delivery" in input ? input.delivery : input;
  const webhookEnabled = "delivery" in input ? (input.webhookEnabled ?? true) : true;
  return {
    id: delivery.id,
    eventId: delivery.eventId,
    topic: delivery.topic,
    topicLabel: webhookDeliveryTopicLabel(delivery.topic),
    status: delivery.status,
    statusLabel: webhookDeliveryStatusLabel(delivery.status),
    tone: webhookDeliveryStatusTone(delivery.status),
    httpStatus: delivery.httpStatus,
    httpStatusLabel:
      delivery.httpStatus === null
        ? undefined
        : message("workspace.webhooks.deliveries.httpStatus", { status: delivery.httpStatus }),
    attempt: delivery.attempt,
    attemptLabel: message("workspace.webhooks.deliveries.attempt", { attempt: delivery.attempt }),
    durationMs: delivery.durationMs,
    durationLabel:
      delivery.durationMs === null
        ? undefined
        : message("workspace.webhooks.deliveries.duration", { ms: delivery.durationMs }),
    error: formatDeliveryError(delivery),
    redeliveredFromId: delivery.redeliveredFromId,
    deliveredAt: delivery.deliveredAt,
    createdAt: delivery.createdAt,
    canRedeliver: webhookEnabled && delivery.topic !== WEBHOOK_TEST_TOPIC,
  };
};

export type WebhookDeliveryRowsInput =
  | ReadonlyArray<WebhookDeliveryView>
  | {
      readonly deliveries: ReadonlyArray<WebhookDeliveryView>;
      /** Disabled webhooks cannot redeliver stored events. Defaults to `true`. */
      readonly webhookEnabled?: boolean;
    };

export const webhookDeliveryRows = (
  input: WebhookDeliveryRowsInput,
): ReadonlyArray<WebhookDeliveryRow> => {
  const deliveries = "deliveries" in input ? input.deliveries : input;
  const webhookEnabled = "deliveries" in input ? (input.webhookEnabled ?? true) : true;
  return Arr.map(deliveries, (delivery) => webhookDeliveryRow({ delivery, webhookEnabled }));
};

/** Prepends a newly redelivered attempt to the top of the delivery log without duplicates. */
export const prependWebhookDelivery = ({
  deliveries,
  delivery,
}: {
  readonly deliveries: ReadonlyArray<WebhookDeliveryView>;
  readonly delivery: WebhookDeliveryView;
}): ReadonlyArray<WebhookDeliveryView> => [
  delivery,
  ...Arr.filter(deliveries, (d) => d.id !== delivery.id),
];

// --- Personal webhooks (ADR-0016 §4) -------------------------------------------------------------

export interface PersonalWebhookRow {
  readonly id: PersonalWebhookView["id"];
  readonly name: string;
  readonly url: string;
  readonly workspaceFilterIds: ReadonlyArray<WorkspaceId> | null;
  readonly workspaceScopeLabel: Text;
  readonly topics: ReadonlyArray<Text>;
  readonly enabled: boolean;
  readonly status: Text;
  readonly failing: boolean;
  readonly previousSecretExpiresAt: string | null;
  readonly isRotating: boolean;
  readonly lastDeliveredAt: string | null;
  readonly lastError: string | null;
}

export const personalWebhookScopeLabel = (
  workspaceFilterIds: ReadonlyArray<WorkspaceId> | null,
): Text => {
  if (workspaceFilterIds === null) return message("account.webhooks.workspaces.all");
  if (workspaceFilterIds.length === 0) return message("account.webhooks.workspaces.none");
  return message("account.webhooks.workspaces.selected", { count: workspaceFilterIds.length });
};

export type PersonalWebhookRowsInput =
  | ReadonlyArray<PersonalWebhookView>
  | {
      readonly webhooks: ReadonlyArray<PersonalWebhookView>;
      readonly now?: string | number;
      readonly formatDate?: (instant: string) => string;
    };

export const personalWebhookRows = (
  input: PersonalWebhookRowsInput,
): ReadonlyArray<PersonalWebhookRow> => {
  const webhooks = "webhooks" in input ? input.webhooks : input;
  const now = "webhooks" in input ? input.now : undefined;
  const formatDate = "webhooks" in input ? input.formatDate : undefined;
  return Arr.map(webhooks, (w) => ({
    id: w.id,
    name: w.name,
    url: w.url,
    workspaceFilterIds: w.workspaceFilterIds,
    workspaceScopeLabel: personalWebhookScopeLabel(w.workspaceFilterIds),
    topics: Arr.map(w.topics, topicLabel),
    enabled: w.enabled,
    status: webhookStatus(w, formatDate),
    failing: w.enabled && w.lastError !== null,
    previousSecretExpiresAt: w.previousSecretExpiresAt,
    isRotating: isWebhookRotating(
      now === undefined
        ? { previousSecretExpiresAt: w.previousSecretExpiresAt }
        : { previousSecretExpiresAt: w.previousSecretExpiresAt, now },
    ),
    lastDeliveredAt: w.lastDeliveredAt,
    lastError: w.lastError,
  }));
};

export interface PersonalWebhookDraft extends WebhookDraft {
  /** `null` delivers from all member workspaces; a non-empty array restricts delivery to those IDs. */
  readonly workspaceFilterIds: ReadonlyArray<WorkspaceId> | null;
  readonly enabled: boolean;
}

export const emptyPersonalWebhookDraft: PersonalWebhookDraft = {
  name: "",
  url: "",
  topics: OPERATIONAL_ALERT_TOPICS,
  workspaceFilterIds: null,
  enabled: true,
};

export const personalWebhookDraftFromView = (
  webhook: PersonalWebhookView,
): PersonalWebhookDraft => ({
  name: webhook.name,
  url: webhook.url,
  topics: webhook.topics,
  workspaceFilterIds: webhook.workspaceFilterIds,
  enabled: webhook.enabled,
});

export interface PersonalWebhookDraftErrors extends WebhookDraftErrors {
  readonly workspaceFilterIds: Text | undefined;
}

export const personalWebhookDraftErrors = (
  draft: PersonalWebhookDraft,
): PersonalWebhookDraftErrors => ({
  ...webhookDraftErrors(draft),
  workspaceFilterIds:
    draft.workspaceFilterIds !== null && draft.workspaceFilterIds.length === 0
      ? message("account.webhooks.error.workspaces")
      : undefined,
});

export const isPersonalWebhookDraftValid = (draft: PersonalWebhookDraft): boolean => {
  const errors = personalWebhookDraftErrors(draft);
  return (
    errors.name === undefined &&
    errors.url === undefined &&
    errors.topics === undefined &&
    errors.workspaceFilterIds === undefined
  );
};

/** The personal-webhook create body, or None while the draft has validation errors. */
export const personalWebhookCreateBody = (
  draft: PersonalWebhookDraft,
): Option.Option<PersonalWebhookCreateInput> => {
  const [first, ...rest] = draft.topics;
  if (first === undefined || !isPersonalWebhookDraftValid(draft)) return Option.none();
  return Option.some({
    name: Str.trim(draft.name),
    url: Str.trim(draft.url),
    workspaceFilterIds: draft.workspaceFilterIds,
    topics: [first, ...rest],
  });
};

/** The personal-webhook patch body, or None while the draft has validation errors. */
export const personalWebhookPatchBody = (
  draft: PersonalWebhookDraft,
): Option.Option<PersonalWebhookPatchInput> => {
  const [first, ...rest] = draft.topics;
  if (first === undefined || !isPersonalWebhookDraftValid(draft)) return Option.none();
  return Option.some({
    name: Str.trim(draft.name),
    url: Str.trim(draft.url),
    workspaceFilterIds: draft.workspaceFilterIds,
    topics: [first, ...rest],
    enabled: draft.enabled,
  });
};

export const togglePersonalDraftTopic = ({
  draft,
  topic,
}: {
  readonly draft: PersonalWebhookDraft;
  readonly topic: AlertTopic;
}): PersonalWebhookDraft => ({
  ...draft,
  topics: toggledTopics(draft.topics, topic),
});

/** Toggles a workspace in `workspaceFilterIds`; switches from `null` (all) into a subset. */
export const togglePersonalDraftWorkspace = ({
  draft,
  workspaceId,
}: {
  readonly draft: PersonalWebhookDraft;
  readonly workspaceId: WorkspaceId;
}): PersonalWebhookDraft => {
  const current = draft.workspaceFilterIds ?? [];
  return {
    ...draft,
    workspaceFilterIds: current.includes(workspaceId)
      ? Arr.filter(current, (id) => id !== workspaceId)
      : [...current, workspaceId],
  };
};

/** Clears the workspace subset filter so the webhook receives alerts from all member workspaces. */
export const setPersonalDraftAllWorkspaces = (
  draft: PersonalWebhookDraft,
): PersonalWebhookDraft => ({
  ...draft,
  workspaceFilterIds: null,
});

/** Local list update after a successful personal webhook PATCH or create. */
export const upsertPersonalWebhook = ({
  webhooks,
  webhook,
}: {
  readonly webhooks: ReadonlyArray<PersonalWebhookView>;
  readonly webhook: PersonalWebhookView;
}): ReadonlyArray<PersonalWebhookView> =>
  Arr.some(webhooks, (w) => w.id === webhook.id)
    ? Arr.map(webhooks, (w) => (w.id === webhook.id ? webhook : w))
    : [...webhooks, webhook];
