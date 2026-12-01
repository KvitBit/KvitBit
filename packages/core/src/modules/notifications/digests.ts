/**
 * Email digests (ADR-0011), run by the `notificationDigestSweep` cron: at 08:00 local (daily) and
 * Monday 08:00 local (weekly) each user with a digest-mode email topic gets one email listing
 * their notifications of those topics since the previous digest. The slot is claimed by
 * compare-and-set before sending, so a crash after the claim loses that digest (at most once);
 * the inbox still holds every alert.
 */
import type { Locale, UserId } from "@kvitbit/domain/contract";
import { EmailSender } from "@kvitbit/domain/ports";
import * as EffectArray from "effect/Array";
import * as Cause from "effect/Cause";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import { CoreStore } from "../../store/CoreStore";
import { UserDirectory } from "../workspaces/ports";
import { WorkspacesRepo } from "../workspaces/repo";
import type { NotificationRecord } from "./record";
import { renderDigest } from "./render";
import { NotificationsRepo } from "./repo";
import { type DigestKind, defaultSettings, dueDigest, resolvePreference } from "./settings";
import { NotificationSettingsRepo } from "./settings-repo";
import { TOPIC_POLICY } from "./topics";

const KINDS = ["daily", "weekly"] as const satisfies ReadonlyArray<DigestKind>;
const PERIOD_MILLIS = {
  daily: 24 * 60 * 60 * 1000,
  weekly: 7 * 24 * 60 * 60 * 1000,
} satisfies Record<DigestKind, number>;

/** Rows whose effective email mode in their Workspace is `kind`; critical ones went instantly. */
const digestRows = Effect.fn("digestRows")(function* (
  userId: UserId,
  kind: DigestKind,
  rows: ReadonlyArray<NotificationRecord>,
) {
  const user = yield* (yield* NotificationsRepo).preferencesOfUser(userId);
  const overrides = yield* (yield* NotificationSettingsRepo).overridesOfUser(userId);
  return EffectArray.filter(rows, (row) => {
    if (!(row.topic in TOPIC_POLICY) || row.severity === "critical") return false;
    const match = (p: { readonly topic: string; readonly channel: string }) =>
      p.topic === row.topic && p.channel === "email";
    const email = resolvePreference({
      mandatory: false,
      channel: "email",
      override: overrides.find((o) => o.workspaceId === row.workspaceId && match(o)),
      user: user.find(match),
    });
    return email.enabled && email.digestMode === kind;
  });
});

const liveWorkspaceIds = Effect.fn("liveWorkspaceIds")(function* (userId: UserId) {
  const memberships = yield* (yield* WorkspacesRepo).listMembershipsOfUser(userId);
  return EffectArray.flatMap(memberships, (m) => (m.removedAt === null ? [m.workspaceId] : []));
});

const sendDigestEmail = Effect.fn("sendDigestEmail")(function* (
  userId: UserId,
  kind: DigestKind,
  slot: string,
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
    { idempotencyKey: `digest:${userId}:${kind}:${slot}` },
  );
  return true;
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
  const slot = dueDigest(kind, settings, at);
  if (slot === null) return false;
  const last = kind === "daily" ? settings.lastDailyDigestAt : settings.lastWeeklyDigestAt;
  const claimed = yield* (yield* CoreStore).transaction(
    settingsRepo.claimDigest(userId, kind, last, at),
  );
  if (!claimed) return false;
  const since = last ?? new Date(Date.parse(slot) - PERIOD_MILLIS[kind]).toISOString();
  const workspaceIds = yield* liveWorkspaceIds(userId);
  const rows = yield* (yield* NotificationsRepo).listSince(userId, workspaceIds, since);
  const items = yield* digestRows(userId, kind, rows);
  return EffectArray.isReadonlyArrayNonEmpty(items)
    ? yield* sendDigestEmail(userId, kind, slot, items)
    : false;
});

const logFailure = (userId: UserId) => (cause: Cause.Cause<unknown>) =>
  Cause.hasInterrupts(cause)
    ? Effect.interrupt
    : Effect.as(Effect.logWarning("Digest sweep: digest failed", userId, cause), false);

/** Sends every due daily and weekly digest; one user's failure is logged. Returns emails sent. */
export const sendDigests = Effect.fn("sendDigests")(function* () {
  const at = DateTime.formatIso(yield* DateTime.now);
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
    }
  }
  return sent;
});
