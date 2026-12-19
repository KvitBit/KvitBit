/**
 * `Inbox` (ADR-0009 phase 1): the signed-in user's in-app notifications and user-level
 * preferences. Rows are shown only for Workspaces where the user is still a live Member
 * (`removedAt === null`); a removed Member keeps rows until the 90-day purge but never sees them.
 */
import {
  AlertTopic,
  type DigestMode,
  Invalid,
  NotFound,
  type NotificationChannel,
  NotificationId,
  PersonalChannel,
  topicDefaultEnabled,
  type Unavailable,
  type UserId,
  type WorkspaceId,
} from "@kvitbit/domain/contract";
import * as EffectArray from "effect/Array";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import { orUnavailable } from "../../shared/errors";
import { CoreStore, type StoreUnavailable } from "../../store/CoreStore";
import { WorkspacesRepo } from "../workspaces/repo";
import { armDigests } from "./digests";
import type { NotificationRecord } from "./record";
import { type NotificationPreference, NotificationsRepo } from "./repo";
import {
  type DigestKind,
  defaultSettings,
  isClockTime,
  isTimeZone,
  type NotificationSettings,
  type QuietHours,
  resolvePreference,
  storedDigestMode,
} from "./settings";
import {
  firstDigestKinds,
  NotificationSettingsRepo,
  restartDigests,
  switchedDigest,
} from "./settings-repo";
import { NotificationTimers } from "./timers";
import { TOPIC_POLICY } from "./topics";

export interface InboxUser {
  readonly userId: UserId;
}

export interface InboxListInput {
  readonly unreadOnly: boolean;
  readonly limit: number;
  readonly cursor: string | null;
  /** Optional single-Workspace scope (e.g. MCP grant isolation, ADR-0016). */
  readonly workspaceId?: WorkspaceId | undefined;
}

export interface InboxPage {
  readonly items: ReadonlyArray<NotificationRecord>;
  readonly nextCursor: string | null;
}

export interface UnreadCount {
  readonly count: number;
  /** Changes whenever the visible unread set changes; the HTTP edge's ETag. */
  readonly tag: string;
}

export interface PreferenceView {
  readonly topic: AlertTopic;
  readonly channel: PersonalChannel;
  readonly enabled: boolean;
  /** `true` when the topic's in-app row is shown whatever the setting (cannot be disabled). */
  readonly mandatory: boolean;
  /** Email cadence (ADR-0011); other channels report `instant`. */
  readonly digestMode: DigestMode;
}

export interface PreferenceChange {
  readonly topic: AlertTopic;
  readonly channel: NotificationChannel;
  readonly enabled: boolean;
  readonly digestMode?: DigestMode | undefined;
}

/** The account's notification settings: per-topic channels and personal timing (ADR-0011). */
export interface PreferencesView {
  readonly preferences: ReadonlyArray<PreferenceView>;
  readonly timeZone: string;
  readonly quietHours: QuietHours;
}

export interface PreferencesPatch {
  readonly preferences?: ReadonlyArray<PreferenceChange> | undefined;
  readonly timeZone?: string | undefined;
  readonly quietHours?: QuietHours | undefined;
}

type Fail = Unavailable;

export class Inbox extends Context.Service<
  Inbox,
  {
    readonly list: (
      user: InboxUser,
      input: InboxListInput,
    ) => Effect.Effect<InboxPage, Invalid | Fail>;
    readonly unreadCount: (
      user: InboxUser,
      workspaceId?: WorkspaceId,
    ) => Effect.Effect<UnreadCount, Fail>;
    readonly markRead: (
      user: InboxUser,
      id: NotificationId,
      workspaceId?: WorkspaceId,
    ) => Effect.Effect<void, NotFound | Fail>;
    readonly markAllRead: (
      user: InboxUser,
      workspaceId?: WorkspaceId,
    ) => Effect.Effect<number, Fail>;
    readonly preferences: (user: InboxUser) => Effect.Effect<PreferencesView, Fail>;
    /**
     * Rejects with `Invalid`: turning off a mandatory in-app topic, a zone `Intl` does not know,
     * or a malformed `HH:MM`.
     */
    readonly setPreferences: (
      user: InboxUser,
      patch: PreferencesPatch,
    ) => Effect.Effect<PreferencesView, Invalid | Fail>;
  }
>()("@kvitbit/core/modules/notifications/inbox") {}

