/**
 * `NotificationSettingsRepo` (ADR-0011): `notification_settings` (timing and digest stamps) and
 * `workspace_notification_preferences` (a member's per-Workspace overrides), plus the in-memory
 * `NotificationSettingsRepoMemory` for tests.
 */
import type {
  DigestMode,
  NotificationChannel,
  UserId,
  WorkspaceId,
} from "@kvitbit/domain/contract";
import * as EffectArray from "effect/Array";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import type { StoreUnavailable } from "../../store/CoreStore";
import { NotificationsRepo } from "./repo";
import {
  type DigestKind,
  defaultSettings,
  type NotificationSettings,
  type QuietHours,
} from "./settings";

/** One `workspace_notification_preferences` row. */
export interface WorkspacePreferenceRecord {
  readonly workspaceId: WorkspaceId;
  readonly userId: UserId;
  readonly topic: string;
  readonly channel: NotificationChannel;
  readonly enabled: boolean;
  readonly digestMode: DigestMode;
  /** When the override entered its current digest mode (stored as `updated_at`). */
  readonly modeSince: string;
}

/** An override to store; the repo keeps `modeSince` unless `digestMode` changes. */
export type OverrideWrite = Omit<WorkspacePreferenceRecord, "modeSince">;

export interface TimingChange {
  readonly timeZone?: string | undefined;
  readonly quietHours?: QuietHours | undefined;
}

type Fail = StoreUnavailable;

export class NotificationSettingsRepo extends Context.Service<
  NotificationSettingsRepo,
  {
    /** Stored rows of `userIds`; a missing row means the defaults. */
    readonly settingsOf: (
      userIds: ReadonlyArray<UserId>,
    ) => Effect.Effect<ReadonlyArray<NotificationSettings>, Fail>;
    /** Upserts the zone and quiet hours; the digest stamps stay. */
    readonly saveTiming: (userId: UserId, change: TimingChange) => Effect.Effect<void, Fail>;
    /**
     * Compare-and-set of `last_daily_digest_at` / `last_weekly_digest_at` from `expected` to `at`
     * (a missing row counts as null). `false` when another sweep won.
     */
    readonly claimDigest: (
      userId: UserId,
      kind: DigestKind,
      expected: string | null,
      at: string,
    ) => Effect.Effect<boolean, Fail>;
    /** Users with an email override in digest mode `kind` (user-level rows: NotificationsRepo). */
    readonly digestUsers: (kind: DigestKind) => Effect.Effect<ReadonlyArray<UserId>, Fail>;
    /** Overrides of `userIds` in one Workspace; `topic` narrows to one topic. */
    readonly overrides: (
      workspaceId: WorkspaceId,
      userIds: ReadonlyArray<UserId>,
      topic?: string,
    ) => Effect.Effect<ReadonlyArray<WorkspacePreferenceRecord>, Fail>;
    /** Every override of one user in any Workspace (digest resolution). */
    readonly overridesOfUser: (
      userId: UserId,
    ) => Effect.Effect<ReadonlyArray<WorkspacePreferenceRecord>, Fail>;
    readonly setOverride: (row: OverrideWrite) => Effect.Effect<void, Fail>;
    readonly removeOverride: (
      key: Pick<WorkspacePreferenceRecord, "workspaceId" | "userId" | "topic" | "channel">,
    ) => Effect.Effect<void, Fail>;
  }
>()("@kvitbit/core/modules/notifications/settings-repo/NotificationSettingsRepo") {}

/** In-memory `NotificationSettingsRepo` (tests). */
export const NotificationSettingsRepoMemory: Layer.Layer<NotificationSettingsRepo> = Layer.effect(
  NotificationSettingsRepo,
  Effect.gen(function* () {
    const settings = yield* Ref.make<ReadonlyMap<UserId, NotificationSettings>>(new Map());
    const overrides = yield* Ref.make<ReadonlyMap<string, WorkspacePreferenceRecord>>(new Map());
    return NotificationSettingsRepo.of({ ...settingsOps(settings), ...overrideOps(overrides) });
  }),
);

type Service = NotificationSettingsRepo["Service"];

const settingsOps = (
  settings: Ref.Ref<ReadonlyMap<UserId, NotificationSettings>>,
): Pick<Service, "settingsOf" | "saveTiming" | "claimDigest"> => {
  const current = (userId: UserId) =>
    Effect.map(Ref.get(settings), (all) => all.get(userId) ?? defaultSettings(userId));
  const put = (next: NotificationSettings) =>
    Ref.update(settings, (all) => new Map(all).set(next.userId, next));
  return {
    settingsOf: Effect.fn("NotificationSettingsRepo.settingsOf")(function* (userIds) {
      const all = yield* Ref.get(settings);
      return EffectArray.flatMap(userIds, (id) => {
        const row = all.get(id);
        return row === undefined ? [] : [row];
      });
    }),
    saveTiming: Effect.fn("NotificationSettingsRepo.saveTiming")(function* (userId, change) {
      const s = yield* current(userId);
      yield* put({
        ...s,
        timeZone: change.timeZone ?? s.timeZone,
        quietHours: change.quietHours ?? s.quietHours,
      });
    }),
    claimDigest: Effect.fn("NotificationSettingsRepo.claimDigest")(
      function* (userId, kind, expected, at) {
        const s = yield* current(userId);
        const stamp = kind === "daily" ? s.lastDailyDigestAt : s.lastWeeklyDigestAt;
        if (stamp !== expected) return false;
        yield* put(
          kind === "daily" ? { ...s, lastDailyDigestAt: at } : { ...s, lastWeeklyDigestAt: at },
        );
        return true;
      },
    ),
  };
};

