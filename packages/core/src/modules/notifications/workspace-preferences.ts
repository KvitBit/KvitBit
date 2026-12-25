/**
 * `WorkspaceAlertPreferences` (ADR-0011): a member's own per-Workspace overrides of topic and
 * channel preferences. Resolution: mandatory rule, then the override, then the user
 * preference, then the topic default. Personal, so no AuditEntry.
 */
import {
  AlertTopic,
  type Caller,
  type DigestMode,
  Forbidden,
  Invalid,
  type NotificationChannel,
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
import { orUnavailable } from "../../shared/errors";
import { CoreStore } from "../../store/CoreStore";
import { WorkspacesRepo } from "../workspaces/repo";
import { armDigests } from "./digests";
import { isMandatory, PERSONAL_CHANNELS, refusedChange } from "./inbox";
import { NotificationsRepo } from "./repo";
import { resolvePreference, storedDigestMode } from "./settings";
import {
  firstDigestKinds,
  NotificationSettingsRepo,
  restartDigests,
  switchedDigest,
  type WorkspacePreferenceRecord,
} from "./settings-repo";
import type { NotificationTimers } from "./timers";

export interface WorkspacePreferenceView {
  readonly topic: AlertTopic;
  readonly channel: PersonalChannel;
  readonly enabled: boolean;
  readonly digestMode: DigestMode;
  readonly mandatory: boolean;
  /** No override stored; the values shown are the effective personal ones. */
  readonly inherited: boolean;
}

export type WorkspacePreferenceChange =
  | {
      readonly topic: AlertTopic;
      readonly channel: NotificationChannel;
      /** `true` drops the override. */
      readonly inherit: true;
    }
  | {
      readonly topic: AlertTopic;
      readonly channel: NotificationChannel;
      readonly enabled: boolean;
      readonly digestMode?: DigestMode | undefined;
      readonly inherit?: false | undefined;
    };

export class WorkspaceAlertPreferences extends Context.Service<
  WorkspaceAlertPreferences,
  {
    readonly get: (
      caller: Caller,
    ) => Effect.Effect<ReadonlyArray<WorkspacePreferenceView>, Unavailable | Forbidden>;
    readonly set: (
      caller: Caller,
      changes: ReadonlyArray<WorkspacePreferenceChange>,
    ) => Effect.Effect<ReadonlyArray<WorkspacePreferenceView>, Invalid | Unavailable | Forbidden>;
  }
>()("@kvitbit/core/modules/notifications/workspace-preferences/WorkspaceAlertPreferences") {}

/** The live Member behind `caller`; anyone else (Account, System, a removed Member) is Forbidden. */
const memberOf = Effect.fn("memberOf")(function* (caller: Caller) {
  if (caller._tag !== "Member") return yield* Forbidden.make({ action: "workspace.read" });
  const membership = yield* (yield* WorkspacesRepo).findMembership(
    caller.workspaceId,
    caller.userId,
  );
  if (Option.isNone(membership)) return yield* Forbidden.make({ action: "workspace.read" });
  return { userId: caller.userId, workspaceId: caller.workspaceId };
});

const viewsOf = Effect.fn("WorkspaceAlertPreferences.views")(function* (member: {
  readonly userId: UserId;
  readonly workspaceId: WorkspaceId;
}) {
  const notificationsRepo = yield* NotificationsRepo;
  const settingsRepo = yield* NotificationSettingsRepo;
  const user = yield* notificationsRepo.preferencesOfUser(member.userId);
  const overrides = yield* settingsRepo.overrides(member.workspaceId, [member.userId]);
  return EffectArray.flatMap(AlertTopic.literals, (topic) =>
    EffectArray.map(PERSONAL_CHANNELS, (channel): WorkspacePreferenceView => {
      const mandatory = isMandatory({ topic, channel });
      const match = (p: { readonly topic: string; readonly channel: PersonalChannel }) =>
        p.topic === topic && p.channel === channel;
      const override = Option.getOrUndefined(EffectArray.findFirst(overrides, match));
      const resolved = resolvePreference({
        mandatory,
        channel,
        defaultEnabled: topicDefaultEnabled(topic),
        override,
        user: Option.getOrUndefined(EffectArray.findFirst(user, match)),
      });
      return { topic, channel, ...resolved, mandatory, inherited: override === undefined };
    }),
  );
});

const isPersonalChannel = Schema.is(PersonalChannel);

type PersonalWorkspaceChange =
  | {
      readonly topic: AlertTopic;
      readonly channel: PersonalChannel;
      readonly inherit: true;
    }
  | {
      readonly topic: AlertTopic;
      readonly channel: PersonalChannel;
      readonly enabled: boolean;
      readonly digestMode?: DigestMode | undefined;
      readonly inherit?: false | undefined;
    };

const toPersonalWorkspaceChanges = (
  changes: ReadonlyArray<WorkspacePreferenceChange>,
): ReadonlyArray<PersonalWorkspaceChange> =>
  EffectArray.filterMap(changes, (c) =>
    isPersonalChannel(c.channel) ? Result.succeed({ ...c, channel: c.channel }) : Result.failVoid,
  );

const saveChange = Effect.fn("WorkspaceAlertPreferences.save")(function* (
  member: { readonly userId: UserId; readonly workspaceId: WorkspaceId },
  existing: ReadonlyArray<WorkspacePreferenceRecord>,
  c: PersonalWorkspaceChange,
) {
  const repo = yield* NotificationSettingsRepo;
  const key = { ...member, topic: c.topic, channel: c.channel };
  if (c.inherit === true) return yield* repo.removeOverride(key);
  const previous = Option.getOrUndefined(
    EffectArray.findFirst(existing, (p) => p.topic === c.topic && p.channel === c.channel),
  );
  yield* repo.setOverride({
    ...key,
    enabled: c.enabled,
    digestMode: storedDigestMode({
      channel: c.channel,
      requested: c.digestMode,
      previous: previous?.digestMode,
    }),
  });
});

/** Digest kinds these changes switch an email topic into (before saving). */
const switchedKinds = (
  existing: ReadonlyArray<WorkspacePreferenceRecord>,
  changes: ReadonlyArray<PersonalWorkspaceChange>,
) =>
  EffectArray.flatMap(changes, (c) => {
    if (c.inherit === true) return [];
    const previous = Option.getOrUndefined(
      EffectArray.findFirst(existing, (p) => p.topic === c.topic && p.channel === c.channel),
    );
    const kind = switchedDigest({ ...c, previous: previous?.digestMode });
    return kind === null ? [] : [kind];
  });

/** `WorkspaceAlertPreferences` over the stored overrides; no AuditEntry (personal, ADR-0011). */
export const WorkspaceAlertPreferencesLive: Layer.Layer<
  WorkspaceAlertPreferences,
  never,
  CoreStore | NotificationsRepo | NotificationSettingsRepo | NotificationTimers | WorkspacesRepo
> = Layer.effect(
  WorkspaceAlertPreferences,
  Effect.gen(function* () {
    const context = yield* Effect.context<
      CoreStore | NotificationsRepo | NotificationSettingsRepo | NotificationTimers | WorkspacesRepo
    >();
    const get = Effect.fn("WorkspaceAlertPreferences.get")(function* (caller: Caller) {
      const member = yield* memberOf(caller);
      return yield* viewsOf(member);
    }, orUnavailable);
    const set = Effect.fn("WorkspaceAlertPreferences.set")(function* (
      caller: Caller,
      changes: ReadonlyArray<WorkspacePreferenceChange>,
    ) {
      const member = yield* memberOf(caller);
      // Dropping an override stores nothing, so a mandatory topic may be inherited.
      const checked = EffectArray.map(changes, (c) =>
        c.inherit === true ? { topic: c.topic, channel: c.channel, enabled: true } : c,
      );
      const refused = refusedChange(checked);
      if (refused !== null) {
        return yield* Invalid.make({
          issues: [{ path: ["preferences", ...refused], code: "request.malformed" }],
        });
      }
      const personalChanges = toPersonalWorkspaceChanges(changes);
      const settingsRepo = yield* NotificationSettingsRepo;
      const store = yield* CoreStore;
      const existing = yield* settingsRepo.overrides(member.workspaceId, [member.userId]);
      // Only a user's first topic in a digest mode restarts its clock (see firstDigestKinds).
      const fresh = yield* firstDigestKinds(
        member.userId,
        switchedKinds(existing, personalChanges),
      );
      const clock = yield* DateTime.now;
      const at = DateTime.formatIso(clock);
      yield* store.transaction(
        Effect.gen(function* () {
          yield* Effect.forEach(personalChanges, (c) => saveChange(member, existing, c), {
            discard: true,
            concurrency: 1,
          });
          yield* restartDigests(member.userId, fresh, at);
          // Re-arm from the saved state: a dropped override can bring a digest kind back.
          yield* armDigests(member.userId, at);
        }),
      );
      return yield* viewsOf(member);
    }, orUnavailable);
    return WorkspaceAlertPreferences.of({
      get: Effect.fn("WorkspaceAlertPreferences.get")((caller: Caller) =>
        Effect.provideContext(get(caller), context),
      ),
      set: Effect.fn("WorkspaceAlertPreferences.set")(
        (caller: Caller, changes: ReadonlyArray<WorkspacePreferenceChange>) =>
          Effect.provideContext(set(caller, changes), context),
      ),
    });
  }),
);