export const INBOX_MAX_LIMIT = 100;

const TOPICS: ReadonlyArray<AlertTopic> = AlertTopic.literals;
/** Personal channels: in-app, email, push, and personal webhooks (ADR-0016). */
export const PERSONAL_CHANNELS: ReadonlyArray<PersonalChannel> = PersonalChannel.literals;
const isPersonalChannel = Schema.is(PersonalChannel);

export const isMandatory = ({
  topic,
  channel,
}: {
  readonly topic: AlertTopic;
  readonly channel: NotificationChannel;
}) => channel === "in_app" && TOPIC_POLICY[topic].mandatoryInApp;

const malformed = (path: ReadonlyArray<string | number>) =>
  Invalid.make({ issues: [{ path: [...path], code: "request.malformed" }] });

/** Cursor: `createdAt~id` of the last row returned (neither contains `~`). */
const encodeCursor = (row: NotificationRecord) => `${row.createdAt}~${row.id}`;

const decodeCursor = (cursor: string | null) => {
  if (cursor === null) return Effect.succeed(null);
  const parts = Str.split(cursor, "~");
  const [createdAt, id] = parts;
  // Both parts reach SQL casts (timestamptz, uuid); reject them here so bad input is 422.
  const valid =
    parts.length === 2 &&
    createdAt !== undefined &&
    Option.isSome(DateTime.make(createdAt)) &&
    Schema.is(NotificationId)(id);
  return valid && createdAt !== undefined && id !== undefined
    ? Effect.succeed<readonly [string, string]>([createdAt, id])
    : Effect.fail(malformed(["cursor"]));
};

const views = (stored: ReadonlyArray<NotificationPreference>): ReadonlyArray<PreferenceView> =>
  EffectArray.flatMap(TOPICS, (topic) =>
    EffectArray.map(PERSONAL_CHANNELS, (channel) => {
      const mandatory = isMandatory({ topic, channel });
      const user = Option.getOrUndefined(
        EffectArray.findFirst(stored, (p) => p.topic === topic && p.channel === channel),
      );
      const { enabled, digestMode } = resolvePreference({
        mandatory,
        channel,
        defaultEnabled: topicDefaultEnabled(topic),
        override: undefined,
        user,
      });
      return { topic, channel, enabled, mandatory, digestMode };
    }),
  );

const settingsView = (
  stored: ReadonlyArray<NotificationPreference>,
  settings: ReadonlyArray<NotificationSettings>,
  userId: UserId,
): PreferencesView => {
  const own = settings[0] ?? defaultSettings(userId);
  return { preferences: views(stored), timeZone: own.timeZone, quietHours: own.quietHours };
};

interface Deps {
  readonly store: CoreStore["Service"];
  readonly repo: NotificationsRepo["Service"];
  readonly settings: NotificationSettingsRepo["Service"];
  readonly timers: NotificationTimers["Service"];
  readonly liveWorkspaces: (
    userId: UserId,
  ) => Effect.Effect<ReadonlyArray<WorkspaceId>, StoreUnavailable>;
}

const validLimit = (limit: number) =>
  Number.isInteger(limit) && limit >= 1 && limit <= INBOX_MAX_LIMIT;

const pageOf = (rows: ReadonlyArray<NotificationRecord>, limit: number): InboxPage => {
  const items = EffectArray.take(rows, limit);
  const last = EffectArray.last(items);
  const more = rows.length > limit;
  return { items, nextCursor: more && Option.isSome(last) ? encodeCursor(last.value) : null };
};

const scopeWorkspaces = (
  live: ReadonlyArray<WorkspaceId>,
  workspaceId: WorkspaceId | undefined,
): ReadonlyArray<WorkspaceId> => {
  if (workspaceId === undefined) return live;
  return live.includes(workspaceId) ? [workspaceId] : [];
};

const listOp = ({ repo, liveWorkspaces }: Deps) =>
  Effect.fn("Inbox.list")(function* (user: InboxUser, input: InboxListInput) {
    if (!validLimit(input.limit)) return yield* malformed(["limit"]);
    const after = yield* decodeCursor(input.cursor);
    const live = yield* liveWorkspaces(user.userId);
    const workspaceIds = scopeWorkspaces(live, input.workspaceId);
    const rows = yield* repo.listInbox({
      userId: user.userId,
      workspaceIds,
      unreadOnly: input.unreadOnly,
      limit: input.limit + 1,
      after,
    });
    return pageOf(rows, input.limit);
  }, orUnavailable);

