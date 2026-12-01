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
import * as Option from "effect/Option";
import { CoreStore } from "../../store/CoreStore";
import { UserDirectory } from "../workspaces/ports";
import { WorkspacesRepo } from "../workspaces/repo";
import type { NotificationRecord } from "./record";
import { renderDigest } from "./render";
import { type NotificationPreference, NotificationsRepo } from "./repo";
import { type DigestKind, defaultSettings, dueDigest } from "./settings";
import { NotificationSettingsRepo, type WorkspacePreferenceRecord } from "./settings-repo";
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
  const notificationsRepo = yield* NotificationsRepo;
  const settingsRepo = yield* NotificationSettingsRepo;
  const user = yield* notificationsRepo.preferencesOfUser(userId);
  const overrides = yield* settingsRepo.overridesOfUser(userId);
  return EffectArray.filter(rows, (row) => {
    if (!(row.topic in TOPIC_POLICY) || row.severity === "critical") return false;
    const since = digestSince(kind, ruleOf(overrides, user, row));
    // Rows from before the topic entered this mode went out by its earlier cadence.
    return since !== null && Date.parse(row.createdAt) > since;
  });
});

interface Rules {
  readonly override: WorkspacePreferenceRecord | undefined;
  readonly user: NotificationPreference | undefined;
}

const ruleOf = (
  overrides: ReadonlyArray<WorkspacePreferenceRecord>,
  user: ReadonlyArray<NotificationPreference>,
  row: NotificationRecord,
): Rules => {
  const match = (p: { readonly topic: string; readonly channel: string }) =>
    p.topic === row.topic && p.channel === "email";
  const override = EffectArray.findFirst(
    overrides,
    (o) => o.workspaceId === row.workspaceId && match(o),
  );
  return {
    override: Option.getOrUndefined(override),
    user: Option.getOrUndefined(EffectArray.findFirst(user, match)),
  };
};

/**
 * Since when the row's topic has been in digest mode `kind` (epoch millis), or null when it is
 * not. An override equal to the user preference continues the user preference's window.
 */
const digestSince = (kind: DigestKind, { override, user }: Rules): number | null => {
  const rule = override ?? user;
  if (rule === undefined || !rule.enabled || rule.digestMode !== kind) return null;
  const since = Date.parse(rule.modeSince);
  const sameAsUser = override !== undefined && user?.digestMode === kind && user.enabled;
  return sameAsUser ? Math.min(since, Date.parse(user.modeSince)) : since;
};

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
  const slot = dueDigest({ kind, settings, at });
  if (slot === null) return false;
  const last = kind === "daily" ? settings.lastDailyDigestAt : settings.lastWeeklyDigestAt;
  const store = yield* CoreStore;
  const claimed = yield* store.transaction(settingsRepo.claimDigest(userId, kind, last, at));
  if (!claimed) return false;
  const since =
    last ??
    DateTime.formatIso(DateTime.subtractDuration(DateTime.makeUnsafe(slot), PERIOD_MILLIS[kind]));
  const workspaceIds = yield* liveWorkspaceIds(userId);
  const notificationsRepo = yield* NotificationsRepo;
  const rows = yield* notificationsRepo.listSince(userId, workspaceIds, since);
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
    }
  }
  return sent;
});
