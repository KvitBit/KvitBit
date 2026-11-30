/**
 * `Inbox` (ADR-0009 phase 1): the signed-in user's in-app notifications and user-level
 * preferences. Rows are shown only for Workspaces where the user is still a live Member
 * (`removedAt === null`); a removed Member keeps rows until the 90-day purge but never sees them.
 */
import {
  AlertTopic,
  Invalid,
  NotFound,
  NotificationChannel,
  NotificationId,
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
import type { NotificationRecord } from "./record";
import { type NotificationPreference, NotificationsRepo } from "./repo";
import { TOPIC_POLICY } from "./topics";

export interface InboxUser {
  readonly userId: UserId;
}

export interface InboxListInput {
  readonly unreadOnly: boolean;
  readonly limit: number;
  readonly cursor: string | null;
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
  readonly channel: NotificationChannel;
  readonly enabled: boolean;
  /** `true` when the topic's in-app row is shown whatever the setting (cannot be disabled). */
  readonly mandatory: boolean;
}

export interface PreferenceChange {
  readonly topic: AlertTopic;
  readonly channel: NotificationChannel;
  readonly enabled: boolean;
}

type Fail = Unavailable;

export class Inbox extends Context.Service<
  Inbox,
  {
    readonly list: (
      user: InboxUser,
      input: InboxListInput,
    ) => Effect.Effect<InboxPage, Invalid | Fail>;
    readonly unreadCount: (user: InboxUser) => Effect.Effect<UnreadCount, Fail>;
    readonly markRead: (
      user: InboxUser,
      id: NotificationId,
    ) => Effect.Effect<void, NotFound | Fail>;
    readonly markAllRead: (user: InboxUser) => Effect.Effect<number, Fail>;
    readonly preferences: (user: InboxUser) => Effect.Effect<ReadonlyArray<PreferenceView>, Fail>;
    /** Rejects turning off a mandatory in-app topic with `Invalid`. */
    readonly setPreferences: (
      user: InboxUser,
      changes: ReadonlyArray<PreferenceChange>,
    ) => Effect.Effect<ReadonlyArray<PreferenceView>, Invalid | Fail>;
  }
>()("@kvitbit/core/modules/notifications/inbox") {}

export const INBOX_MAX_LIMIT = 100;

const TOPICS: ReadonlyArray<AlertTopic> = AlertTopic.literals;
const CHANNELS = NotificationChannel.literals;

const isMandatory = (topic: AlertTopic, channel: NotificationChannel) =>
  channel === "in_app" && TOPIC_POLICY[topic].mandatoryInApp;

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
    EffectArray.map(CHANNELS, (channel) => {
      const mandatory = isMandatory(topic, channel);
      const row = EffectArray.findFirst(stored, (p) => p.topic === topic && p.channel === channel);
      const enabled =
        mandatory || Option.match(row, { onNone: () => true, onSome: (p) => p.enabled });
      return { topic, channel, enabled, mandatory };
    }),
  );

interface Deps {
  readonly store: CoreStore["Service"];
  readonly repo: NotificationsRepo["Service"];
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

const listOp = ({ repo, liveWorkspaces }: Deps) =>
  Effect.fn("Inbox.list")(function* (user: InboxUser, input: InboxListInput) {
    if (!validLimit(input.limit)) return yield* malformed(["limit"]);
    const after = yield* decodeCursor(input.cursor);
    const workspaceIds = yield* liveWorkspaces(user.userId);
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
  Effect.fn("Inbox.unreadCount")(function* (user: InboxUser) {
    const workspaceIds = yield* liveWorkspaces(user.userId);
    const summary = yield* repo.unreadSummary(user.userId, workspaceIds);
    const scope = EffectArray.join(EffectArray.sort(workspaceIds, Str.Order), ",");
    return { count: summary.count, tag: `${summary.count}~${summary.newest ?? ""}~${scope}` };
  }, orUnavailable);

const visibleTo = (
  row: Option.Option<NotificationRecord>,
  workspaceIds: ReadonlyArray<WorkspaceId>,
): row is Option.Some<NotificationRecord> =>
  Option.isSome(row) && workspaceIds.includes(row.value.workspaceId);

const now = Effect.map(DateTime.now, DateTime.formatIso);

const markReadOp = ({ store, repo, liveWorkspaces }: Deps) =>
  Effect.fn("Inbox.markRead")(function* (user: InboxUser, id: NotificationId) {
    const workspaceIds = yield* liveWorkspaces(user.userId);
    const row = yield* repo.findOwnNotification(user.userId, id);
    if (!visibleTo(row, workspaceIds)) return yield* NotFound.make({ entity: "Workspace", id });
    if (row.value.readAt !== null) return;
    const at = yield* now;
    yield* store.transaction(repo.markRead({ userId: user.userId, workspaceIds, id, at }));
  }, orUnavailable);

const markAllReadOp = ({ store, repo, liveWorkspaces }: Deps) =>
  Effect.fn("Inbox.markAllRead")(function* (user: InboxUser) {
    const workspaceIds = yield* liveWorkspaces(user.userId);
    const at = yield* now;
    return yield* store.transaction(
      repo.markRead({ userId: user.userId, workspaceIds, id: null, at }),
    );
  }, orUnavailable);

const preferencesOp = ({ repo }: Deps) =>
  Effect.fn("Inbox.preferences")(function* (user: InboxUser) {
    const stored = yield* repo.preferencesOfUser(user.userId);
    return views(stored);
  }, orUnavailable);

const refusesMandatory = (c: PreferenceChange) => !c.enabled && isMandatory(c.topic, c.channel);

const setPreferencesOp = ({ store, repo }: Deps) =>
  Effect.fn("Inbox.setPreferences")(function* (
    user: InboxUser,
    changes: ReadonlyArray<PreferenceChange>,
  ) {
    const refused = EffectArray.findFirstIndex(changes, refusesMandatory);
    if (Option.isSome(refused)) return yield* malformed(["preferences", refused.value, "enabled"]);
    const save = (c: PreferenceChange) => repo.setPreference({ userId: user.userId, ...c });
    yield* store.transaction(Effect.forEach(changes, save, { discard: true, concurrency: 1 }));
    const stored = yield* repo.preferencesOfUser(user.userId);
    return views(stored);
  }, orUnavailable);

const liveIds = (
  rows: ReadonlyArray<{ readonly workspaceId: WorkspaceId; readonly removedAt: string | null }>,
) =>
  EffectArray.filterMap(rows, (m) =>
    m.removedAt === null ? Result.succeed(m.workspaceId) : Result.failVoid,
  );

export const InboxLive: Layer.Layer<Inbox, never, CoreStore | NotificationsRepo | WorkspacesRepo> =
  Layer.effect(
    Inbox,
    Effect.gen(function* () {
      const workspaces = yield* WorkspacesRepo;
      const deps: Deps = {
        store: yield* CoreStore,
        repo: yield* NotificationsRepo,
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
