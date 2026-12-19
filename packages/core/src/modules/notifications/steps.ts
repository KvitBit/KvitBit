/**
 * Member Alert job steps (ADR-0009), each in its own transaction and idempotent by row status,
 * so a replayed Activity or a reconcile restart (J1a) is harmless:
 * - `fanout`: pending|fanning_out -> fanned_out; inserts inbox rows, email delivery rows and one
 *   push row per active device (ADR-0010) for the recipients the topic policy names, then starts
 *   their dispatch after commit;
 * - `claim`: queued -> sending when the J3 re-check passes (live membership, targeted role,
 *   existing user; for push also an enabled sender and the recipient's non-revoked device),
 *   else skipped; a sending row is re-checked as well;
 * - `dispatch`: sending -> sent | failed (email rejected, push token invalid, which also revokes
 *   the device); retryable outcomes fail with `NotificationRetry`; the sender key is the row's
 *   `idempotencyKey` (J2);
 * - `giveUp`: sending -> failed after retries.
 */
import {
  type AlertEventId,
  AlertTopic,
  type Locale,
  NotificationDeliveryId,
  NotificationId,
  type PersonalWebhookId,
  type PushDeviceId,
  type UserId,
  type WorkspaceId,
} from "@kvitbit/domain/contract";
import { EmailSender, PushSender, PushTokenCipher, WebhookSender } from "@kvitbit/domain/ports";
import * as EffectArray from "effect/Array";
import * as Cause from "effect/Cause";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import { newId } from "../../shared/ids";
import { CoreStore } from "../../store/CoreStore";
import { UserDirectory } from "../workspaces/ports";
import { WorkspacesRepo } from "../workspaces/repo";
import { PushDevicesRepo } from "./devices-repo";
import { AlertJobs } from "./jobs";
import { PersonalWebhooksRepo } from "./personal-webhooks-repo";
import type {
  AlertEventRecord,
  NotificationDeliveryRecord,
  NotificationDeliveryTarget,
  NotificationRecord,
} from "./record";
import { renderAlert, renderPush } from "./render";
import { type NotificationPreference, NotificationsRepo } from "./repo";
import {
  defaultSettings,
  type NotificationSettings,
  quietUntil,
  resolvePreference,
} from "./settings";
import { NotificationSettingsRepo, type WorkspacePreferenceRecord } from "./settings-repo";
import { NotificationTimers } from "./timers";
import { TOPIC_POLICY, type TopicPolicy, targets } from "./topics";
import { describeFailure, sendSigned, webhookBody } from "./webhook-steps";

/** Retention of inbox rows and fanned-out events (ADR-0009, J3a exception). */
export const NOTIFICATION_RETENTION_MILLIS = 90 * 24 * 60 * 60 * 1000;

export class NotificationRetry extends Schema.TaggedError<
  NotificationRetry,
  { readonly brand: unique symbol }
>()("NotificationRetry", {
  deliveryId: NotificationDeliveryId,
  cause: Schema.Literals(["not_accepted", "outcome_unknown"]),
}) {}

const isTopic = Schema.is(AlertTopic);
const policyOf = (topic: string): TopicPolicy | null =>
  isTopic(topic) ? TOPIC_POLICY[topic] : null;

const nowIso = Effect.map(DateTime.now, DateTime.formatIso);

const isTerminal = (status: NotificationDeliveryRecord["status"]) =>
  status === "sent" || status === "failed" || status === "skipped";

/** One recipient's stored rows for the event's topic (ADR-0011 resolution inputs). */
interface RecipientPrefs {
  readonly user: ReadonlyArray<NotificationPreference>;
  readonly overrides: ReadonlyArray<WorkspacePreferenceRecord>;
  readonly settings: NotificationSettings;
}

const effective = (
  prefs: RecipientPrefs,
  policy: TopicPolicy,
  channel: NotificationPreference["channel"],
) =>
  resolvePreference({
    mandatory: channel === "in_app" && policy.mandatoryInApp,
    channel,
    defaultEnabled: policy.defaultEnabled,
    override: Option.getOrUndefined(
      EffectArray.findFirst(prefs.overrides, (p) => p.channel === channel),
    ),
    user: Option.getOrUndefined(EffectArray.findFirst(prefs.user, (p) => p.channel === channel)),
  });