const unreadCountOp = ({ repo, liveWorkspaces }: Deps) =>
  Effect.fn("Inbox.unreadCount")(function* (user: InboxUser, workspaceId?: WorkspaceId) {
    const live = yield* liveWorkspaces(user.userId);
    const workspaceIds = scopeWorkspaces(live, workspaceId);
    const summary = yield* repo.unreadSummary(user.userId, workspaceIds);
    const scope = EffectArray.join(EffectArray.sort(workspaceIds, Str.Order), ",");
    return { count: summary.count, tag: `${summary.count}~${summary.newest ?? ""}~${scope}` };
  }, orUnavailable);

const visibleTo = (
  row: Option.Option<NotificationRecord>,
  workspaceIds: ReadonlyArray<WorkspaceId>,
): row is Option.Some<NotificationRecord> =>
  Option.isSome(row) &&
  row.value.inAppVisible &&
  row.value.archivedAt === null &&
  workspaceIds.includes(row.value.workspaceId);

const now = Effect.map(DateTime.now, DateTime.formatIso);

const markReadOp = ({ store, repo, liveWorkspaces }: Deps) =>
  Effect.fn("Inbox.markRead")(function* (
    user: InboxUser,
    id: NotificationId,
    workspaceId?: WorkspaceId,
  ) {
    const live = yield* liveWorkspaces(user.userId);
    const workspaceIds = scopeWorkspaces(live, workspaceId);
    const row = yield* repo.findOwnNotification(user.userId, id);
    if (!visibleTo(row, workspaceIds)) return yield* NotFound.make({ entity: "Notification", id });
    if (row.value.readAt !== null) return;
    const at = yield* now;
    yield* store.transaction(repo.markRead({ userId: user.userId, workspaceIds, id, at }));
  }, orUnavailable);

const markAllReadOp = ({ store, repo, liveWorkspaces }: Deps) =>
  Effect.fn("Inbox.markAllRead")(function* (user: InboxUser, workspaceId?: WorkspaceId) {
    const live = yield* liveWorkspaces(user.userId);
    const workspaceIds = scopeWorkspaces(live, workspaceId);
    const at = yield* now;
    return yield* store.transaction(
      repo.markRead({ userId: user.userId, workspaceIds, id: null, at }),
    );
  }, orUnavailable);

const loadView = Effect.fn("Inbox.loadView")(function* ({ repo, settings }: Deps, userId: UserId) {
  const stored = yield* repo.preferencesOfUser(userId);
  const rows = yield* settings.settingsOf([userId]);
  return settingsView(stored, rows, userId);
});

const preferencesOp = (deps: Deps) =>
  Effect.fn("Inbox.preferences")(function* (user: InboxUser) {
    return yield* loadView(deps, user.userId);
  }, orUnavailable);

/** The first rejected change as `[index, field]`, or null. */
export const refusedChange = (
  changes: ReadonlyArray<PreferenceChange>,
): readonly [number, "channel" | "enabled"] | null => {
  for (const [i, c] of changes.entries()) {
    if (!c.enabled && isMandatory({ topic: c.topic, channel: c.channel })) return [i, "enabled"];
  }
  return null;
};

const timingIssue = (patch: PreferencesPatch): ReadonlyArray<string> | null => {
  if (patch.timeZone !== undefined && !isTimeZone(patch.timeZone)) return ["timeZone"];
  const q = patch.quietHours;
  if (q !== undefined && !(isClockTime(q.start) && isClockTime(q.end))) return ["quietHours"];
  return null;
};

const hasTiming = (patch: PreferencesPatch) =>
  patch.timeZone !== undefined || patch.quietHours !== undefined;

/** The path of the first problem in `patch` (empty, refused change, bad timing), or null. */
const patchIssue = (patch: PreferencesPatch): ReadonlyArray<string | number> | null => {
  const changes = patch.preferences ?? [];
  if (changes.length === 0 && !hasTiming(patch)) return [];
  const refused = refusedChange(changes);
  return refused === null ? timingIssue(patch) : ["preferences", ...refused];
};

const previousMode = (stored: ReadonlyArray<NotificationPreference>, c: PersonalChange) =>
  Option.getOrUndefined(
    EffectArray.findFirst(stored, (p) => p.topic === c.topic && p.channel === c.channel),
  )?.digestMode;