const overrideOps = (
  overrides: Ref.Ref<ReadonlyMap<string, WorkspacePreferenceRecord>>,
): Pick<
  Service,
  "digestUsers" | "overrides" | "overridesOfUser" | "setOverride" | "removeOverride"
> => {
  const list = (keep: (r: WorkspacePreferenceRecord) => boolean) =>
    Effect.map(Ref.get(overrides), (all) => EffectArray.filter([...all.values()], keep));
  const inScope =
    (workspaceId: WorkspaceId, userIds: ReadonlyArray<UserId>, topic: string | undefined) =>
    (r: WorkspacePreferenceRecord) => {
      if (r.workspaceId !== workspaceId || !userIds.includes(r.userId)) return false;
      return topic === undefined || r.topic === topic;
    };
  const isDigest = (kind: DigestKind) => (r: WorkspacePreferenceRecord) =>
    r.channel === "email" && r.digestMode === kind;
  return {
    digestUsers: Effect.fn("NotificationSettingsRepo.digestUsers")(function* (kind) {
      const rows = yield* list(isDigest(kind));
      return EffectArray.dedupe(EffectArray.map(rows, (r) => r.userId));
    }),
    overrides: Effect.fn("NotificationSettingsRepo.overrides")((workspaceId, userIds, topic) =>
      list(inScope(workspaceId, userIds, topic)),
    ),
    overridesOfUser: Effect.fn("NotificationSettingsRepo.overridesOfUser")((userId) =>
      list((r) => r.userId === userId),
    ),
    setOverride: Effect.fn("NotificationSettingsRepo.setOverride")(function* (row) {
      const clock = yield* DateTime.now;
      const at = DateTime.formatIso(clock);
      yield* Ref.update(overrides, (all) => {
        const previous = all.get(overrideKey(row));
        const modeSince =
          previous !== undefined && previous.digestMode === row.digestMode
            ? previous.modeSince
            : at;
        return new Map(all).set(overrideKey(row), { ...row, modeSince });
      });
    }),
    removeOverride: Effect.fn("NotificationSettingsRepo.removeOverride")((key) =>
      Ref.update(overrides, (all) => {
        const next = new Map(all);
        next.delete(overrideKey(key));
        return next;
      }),
    ),
  };
};

function overrideKey(
  r: Pick<WorkspacePreferenceRecord, "workspaceId" | "userId" | "topic" | "channel">,
) {
  return `${r.workspaceId}\u0000${r.userId}\u0000${r.topic}\u0000${r.channel}`;
}

/**
 * The digest kind a change switches an email topic into, if any. Switching restarts that
 * digest's clock so the first digest waits for the next 08:00 slot (ADR-0011).
 */
export const switchedDigest = (change: {
  readonly channel: NotificationChannel;
  readonly digestMode?: DigestMode | undefined;
  readonly previous: DigestMode | undefined;
}): DigestKind | null => {
  const mode = change.digestMode;
  if (change.channel !== "email" || mode === change.previous) return null;
  return mode === "daily" || mode === "weekly" ? mode : null;
};

/**
 * The kinds among `kinds` the user has no email topic in yet (user preference or any override).
 * Only a first topic restarts that digest's clock; a later one joins the running window, so
 * rows already waiting for the digest are kept. Run before saving the change.
 */
export const firstDigestKinds = Effect.fn("firstDigestKinds")(function* (
  userId: UserId,
  kinds: ReadonlyArray<DigestKind>,
) {
  if (kinds.length === 0) return [];
  const user = yield* (yield* NotificationsRepo).preferencesOfUser(userId);
  const overrides = yield* (yield* NotificationSettingsRepo).overridesOfUser(userId);
  const inUse = (kind: DigestKind) =>
    EffectArray.some(
      [...user, ...overrides],
      (p) => p.channel === "email" && p.enabled && p.digestMode === kind,
    );
  return EffectArray.filter(EffectArray.dedupe(kinds), (k) => !inUse(k));
});

/** Stamps `last_<kind>_digest_at = at` so the next digest lists only rows after `at`. */
export const restartDigests = Effect.fn("restartDigests")(function* (
  userId: UserId,
  kinds: ReadonlyArray<DigestKind>,
  at: string,
) {
  const repo = yield* NotificationSettingsRepo;
  const stored = yield* repo.settingsOf([userId]);
  const current = stored[0] ?? defaultSettings(userId);
  for (const kind of EffectArray.dedupe(kinds)) {
    const stamp = kind === "daily" ? current.lastDailyDigestAt : current.lastWeeklyDigestAt;
    yield* repo.claimDigest(userId, kind, stamp, at);
  }
});