const recipients = Effect.fn("recipients")(function* (
  event: AlertEventRecord,
  policy: TopicPolicy,
) {
  const members = yield* (yield* WorkspacesRepo).listMembers(event.workspaceId);
  const targeted = EffectArray.filter(members, (m) =>
    targets({ policy, member: m, actorUserId: event.actorUserId }),
  );
  return yield* (yield* UserDirectory).lookup(EffectArray.map(targeted, (m) => m.userId));
});

const queuedDelivery = Effect.fn("queuedDelivery")(function* (
  notification: { readonly id: NotificationId; readonly workspaceId: WorkspaceId },
  target: NotificationDeliveryTarget,
  at: string,
  deliverAfter: string | null,
) {
  // Email keeps its ADR-0009 key; push and personal webhook have one row and key per target.
  let key: string;
  switch (target._tag) {
    case "Email":
      key = `notification:${notification.id}:email`;
      break;
    case "PushDevice":
      key = `notification:${notification.id}:push:${target.deviceId}`;
      break;
    case "PersonalWebhook":
      key = `notification:${notification.id}:webhook:${target.webhookId}`;
      break;
  }
  yield* (yield* NotificationsRepo).insertDelivery({
    id: yield* newId(NotificationDeliveryId.make),
    workspaceId: notification.workspaceId,
    revision: 1,
    notificationId: notification.id,
    target,
    // Quiet hours park the row as `deferred`; OutboxReconcile never reads that status.
    status: deliverAfter === null ? "queued" : "deferred",
    deliverAfter,
    workflowAttempt: 0,
    idempotencyKey: key,
    attempts: 0,
    lastError: null,
    sentAt: null,
    updatedAt: at,
    createdAt: at,
  });
});

/** Active devices that get a push; a missing preference row means enabled. */
const pushDevices = Effect.fn("pushDevices")(function* (
  prefs: RecipientPrefs,
  policy: TopicPolicy,
  userId: UserId,
) {
  if (!((yield* PushSender).enabled && effective(prefs, policy, "push").enabled)) return [];
  return yield* (yield* PushDevicesRepo).activeOfUser(userId);
});

/** Enabled personal webhooks matching `(userId, workspaceId, topic)` when webhook channel is on. */
const personalWebhooks = Effect.fn("personalWebhooks")(function* (
  event: AlertEventRecord,
  prefs: RecipientPrefs,
  policy: TopicPolicy,
  userId: UserId,
) {
  if (!((yield* WebhookSender).enabled && effective(prefs, policy, "webhook").enabled)) return [];
  return yield* (yield* PersonalWebhooksRepo).enabledForUserTopicWorkspace(
    userId,
    event.workspaceId,
    event.topic,
  );
});

/** Email this event now (`instant`), later in a digest, or never (disabled or `off`). */
const emailMode = (prefs: RecipientPrefs, policy: TopicPolicy) => {
  const email = effective(prefs, policy, "email");
  if (!email.enabled || email.digestMode === "off") return "none";
  // Critical alerts bypass digests (ADR-0011).
  return email.digestMode === "instant" || policy.severity === "critical" ? "instant" : "digest";
};

