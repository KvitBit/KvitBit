/**
 * Phase 3 notification settings (ADR-0011): email digest cadence, time zone, quiet hours,
 * per-Workspace overrides and Workspace webhooks. Pure presenters shared by Web and Mobile.
 */
import type {
  NotificationPreferences,
  WebhookView,
  WorkspaceNotificationPreferences,
} from "@kvitbit/api-contract";
import { roleCan } from "@kvitbit/core/contract";
import type { AlertTopic, DigestMode, NotificationChannel, Role } from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import * as Option from "effect/Option";
import * as Str from "effect/String";
import { message } from "../i18n/translate";
import type { Text } from "../text";
import { channelLabel, NOTIFICATION_TOPICS, topicLabel } from "./notifications";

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
    { onNone: () => true, onSome: (p) => p.enabled },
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
  Arr.sort(Arr.dedupe([...supported, current, DEFAULT_TIME_ZONE]), (a: string, b: string) =>
    a < b ? -1 : a > b ? 1 : 0,
  );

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
    enabled: locked || (p?.enabled ?? true),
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
    Option.map((c) => ({
      preferences: [{ topic, channel, enabled: c.enabled, inherit: true }] as const,
    })),
  );

// --- Webhooks ------------------------------------------------------------------------------------

/** Webhook management follows the shared Core policy (`webhook.manage`). */
export const canManageWebhooks = (role: Role): boolean => roleCan(role, "webhook.manage");

export interface WebhookRow {
  readonly id: WebhookView["id"];
  readonly name: string;
  readonly url: string;
  readonly enabled: boolean;
  readonly topics: ReadonlyArray<Text>;
  readonly status: Text;
  readonly failing: boolean;
}

const webhookStatus = (w: WebhookView): Text => {
  if (!w.enabled) return message("workspace.webhooks.status.disabled");
  if (w.lastError !== null)
    return message("workspace.webhooks.status.error", { error: w.lastError });
  if (w.lastDeliveredAt !== null)
    return message("workspace.webhooks.status.delivered", { date: w.lastDeliveredAt });
  return message("workspace.webhooks.status.never");
};

export const webhookRows = (webhooks: ReadonlyArray<WebhookView>): ReadonlyArray<WebhookRow> =>
  Arr.map(webhooks, (w) => ({
    id: w.id,
    name: w.name,
    url: w.url,
    enabled: w.enabled,
    topics: Arr.map(w.topics, topicLabel),
    status: webhookStatus(w),
    failing: w.enabled && w.lastError !== null,
  }));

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

export const toggleDraftTopic = ({
  draft,
  topic,
}: {
  readonly draft: WebhookDraft;
  readonly topic: AlertTopic;
}): WebhookDraft => ({
  ...draft,
  topics: draft.topics.includes(topic)
    ? Arr.filter(draft.topics, (t) => t !== topic)
    : Arr.filter(NOTIFICATION_TOPICS, (t) => t === topic || draft.topics.includes(t)),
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
