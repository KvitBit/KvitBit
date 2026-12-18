/**
 * Email digests (ADR-0011): at 08:00 local (daily) and Monday 08:00 local (weekly) each user with
 * a digest-mode email topic gets one email listing their notifications of those topics since the
 * previous digest. Each user and kind has a chain of exact-time wakes (`runDigestWake`), armed
 * when the user starts using the kind or changes timing and re-armed by every wake; housekeeping's
 * daily `sendDigests` sends what a lost wake missed and re-arms the chains. The slot is claimed by
 * compare-and-set before sending, so a crash after the claim loses that digest (at most once);
 * the inbox still holds every alert.
 */
import {
  AlertTopic,
  type Locale,
  NotificationDeliveryId,
  type UserId,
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
import type { NotificationRecord } from "./record";
import { renderDigest } from "./render";
import { NotificationsRepo } from "./repo";
import {
  type DigestKind,
  defaultSettings,
  digestSlot,
  dueDigest,
  nextDigestSlot,
  resolvePreference,
} from "./settings";
import { digestKindsInUse, NotificationSettingsRepo } from "./settings-repo";
import { type DigestWake, NotificationTimers } from "./timers";
import { TOPIC_POLICY } from "./topics";

const KINDS = ["daily", "weekly"] as const satisfies ReadonlyArray<DigestKind>;
/** A week plus a day: covers a 169-hour DST week and a sweep that runs late. */
const LOOKBACK_MILLIS = 8 * 24 * 60 * 60 * 1000;

const isAlertTopic = Schema.is(AlertTopic);

/** Rows whose effective email mode in their Workspace is `kind`; critical ones went instantly. */
const digestRows = Effect.fn("digestRows")(function* (
  userId: UserId,
  kind: DigestKind,
  rows: ReadonlyArray<NotificationRecord>,
) {
  const notificationsRepo = yield* NotificationsRepo;
  const settingsRepo = yield* NotificationSettingsRepo;
  const user = yield* notificationsRepo.preferencesOfUser(userId);
  const overrides = yield* settingsRepo.overridesOfUser(userId);
  return EffectArray.filter(rows, (row) => {
    if (!isAlertTopic(row.topic) || row.severity === "critical") return false;
    const match = (p: { readonly topic: string; readonly channel: string }) =>
      p.topic === row.topic && p.channel === "email";
    const email = resolvePreference({
      mandatory: false,
      channel: "email",
      defaultEnabled: TOPIC_POLICY[row.topic].defaultEnabled,
      override: Option.getOrUndefined(
        EffectArray.findFirst(overrides, (o) => o.workspaceId === row.workspaceId && match(o)),
      ),
      user: Option.getOrUndefined(EffectArray.findFirst(user, match)),
    });
    return email.enabled && email.digestMode === kind;
  });
});

/** Drops rows already emailed: instantly before a mode switch, or by an earlier digest. */
const notEmailed = Effect.fn("notEmailed")(function* (rows: ReadonlyArray<NotificationRecord>) {
  const emailed = yield* (yield* NotificationsRepo).emailedAmong(
    EffectArray.map(rows, (r) => r.id),
  );
  return EffectArray.filter(rows, (r) => !emailed.includes(r.id));
});

/**
 * Records each listed row as emailed (a `sent` email delivery addressed to the digest), so a
 * later digest of any kind never repeats it. Written before the send: at most once.
 */
const markDigested = Effect.fn("markDigested")(function* (
  items: ReadonlyArray<NotificationRecord>,
  key: string,
  at: string,
) {
  const repo = yield* NotificationsRepo;
  for (const row of items) {
    const id = yield* newId(NotificationDeliveryId.make);
    yield* repo.insertDelivery({
      id,
      workspaceId: row.workspaceId,
      revision: 1,
      notificationId: row.id,
      channel: "email",
      targetAddress: "digest",
      status: "sent",
      deliverAfter: null,
      workflowAttempt: 0,
      idempotencyKey: `${key}:${row.id}`,
      attempts: 1,
      lastError: null,
      sentAt: at,
      updatedAt: at,
      createdAt: at,
    });
  }
});

const liveWorkspaceIds = Effect.fn("liveWorkspaceIds")(function* (userId: UserId) {
  const memberships = yield* (yield* WorkspacesRepo).listMembershipsOfUser(userId);
  return EffectArray.flatMap(memberships, (m) => (m.removedAt === null ? [m.workspaceId] : []));
});

const sendDigestEmail = Effect.fn("sendDigestEmail")(function* (
  userId: UserId,
  kind: DigestKind,
  key: string,
  items: EffectArray.NonEmptyReadonlyArray<NotificationRecord>,
) {
  const [user] = yield* (yield* UserDirectory).lookup([userId]);
  if (user === undefined) return false;
  const first = EffectArray.headNonEmpty(items);
  const locale: Locale =
    user.locale ??
    (yield* (yield* WorkspacesRepo).getWorkspace(first.workspaceId)).defaults.language;
  const rendered = renderDigest({ kind, locale, items });
  yield* (yield* EmailSender).send(
    {
      to: [user.email],
      replyTo: "",
      subject: rendered.subject,
      html: rendered.html,
      text: rendered.text,
      attachments: [],
      tags: { template: `alert.digest.${kind}`, workspaceId: first.workspaceId, language: locale },
    },
    { idempotencyKey: key },
  );
  return true;
});

/**
 * Where a digest's rows start: eight days before the slot, this kind's own stamp when older,
 * and the other kind's stamp when within eight days of this kind's own (it freezes once that
 * kind is unused). Generous on purpose: rows already emailed are filtered out, so a wide window
 * repeats nothing; a switch followed by missed sweeps still keeps the waiting rows.
 */
const windowStart = (own: string | null, other: string | null, slot: string) => {
  const floor = Date.parse(slot) - LOOKBACK_MILLIS;
  if (own === null) return DateTime.formatIso(DateTime.makeUnsafe(floor));
  const ownAt = Date.parse(own);
  const otherAt = other === null ? ownAt : Math.max(Date.parse(other), ownAt - LOOKBACK_MILLIS);
  return DateTime.formatIso(DateTime.makeUnsafe(Math.min(floor, ownAt, otherAt)));
};

const settingsOfUser = Effect.fn("settingsOfUser")(function* (userId: UserId) {
  const [stored] = yield* (yield* NotificationSettingsRepo).settingsOf([userId]);
  return stored ?? defaultSettings(userId);
});

/** Claims and sends one user's digest when due; `true` when an email went out. */
const digestUser = Effect.fn("digestUser")(function* (
  kind: DigestKind,
  userId: UserId,
  at: string,
) {
  const settingsRepo = yield* NotificationSettingsRepo;
  const [stored] = yield* settingsRepo.settingsOf([userId]);
  const settings = stored ?? defaultSettings(userId);
  const slot = dueDigest({ kind, settings, at });
  if (slot === null) return false;
  const last = kind === "daily" ? settings.lastDailyDigestAt : settings.lastWeeklyDigestAt;
  const store = yield* CoreStore;
  const claimed = yield* store.transaction(settingsRepo.claimDigest(userId, kind, last, at));
  if (!claimed) return false;
  const other = kind === "daily" ? settings.lastWeeklyDigestAt : settings.lastDailyDigestAt;
  const since = windowStart(last, other, slot);
  const workspaceIds = yield* liveWorkspaceIds(userId);
  const notificationsRepo = yield* NotificationsRepo;
  const rows = yield* notificationsRepo.listSince(userId, workspaceIds, since);
  const inMode = yield* digestRows(userId, kind, rows);
  const items = yield* notEmailed(inMode);
  if (!EffectArray.isReadonlyArrayNonEmpty(items)) return false;
  const key = `digest:${userId}:${kind}:${slot}`;
  yield* store.transaction(markDigested(items, key, at));
  return yield* sendDigestEmail(userId, kind, key, items);
});

const logFailure = (userId: UserId) => (cause: Cause.Cause<unknown>) =>
  Cause.hasInterrupts(cause)
    ? Effect.interrupt
    : Effect.as(Effect.logWarning("Digest sweep: digest failed", userId, cause), false);

/** Starts the wake of the user's next `kind` slot after `at` while the user still uses `kind`. */
const rearm = Effect.fn("rearmDigest")(function* (userId: UserId, kind: DigestKind, at: string) {
  const inUse = yield* digestKindsInUse(userId);
  if (!inUse.includes(kind)) return;
  const { timeZone } = yield* settingsOfUser(userId);
  yield* (yield* NotificationTimers).digest({
    userId,
    kind,
    slot: nextDigestSlot({ kind, timeZone, at }),
  });
});

/**
 * Arms the next slot's wake of each digest kind the user uses, after commit. Call inside the
 * transaction that switched a kind on or changed the user's timing; a wake whose slot no longer
 * matches the user's settings is a no-op that re-arms from the current settings.
 */
export const armDigests = Effect.fn("armDigests")(function* (userId: UserId, at: string) {
  const kinds = yield* digestKindsInUse(userId);
  if (kinds.length === 0) return;
  const { timeZone } = yield* settingsOfUser(userId);
  const store = yield* CoreStore;
  const timers = yield* NotificationTimers;
  for (const kind of kinds)
    yield* store.afterCommit(
      timers.digest({ userId, kind, slot: nextDigestSlot({ kind, timeZone, at }) }),
    );
});

export type DigestWakeOutcome = "sent" | "skipped" | "stale";

/**
 * One digest wake: sends the user's digest only while `wake.slot` is still the user's current
 * slot (a time-zone change makes older wakes stale), then arms the next slot. The claim keeps a
 * slot to one email when a wake and the daily pass race.
 */
export const runDigestWake = Effect.fn("runDigestWake")(function* (wake: DigestWake) {
  const now = yield* DateTime.now;
  const nowMs = DateTime.toEpochMillis(now);
  // A timer firing a little early still belongs to its slot.
  const at = DateTime.formatIso(DateTime.makeUnsafe(Math.max(nowMs, Date.parse(wake.slot))));
  const { timeZone } = yield* settingsOfUser(wake.userId);
  const current = digestSlot({ kind: wake.kind, timeZone, at });
  const outcome: DigestWakeOutcome =
    Date.parse(current) !== Date.parse(wake.slot)
      ? "stale"
      : (yield* digestUser(wake.kind, wake.userId, at))
        ? "sent"
        : "skipped";
  yield* rearm(wake.userId, wake.kind, at);
  return outcome;
});

const logRearmFailure = (userId: UserId) => (cause: Cause.Cause<unknown>) =>
  Cause.hasInterrupts(cause)
    ? Effect.interrupt
    : Effect.logWarning("Digest sweep: re-arming the digest wake failed", userId, cause);

/**
 * Sends every due daily and weekly digest and re-arms each user's wake chain (housekeeping's
 * daily safety net); one user's failure is logged. Returns emails sent.
 */
export const sendDigests = Effect.fn("sendDigests")(function* () {
  const nowUtc = yield* DateTime.now;
  const at = DateTime.formatIso(nowUtc);
  const repo = yield* NotificationsRepo;
  const settingsRepo = yield* NotificationSettingsRepo;
  let sent = 0;
  for (const kind of KINDS) {
    const users = EffectArray.dedupe([
      ...(yield* repo.digestUsers(kind)),
      ...(yield* settingsRepo.digestUsers(kind)),
    ]);
    for (const userId of users) {
      const ok = yield* digestUser(kind, userId, at).pipe(Effect.catchCause(logFailure(userId)));
      if (ok) sent += 1;
      yield* rearm(userId, kind, at).pipe(Effect.catchCause(logRearmFailure(userId)));
    }
  }
  return sent;
});