const fanoutUser = Effect.fn("fanoutUser")(function* (
  event: AlertEventRecord,
  policy: TopicPolicy,
  prefs: RecipientPrefs,
  user: { readonly userId: UserId; readonly email: string },
  at: string,
) {
  const inApp = effective(prefs, policy, "in_app").enabled;
  const email = emailMode(prefs, policy);
  const devices = yield* pushDevices(prefs, policy, user.userId);
  const hooks = yield* personalWebhooks(event, prefs, policy, user.userId);
  if (!(inApp || email !== "none" || devices.length > 0 || hooks.length > 0)) return;
  const notification = yield* (yield* NotificationsRepo).insertNotification({
    id: yield* newId(NotificationId.make),
    workspaceId: event.workspaceId,
    revision: 1,
    alertEventId: event.id,
    userId: user.userId,
    topic: event.topic,
    severity: event.severity,
    params: event.params,
    resourceType: event.resourceType,
    resourceId: event.resourceId,
    readAt: null,
    archivedAt: null,
    inAppVisible: inApp,
    digestedAt: null,
    createdAt: at,
  });
  // Critical alerts bypass quiet hours (ADR-0011).
  const after =
    policy.severity === "critical" ? null : quietUntil({ settings: prefs.settings, at });
  if (email === "instant")
    yield* queuedDelivery(notification, { _tag: "Email", address: user.email }, at, after);
  for (const device of devices)
    yield* queuedDelivery(notification, { _tag: "PushDevice", deviceId: device.id }, at, after);
  for (const hook of hooks)
    yield* queuedDelivery(notification, { _tag: "PersonalWebhook", webhookId: hook.id }, at, after);
});

/** The stored preferences, overrides and timing of every recipient of one event. */
const recipientPrefs = Effect.fn("recipientPrefs")(function* (
  event: AlertEventRecord,
  userIds: ReadonlyArray<UserId>,
) {
  const settingsRepo = yield* NotificationSettingsRepo;
  const notificationsRepo = yield* NotificationsRepo;
  const user = yield* notificationsRepo.preferences(userIds, event.topic);
  const overrides = yield* settingsRepo.overrides(event.workspaceId, userIds, event.topic);
  const settings = yield* settingsRepo.settingsOf(userIds);
  return (userId: UserId): RecipientPrefs => ({
    user: EffectArray.filter(user, (p) => p.userId === userId),
    overrides: EffectArray.filter(overrides, (p) => p.userId === userId),
    settings:
      Option.getOrUndefined(EffectArray.findFirst(settings, (s) => s.userId === userId)) ??
      defaultSettings(userId),
  });
});

const fanoutLocked = Effect.fn("fanoutLocked")(function* (event: AlertEventRecord) {
  const repo = yield* NotificationsRepo;
  const at = yield* nowIso;
  const policy = policyOf(event.topic);
  if (policy === null) {
    // A topic from a newer build: keep the row for the inbox query, but nothing to fan out.
    return yield* repo.updateEvent({ ...event, status: "failed", updatedAt: at });
  }
  const users = yield* recipients(event, policy);
  const prefsOf = yield* recipientPrefs(
    event,
    EffectArray.map(users, (u) => u.userId),
  );
  for (const user of users) yield* fanoutUser(event, policy, prefsOf(user.userId), user, at);
  return yield* repo.updateEvent({ ...event, status: "fanned_out", updatedAt: at });
});

/** pending|fanning_out -> fanned_out (or failed for an unknown topic); returns the status. */
export const fanout = Effect.fn("fanout")(function* (workspaceId: WorkspaceId, id: AlertEventId) {
  const store = yield* CoreStore;
  const jobs = yield* AlertJobs;
  const timers = yield* NotificationTimers;
  return yield* store.transaction(
    Effect.gen(function* () {
      const repo = yield* NotificationsRepo;
      const event = yield* repo.lockEvent(workspaceId, id);
      // A retried run after `fanned_out` still restarts queued sends and release wakes: the
      // earlier afterCommit may have been lost with its process.
      const next =
        event.status === "pending" || event.status === "fanning_out"
          ? yield* fanoutLocked(event)
          : event;
      const rows = yield* repo.deliveriesOfEvent(workspaceId, id);
      const releaseAt = new Set<string>();
      for (const row of rows) {
        if (row.status === "queued")
          yield* store.afterCommit(jobs.startDispatch(workspaceId, row.id));
        // Deferred rows wake their release at the quiet window's end (ADR-0011).
        if (row.status === "deferred" && row.deliverAfter !== null) releaseAt.add(row.deliverAfter);
      }
      for (const after of releaseAt) yield* store.afterCommit(timers.release(after));
      return next.status;
    }),
  );
});