interface PersonalChange {
  readonly topic: AlertTopic;
  readonly channel: PersonalChannel;
  readonly enabled: boolean;
  readonly digestMode?: DigestMode | undefined;
}

const toPersonalChanges = (
  changes: ReadonlyArray<PreferenceChange>,
): ReadonlyArray<PersonalChange> =>
  EffectArray.filterMap(changes, (c) =>
    isPersonalChannel(c.channel) ? Result.succeed({ ...c, channel: c.channel }) : Result.failVoid,
  );

const setPreferencesOp = (deps: Deps) =>
  Effect.fn("Inbox.setPreferences")(function* (user: InboxUser, patch: PreferencesPatch) {
    const { store, repo, settings } = deps;
    const issue = patchIssue(patch);
    if (issue !== null) return yield* malformed(issue);
    const changes = toPersonalChanges(patch.preferences ?? []);
    const stored = yield* repo.preferencesOfUser(user.userId);
    const save = (c: PersonalChange) =>
      repo.setPreference({
        userId: user.userId,
        topic: c.topic,
        channel: c.channel,
        enabled: c.enabled,
        digestMode: storedDigestMode({
          channel: c.channel,
          requested: c.digestMode,
          previous: previousMode(stored, c),
        }),
      });
    const restarted = EffectArray.filterMap(changes, (c) => {
      const kind = switchedDigest({ ...c, previous: previousMode(stored, c) });
      return kind === null ? Result.failVoid : Result.succeed(kind);
    });
    const fresh = yield* firstDigestKinds(user.userId, restarted).pipe(
      Effect.provideService(NotificationSettingsRepo, settings),
      Effect.provideService(NotificationsRepo, repo),
    );
    const at = yield* now;
    yield* store.transaction(
      Effect.gen(function* () {
        yield* Effect.forEach(changes, save, { discard: true, concurrency: 1 });
        yield* saveDigestTiming(deps)(user.userId, patch, fresh, at);
      }),
    );
    return yield* loadView(deps, user.userId);
  }, orUnavailable);

/** Restarts switched digests, saves timing and re-arms digest wakes; inside the transaction. */
const saveDigestTiming = (deps: Deps) =>
  Effect.fn("Inbox.saveDigestTiming")(
    function* (
      userId: UserId,
      patch: PreferencesPatch,
      fresh: ReadonlyArray<DigestKind>,
      at: string,
    ) {
      yield* restartDigests(userId, fresh, at);
      const timed = hasTiming(patch);
      if (timed)
        yield* deps.settings.saveTiming(userId, {
          timeZone: patch.timeZone,
          quietHours: patch.quietHours,
        });
      // Any change (a new kind, re-enabled topic, new timing) re-arms from the saved state; a wake
      // already armed for the same slot dedupes by key.
      yield* armDigests(userId, at);
    },
    Effect.provideService(CoreStore, deps.store),
    Effect.provideService(NotificationsRepo, deps.repo),
    Effect.provideService(NotificationSettingsRepo, deps.settings),
    Effect.provideService(NotificationTimers, deps.timers),
  );

const liveIds = (
  rows: ReadonlyArray<{ readonly workspaceId: WorkspaceId; readonly removedAt: string | null }>,
) =>
  EffectArray.filterMap(rows, (m) =>
    m.removedAt === null ? Result.succeed(m.workspaceId) : Result.failVoid,
  );

export const InboxLive: Layer.Layer<
  Inbox,
  never,
  CoreStore | NotificationsRepo | NotificationSettingsRepo | NotificationTimers | WorkspacesRepo
> = Layer.effect(
  Inbox,
  Effect.gen(function* () {
    const workspaces = yield* WorkspacesRepo;
    const deps: Deps = {
      store: yield* CoreStore,
      repo: yield* NotificationsRepo,
      settings: yield* NotificationSettingsRepo,
      timers: yield* NotificationTimers,
      liveWorkspaces: (userId) => Effect.map(workspaces.listMembershipsOfUser(userId), liveIds),
    };
    return Inbox.of({
      list: listOp(deps),
      unreadCount: unreadCountOp(deps),
      markRead: markReadOp(deps),
      markAllRead: markAllReadOp(deps),
      preferences: preferencesOp(deps),
      setPreferences: setPreferencesOp(deps),
    });
  }),
);
