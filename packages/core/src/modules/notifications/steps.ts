/**
 * Member Alert job steps (ADR-0009), each in its own transaction and idempotent by row status,
 * so a replayed Activity or a reconcile restart (J1a) is harmless:
 * - `fanout`: pending|fanning_out -> fanned_out; inserts inbox rows and email delivery rows for
 *   the recipients the topic policy names, then starts their dispatch after commit;
 * - `claim`: queued -> sending when the J3 re-check passes (live membership, targeted role,
 *   existing user), else skipped; a sending row is re-checked as well;
 * - `dispatch`: sending -> sent | failed (rejected); retryable outcomes fail with
 *   `NotificationRetry`; the EmailSender key is the row's `idempotencyKey` (J2);
 * - `giveUp`: sending -> failed after retries.
 */
import {
  type AlertEventId,
  AlertTopic,
  type Locale,
  NotificationDeliveryId,
  NotificationId,
  type UserId,
  type WorkspaceId,
} from "@kvitbit/domain/contract";
import { EmailSender } from "@kvitbit/domain/ports";
import * as EffectArray from "effect/Array";
import * as Cause from "effect/Cause";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { newId } from "../../shared/ids";
import { CoreStore } from "../../store/CoreStore";
import { UserDirectory } from "../workspaces/ports";
import { WorkspacesRepo } from "../workspaces/repo";
import { AlertJobs } from "./jobs";
import type { AlertEventRecord, NotificationDeliveryRecord } from "./record";
import { renderAlert } from "./render";
import { type NotificationPreference, NotificationsRepo } from "./repo";
import { TOPIC_POLICY, type TopicPolicy, targets } from "./topics";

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

const enabled = (
  prefs: ReadonlyArray<NotificationPreference>,
  userId: UserId,
  channel: NotificationPreference["channel"],
) =>
  EffectArray.findFirst(prefs, (p) => p.userId === userId && p.channel === channel).pipe(
    Option.match({ onNone: () => true, onSome: (p) => p.enabled }),
  );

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

const fanoutLocked = Effect.fn("fanoutLocked")(function* (event: AlertEventRecord) {
  const repo = yield* NotificationsRepo;
  const at = yield* nowIso;
  const policy = policyOf(event.topic);
  if (policy === null) {
    // A topic from a newer build: keep the row for the inbox query, but nothing to fan out.
    return yield* repo.updateEvent({ ...event, status: "failed", updatedAt: at });
  }
  const users = yield* recipients(event, policy);
  const prefs = yield* repo.preferences(
    EffectArray.map(users, (u) => u.userId),
    event.topic,
  );
  for (const user of users) {
    const inApp = policy.mandatoryInApp || enabled(prefs, user.userId, "in_app");
    const email = enabled(prefs, user.userId, "email");
    if (!(inApp || email)) continue;
    const notification = yield* repo.insertNotification({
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
      // Email only: the row exists for its delivery but stays out of the inbox.
      archivedAt: inApp ? null : at,
      createdAt: at,
    });
    if (!email) continue;
    yield* repo.insertDelivery({
      id: yield* newId(NotificationDeliveryId.make),
      workspaceId: event.workspaceId,
      revision: 1,
      notificationId: notification.id,
      channel: "email",
      targetAddress: user.email,
      status: "queued",
      workflowAttempt: 0,
      idempotencyKey: `notification:${notification.id}:email`,
      attempts: 0,
      lastError: null,
      sentAt: null,
      updatedAt: at,
      createdAt: at,
    });
  }
  return yield* repo.updateEvent({ ...event, status: "fanned_out", updatedAt: at });
});

/** pending|fanning_out -> fanned_out (or failed for an unknown topic); returns the status. */
export const fanout = Effect.fn("fanout")(function* (workspaceId: WorkspaceId, id: AlertEventId) {
  const store = yield* CoreStore;
  const jobs = yield* AlertJobs;
  return yield* store.transaction(
    Effect.gen(function* () {
      const repo = yield* NotificationsRepo;
      const event = yield* repo.lockEvent(workspaceId, id);
      // A retried run after `fanned_out` still restarts queued sends: the earlier
      // afterCommit may have been lost with its process.
      const next =
        event.status === "pending" || event.status === "fanning_out"
          ? yield* fanoutLocked(event)
          : event;
      const rows = yield* repo.deliveriesOfEvent(workspaceId, id);
      for (const row of rows) {
        if (row.status === "queued")
          yield* store.afterCommit(jobs.startDispatch(workspaceId, row.id));
      }
      return next.status;
    }),
  );
});

/** pending|fanning_out -> failed once the fan-out workflow gave up (SuspendOnFailure). */
export const failFanout = Effect.fn("failFanout")(function* (
  workspaceId: WorkspaceId,
  id: AlertEventId,
) {
  const store = yield* CoreStore;
  return yield* store.transaction(
    Effect.gen(function* () {
      const repo = yield* NotificationsRepo;
      const event = yield* repo.lockEvent(workspaceId, id);
      if (event.status === "fanned_out" || event.status === "failed") return event.status;
      const next = yield* repo.updateEvent({
        ...event,
        status: "failed",
        updatedAt: yield* nowIso,
      });
      return next.status;
    }),
  );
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
  return users.length === 0 ? "user_deleted" : null;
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
      if (isTerminal(row.status)) return row.status;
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

const outcomeTag = (tag: string) =>
  tag === "EmailNotAccepted" ? "not_accepted" : "outcome_unknown";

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
  const rendered = renderAlert({ topic: notification.topic, params: notification.params, locale });
  const outcome = yield* (yield* EmailSender)
    .send(
      {
        to: [row.targetAddress],
        replyTo: "",
        subject: rendered.subject,
        html: rendered.html,
        text: rendered.text,
        attachments: [],
        tags: {
          template: `alert.${notification.topic}`,
          workspaceId,
          notificationDeliveryId: row.id,
          language: locale,
        },
      },
      { idempotencyKey: row.idempotencyKey },
    )
    .pipe(Effect.result);
  const at = yield* nowIso;
  const next = yield* store.transaction(
    transition(workspaceId, id, (current) => {
      const attempts = current.attempts + 1;
      if (outcome._tag === "Success") {
        return current.status === "sent"
          ? { attempts }
          : { status: "sent", attempts, sentAt: at, lastError: null };
      }
      if (current.status !== "sending") return { attempts };
      return outcome.failure._tag === "EmailRejected"
        ? { status: "failed", attempts, lastError: "rejected" }
        : { attempts, lastError: outcomeTag(outcome.failure._tag) };
    }),
  );
  if (next.status === "sending" && outcome._tag === "Failure") {
    return yield* NotificationRetry.make({
      deliveryId: id,
      cause: outcomeTag(outcome.failure._tag),
    });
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
  return isTerminal(status) ? status : yield* dispatch(workspaceId, id);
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