/** J3 for push: the target device still exists, is the recipient's and is not revoked. */
const deviceIneligible = Effect.fn("deviceIneligible")(function* (
  userId: UserId,
  deviceId: PushDeviceId,
) {
  if (!(yield* PushSender).enabled) return "push_disabled";
  const device = yield* (yield* PushDevicesRepo).findOwn(userId, deviceId);
  return Option.isSome(device) && device.value.revokedAt === null ? null : "device_revoked";
});

/** J3 for personal webhooks: sender on, hook exists & enabled, topic and workspace filter permit. */
const webhookIneligible = Effect.fn("webhookIneligible")(function* (
  userId: UserId,
  topic: string,
  workspaceId: WorkspaceId,
  webhookId: PersonalWebhookId,
) {
  if (!(yield* WebhookSender).enabled) return "webhook_disabled";
  const hook = yield* (yield* PersonalWebhooksRepo).findOwn(userId, webhookId);
  if (Option.isNone(hook) || !hook.value.enabled) return "webhook_disabled";
  if (!hook.value.topics.includes(topic)) return "webhook_filtered";
  const filter = hook.value.workspaceFilterIds;
  if (filter !== null && !filter.includes(workspaceId)) return "webhook_filtered";
  return null;
});

/** Why a queued send no longer goes out (J3), or null when it still does. */
const ineligible = Effect.fn("ineligible")(function* (row: NotificationDeliveryRecord) {
  const repo = yield* NotificationsRepo;
  const notification = yield* repo.getNotification(row.workspaceId, row.notificationId);
  const event = yield* repo.lockEvent(row.workspaceId, notification.alertEventId);
  const policy = policyOf(notification.topic);
  if (policy === null) return "unknown_topic";
  const member = yield* (yield* WorkspacesRepo).findMembership(
    row.workspaceId,
    notification.userId,
  );
  if (Option.isNone(member)) return "member_removed";
  if (!targets({ policy, member: member.value, actorUserId: event.actorUserId }))
    return "role_not_targeted";
  const users = yield* (yield* UserDirectory).lookup([notification.userId]);
  if (users.length === 0) return "user_deleted";
  switch (row.target._tag) {
    case "Email":
      return null;
    case "PushDevice":
      return yield* deviceIneligible(notification.userId, row.target.deviceId);
    case "PersonalWebhook":
      return yield* webhookIneligible(
        notification.userId,
        notification.topic,
        row.workspaceId,
        row.target.webhookId,
      );
  }
});

const transition = Effect.fn("transition")(function* (
  workspaceId: WorkspaceId,
  id: NotificationDeliveryId,
  change: (row: NotificationDeliveryRecord) => Partial<NotificationDeliveryRecord> | null,
) {
  const repo = yield* NotificationsRepo;
  const row = yield* repo.lockDelivery(workspaceId, id);
  const patch = change(row);
  if (patch === null) return row;
  return yield* repo.updateDelivery({ ...row, ...patch, updatedAt: yield* nowIso });
});

/** queued -> sending | skipped; a sending row is re-checked too. Terminal rows stay. */
export const claim = Effect.fn("claim")(function* (
  workspaceId: WorkspaceId,
  id: NotificationDeliveryId,
) {
  const store = yield* CoreStore;
  return yield* store.transaction(
    Effect.gen(function* () {
      const row = yield* (yield* NotificationsRepo).lockDelivery(workspaceId, id);
      // A deferred row waits for `releaseDeferred`; a stray dispatch must not send it early.
      if (isTerminal(row.status) || row.status === "deferred") return row.status;
      const reason = yield* ineligible(row);
      if (row.status === "sending" && reason === null) return row.status;
      const next = yield* transition(workspaceId, id, () =>
        reason === null ? { status: "sending" } : { status: "skipped", lastError: reason },
      );
      return next.status;
    }),
  );
});

const recipientLocale = Effect.fn("recipientLocale")(function* (
  workspaceId: WorkspaceId,
  userId: UserId,
) {
  const users = yield* (yield* UserDirectory).lookup([userId]);
  const preferred = users[0]?.locale ?? null;
  if (preferred !== null) return preferred;
  const workspace = yield* (yield* WorkspacesRepo).getWorkspace(workspaceId);
  return workspace.defaults.language;
});

type RetryCause = NotificationRetry["cause"];

/** A send's result, independent of the channel. */
type SendOutcome =
  | { readonly _tag: "Sent" }
  | { readonly _tag: "Retry"; readonly cause: RetryCause }
  | {
      readonly _tag: "Final";
      readonly status: "failed" | "skipped";
      readonly reason: string;
      /** A dead push token's device, revoked with the row update. */
      readonly revoke?: PushDeviceId;
    };

const SENT: SendOutcome = { _tag: "Sent" };

const sendEmail = Effect.fn("sendEmail")(function* (
  row: NotificationDeliveryRecord,
  address: string,
  notification: NotificationRecord,
  locale: Locale,
) {
  const rendered = renderAlert({ topic: notification.topic, params: notification.params, locale });
  return yield* (yield* EmailSender)
    .send(
      {
        to: [address],
        replyTo: null,
        subject: rendered.subject,
        html: rendered.html,
        text: rendered.text,
        attachments: [],
        tags: {
          template: `alert.${notification.topic}`,
          workspaceId: row.workspaceId,
          notificationDeliveryId: row.id,
          language: locale,
        },
      },
      { idempotencyKey: row.idempotencyKey },
    )
    .pipe(
      Effect.as(SENT),
      Effect.catchTags({
        EmailRejected: () =>
          Effect.succeed<SendOutcome>({ _tag: "Final", status: "failed", reason: "rejected" }),
        EmailNotAccepted: () =>
          Effect.succeed<SendOutcome>({ _tag: "Retry", cause: "not_accepted" }),
        EmailOutcomeUnknown: () =>
          Effect.succeed<SendOutcome>({ _tag: "Retry", cause: "outcome_unknown" }),
      }),
    );
});

const sendPush = Effect.fn("sendPush")(function* (
  row: NotificationDeliveryRecord,
  deviceId: PushDeviceId,
  notification: NotificationRecord,
  locale: Locale,
) {
  const device = yield* (yield* PushDevicesRepo).findOwn(notification.userId, deviceId);
  if (Option.isNone(device) || device.value.revokedAt !== null) {
    return { _tag: "Final", status: "skipped", reason: "device_revoked" } satisfies SendOutcome;
  }
  // Ciphertext under a rotated key never decrypts again: revoke like a dead token (ADR-0010).
  const decrypted = yield* Effect.exit(
    (yield* PushTokenCipher).decrypt(device.value.tokenCiphertext),
  );
  if (Exit.isFailure(decrypted)) {
    return {
      _tag: "Final",
      status: "failed",
      reason: "token_undecryptable",
      revoke: deviceId,
    } satisfies SendOutcome;
  }
  const token = decrypted.value;
  const rendered = renderPush({
    topic: notification.topic,
    severity: notification.severity,
    locale,
  });
  return yield* (yield* PushSender)
    .send(
      {
        token,
        platform: device.value.platform,
        title: rendered.title,
        body: rendered.body,
        data: {
          notificationId: notification.id,
          resourceType: notification.resourceType,
          resourceId: notification.resourceId,
        },
      },
      { idempotencyKey: row.idempotencyKey },
    )
    .pipe(
      Effect.as(SENT),
      Effect.catchTags({
        // A dead token never comes back: revoke the device and do not retry (ADR-0010).
        PushTokenInvalid: () =>
          Effect.succeed<SendOutcome>({
            _tag: "Final",
            status: "failed",
            reason: "token_invalid",
            revoke: deviceId,
          }),
        PushNotAccepted: () =>
          Effect.succeed<SendOutcome>({ _tag: "Retry", cause: "not_accepted" }),
      }),
    );
});

const finalOutcome = (status: "failed" | "skipped", reason: string): SendOutcome => ({
  _tag: "Final",
  status,
  reason,
});

const sendPersonalWebhook = Effect.fn("sendPersonalWebhook")(function* (
  row: NotificationDeliveryRecord,
  webhookId: PersonalWebhookId,
  notification: NotificationRecord,
) {
  const hooks = yield* PersonalWebhooksRepo;
  const hook = yield* hooks.findOwn(notification.userId, webhookId);
  if (Option.isNone(hook) || !hook.value.enabled) {
    return finalOutcome("skipped", "webhook_disabled");
  }
  if (!hook.value.topics.includes(notification.topic)) {
    return finalOutcome("skipped", "webhook_filtered");
  }
  const filter = hook.value.workspaceFilterIds;
  if (filter !== null && !filter.includes(row.workspaceId)) {
    return finalOutcome("skipped", "webhook_filtered");
  }
  const store = yield* CoreStore;
  const repo = yield* NotificationsRepo;
  const event = yield* store.transaction(
    repo.lockEvent(row.workspaceId, notification.alertEventId),
  );
  const body = yield* webhookBody(event);
  const sent = yield* Effect.result(sendSigned(hook.value, event.id, body));
  const at = yield* nowIso;
  if (Result.isSuccess(sent)) {
    yield* hooks.recordResult(notification.userId, webhookId, { _tag: "Delivered", at });
    return SENT;
  }
  const error = describeFailure(sent.failure);
  yield* hooks.recordResult(notification.userId, webhookId, { _tag: "Failed", at, error });
  const outcome: SendOutcome =
    sent.failure._tag === "WebhookRejected"
      ? finalOutcome("failed", error)
      : { _tag: "Retry", cause: "not_accepted" };
  return outcome;
});

const sendChannel = (
  row: NotificationDeliveryRecord,
  notification: NotificationRecord,
  locale: Locale,
) => {
  switch (row.target._tag) {
    case "Email":
      return sendEmail(row, row.target.address, notification, locale);
    case "PushDevice":
      return sendPush(row, row.target.deviceId, notification, locale);
    case "PersonalWebhook":
      return sendPersonalWebhook(row, row.target.webhookId, notification);
  }
};

const settle =
  (outcome: SendOutcome, at: string) =>
  (current: NotificationDeliveryRecord): Partial<NotificationDeliveryRecord> => {
    const attempts = current.attempts + 1;
    if (outcome._tag === "Sent") {
      return current.status === "sent"
        ? { attempts }
        : { status: "sent", attempts, sentAt: at, lastError: null };
    }
    if (current.status !== "sending") return { attempts };
    return outcome._tag === "Final"
      ? { status: outcome.status, attempts, lastError: outcome.reason }
      : { attempts, lastError: outcome.cause };
  };

/** Sends a `sending` row; any other status is returned unchanged without sending. */
export const dispatch = Effect.fn("dispatch")(function* (
  workspaceId: WorkspaceId,
  id: NotificationDeliveryId,
) {
  const store = yield* CoreStore;
  const repo = yield* NotificationsRepo;
  const row = yield* repo.getDelivery(workspaceId, id);
  if (row.status !== "sending") return row.status;
  const notification = yield* repo.getNotification(workspaceId, row.notificationId);
  const locale: Locale = yield* recipientLocale(workspaceId, notification.userId);
  const outcome = yield* sendChannel(row, notification, locale);
  const at = yield* nowIso;
  const next = yield* store.transaction(
    Effect.gen(function* () {
      if (outcome._tag === "Final" && outcome.revoke !== undefined)
        yield* (yield* PushDevicesRepo).revoke(outcome.revoke, at);
      return yield* transition(workspaceId, id, settle(outcome, at));
    }),
  );
  if (next.status === "sending" && outcome._tag === "Retry") {
    return yield* NotificationRetry.make({ deliveryId: id, cause: outcome.cause });
  }
  return next.status;
});

/** sending -> failed after the workflow exhausted its retries. */
export const giveUp = Effect.fn("giveUp")(function* (
  workspaceId: WorkspaceId,
  id: NotificationDeliveryId,
  reason = "retries_exhausted",
) {
  const store = yield* CoreStore;
  const next = yield* store.transaction(
    transition(workspaceId, id, (row) =>
      row.status === "sending" ? { status: "failed", lastError: reason } : null,
    ),
  );
  return next.status;
});

/** claim, then dispatch when claimed. */
export const deliver = Effect.fn("deliver")(function* (
  workspaceId: WorkspaceId,
  id: NotificationDeliveryId,
) {
  const status = yield* claim(workspaceId, id);
  return status === "sending" ? yield* dispatch(workspaceId, id) : status;
});

const logStartFailure = (message: string, item: string) => (cause: Cause.Cause<unknown>) =>
  Cause.hasInterrupts(cause) ? Effect.interrupt : Effect.logWarning(message, item, cause);

/**
 * OutboxReconcile for Member Alerts (J1a, cross-tenant): restarts the fan-out of events left
 * `pending`/`fanning_out` and the dispatch of deliveries left `queued`/`sending` whose
 * `updatedAt` is older than `olderThanMillis`. One start's failure is logged.
 */
export const reconcileStaleAlerts = Effect.fn("reconcileStaleAlerts")(function* (
  olderThanMillis: number,
) {
  const store = yield* CoreStore;
  const repo = yield* NotificationsRepo;
  const jobs = yield* AlertJobs;
  const before = (yield* DateTime.now).pipe(
    DateTime.subtractDuration(olderThanMillis),
    DateTime.formatIso,
  );
  const events = yield* store.transaction(repo.findStaleEvents(before));
  const deliveries = yield* store.transaction(repo.findStaleDeliveries(before));
  yield* Effect.forEach(
    events,
    (e) =>
      jobs
        .startFanout(e.workspaceId, e.id)
        .pipe(
          Effect.catchCause(logStartFailure("OutboxReconcile: alert fan-out start failed", e.id)),
        ),
    { discard: true, concurrency: 1 },
  );
  yield* Effect.forEach(
    deliveries,
    (d) =>
      jobs
        .startDispatch(d.workspaceId, d.id)
        .pipe(
          Effect.catchCause(logStartFailure("OutboxReconcile: notification start failed", d.id)),
        ),
    { discard: true, concurrency: 1 },
  );
  return {
    events: EffectArray.map(events, (e) => ({ workspaceId: e.workspaceId, id: e.id })),
    deliveries: EffectArray.map(deliveries, (d) => ({ workspaceId: d.workspaceId, id: d.id })),
  };
});

/**
 * Quiet-hours release (ADR-0011; the release wake and housekeeping's daily pass): `deferred`
 * rows whose `deliverAfter` has passed become `queued` and their dispatch starts after commit;
 * from then on the ADR-0009 outbox rules apply (J3 at claim, OutboxReconcile). A wake passes
 * its own instant as `notBefore`, so a clock a little behind the timer still releases its rows.
 * Returns the released rows.
 */
export const releaseDeferred = Effect.fn("releaseDeferred")(function* (notBefore?: string) {
  const store = yield* CoreStore;
  const jobs = yield* AlertJobs;
  const at = yield* nowIso;
  const cutoff = notBefore !== undefined && Date.parse(notBefore) > Date.parse(at) ? notBefore : at;
  return yield* store.transaction(
    Effect.gen(function* () {
      const repo = yield* NotificationsRepo;
      const due = yield* repo.findDueDeferred(cutoff);
      const released: Array<{ workspaceId: WorkspaceId; id: NotificationDeliveryId }> = [];
      for (const candidate of due) {
        const row = yield* repo.lockDelivery(candidate.workspaceId, candidate.id);
        if (row.status !== "deferred") continue;
        yield* repo.updateDelivery({ ...row, status: "queued", updatedAt: at });
        yield* store.afterCommit(jobs.startDispatch(row.workspaceId, row.id));
        released.push({ workspaceId: row.workspaceId, id: row.id });
      }
      return released;
    }),
  );
});

/** Housekeeping: the 90-day TTL of inbox rows and finished events. Returns rows deleted. */
export const purgeExpiredNotifications = Effect.fn("purgeExpiredNotifications")(function* () {
  const store = yield* CoreStore;
  const repo = yield* NotificationsRepo;
  const before = (yield* DateTime.now).pipe(
    DateTime.subtractDuration(NOTIFICATION_RETENTION_MILLIS),
    DateTime.formatIso,
  );
  return yield* store.transaction(repo.purgeBefore(before));
});
