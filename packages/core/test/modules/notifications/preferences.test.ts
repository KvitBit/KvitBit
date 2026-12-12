import { expect, test } from "bun:test";
import { Forbidden, Unavailable } from "@kvitbit/domain/contract";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as TestClock from "effect/testing/TestClock";
import {
  Inbox,
  InboxLive,
  WorkspaceAlertPreferences,
  WorkspaceAlertPreferencesLive,
} from "../../../src/modules/notifications";
import { NotificationsRepo } from "../../../src/modules/notifications/repo";
import { NotificationSettingsRepo } from "../../../src/modules/notifications/settings-repo";
import { WorkspacesRepo } from "../../../src/modules/workspaces/repo";
import { StoreUnavailable } from "../../../src/store/CoreStore";
import { accountOf, scenario, seed } from "../workspaces/harness";

const daily = {
  topic: "workspace.api_key_created",
  channel: "email",
  enabled: true,
  digestMode: "daily",
} as const;
const weekly = { ...daily, topic: "member.joined", digestMode: "weekly" } as const;
const services = (
  patch: {
    notifications?: Partial<NotificationsRepo["Service"]>;
    settings?: Partial<NotificationSettingsRepo["Service"]>;
    workspaces?: Partial<WorkspacesRepo["Service"]>;
  } = {},
) =>
  Effect.gen(function* () {
    const notifications = yield* NotificationsRepo;
    const settings = yield* NotificationSettingsRepo;
    const workspaces = yield* WorkspacesRepo;
    return yield* Effect.gen(function* () {
      return { inbox: yield* Inbox, prefs: yield* WorkspaceAlertPreferences };
    }).pipe(
      Effect.provide(Layer.merge(InboxLive, WorkspaceAlertPreferencesLive).pipe(Layer.fresh)),
      Effect.provideService(NotificationsRepo, { ...notifications, ...patch.notifications }),
      Effect.provideService(NotificationSettingsRepo, { ...settings, ...patch.settings }),
      Effect.provideService(WorkspacesRepo, { ...workspaces, ...patch.workspaces }),
    );
  });

test("toggling email without a cadence preserves the saved mode for that topic", () =>
  scenario(
    Effect.gen(function* () {
      const { admin } = yield* seed();
      const { inbox } = yield* services();
      yield* inbox.setPreferences(admin, { preferences: [weekly, daily] });
      const result = yield* inbox.setPreferences(admin, {
        preferences: [{ topic: daily.topic, channel: "email", enabled: false }],
      });
      expect(result.preferences).toContainEqual({ ...daily, enabled: false, mandatory: false });
      expect(result.preferences).toContainEqual({ ...weekly, mandatory: false });
    }),
  ));

test("workspace overrides start only their own digest clocks and stay scoped to the member and topic", () =>
  scenario(
    Effect.gen(function* () {
      const { admin, member, workspaceId } = yield* seed();
      const { prefs } = yield* services();
      const settings = yield* NotificationSettingsRepo;
      const at = "2026-12-01T10:00:00.000Z";
      yield* TestClock.setTime(Date.parse(at));
      yield* prefs.set(admin, [daily]);
      yield* prefs.set(member, [weekly]);
      const [adminTiming] = yield* settings.settingsOf([admin.userId]);
      const [memberTiming] = yield* settings.settingsOf([member.userId]);
      expect(adminTiming).toMatchObject({ lastDailyDigestAt: at, lastWeeklyDigestAt: null });
      expect(memberTiming).toMatchObject({ lastDailyDigestAt: null, lastWeeklyDigestAt: at });
      const dailyUsers = yield* settings.digestUsers("daily");
      const weeklyUsers = yield* settings.digestUsers("weekly");
      expect(dailyUsers).toEqual([admin.userId]);
      expect(weeklyUsers).toEqual([member.userId]);
      const adminView = yield* prefs.get(admin);
      expect(adminView).toContainEqual({ ...daily, inherited: false, mandatory: false });
      expect(adminView).toContainEqual(
        expect.objectContaining({ topic: weekly.topic, channel: "email", inherited: true }),
      );
      const overrides = yield* settings.overrides(workspaceId, [admin.userId], weekly.topic);
      expect(overrides).toEqual([]);
    }),
  ));

test("an account without a workspace cannot save overrides", () =>
  scenario(
    Effect.gen(function* () {
      const { admin } = yield* seed();
      const { prefs } = yield* services();
      const error = yield* Effect.flip(prefs.set(accountOf(admin.userId), [daily]));
      expect(error).toEqual(Forbidden.make({ action: "workspace.read" }));
    }),
  ));

const down = () => Effect.fail(StoreUnavailable.make({}));
const unavailable = Unavailable.make({ dependency: "database" });

test("failed preference reads cannot return default personal or inherited workspace values", () =>
  scenario(
    Effect.gen(function* () {
      const { admin } = yield* seed();
      const { inbox, prefs } = yield* services({ notifications: { preferencesOfUser: down } });
      const personal = yield* Effect.flip(inbox.preferences(admin));
      const workspace = yield* Effect.flip(prefs.get(admin));
      expect(personal).toEqual(unavailable);
      expect(workspace).toEqual(unavailable);
    }),
  ));

test("membership outages block reading and saving workspace preferences", () =>
  scenario(
    Effect.gen(function* () {
      const { admin } = yield* seed();
      const { prefs } = yield* services({ workspaces: { findMembership: down } });
      const read = yield* Effect.flip(prefs.get(admin));
      const write = yield* Effect.flip(prefs.set(admin, [daily]));
      expect(read).toEqual(unavailable);
      expect(write).toEqual(unavailable);
    }),
  ));

test("personal and workspace saves report failed writes", () =>
  scenario(
    Effect.gen(function* () {
      const { admin } = yield* seed();
      const { inbox, prefs } = yield* services({
        notifications: { setPreference: down },
        settings: { setOverride: down },
      });
      const personal = yield* Effect.flip(inbox.setPreferences(admin, { preferences: [daily] }));
      const workspace = yield* Effect.flip(prefs.set(admin, [weekly]));
      expect(personal).toEqual(unavailable);
      expect(workspace).toEqual(unavailable);
    }),
  ));

test("failure to claim a newly enabled digest fails the preference update", () =>
  scenario(
    Effect.gen(function* () {
      const { admin } = yield* seed();
      const { inbox } = yield* services({ settings: { claimDigest: down } });
      const error = yield* Effect.flip(inbox.setPreferences(admin, { preferences: [daily] }));
      expect(error).toEqual(unavailable);
    }),
  ));

test("a failed check for existing digest overrides stops the update before the first write", () =>
  scenario(
    Effect.gen(function* () {
      const { admin } = yield* seed();
      const repo = yield* NotificationsRepo;
      const settings = yield* NotificationSettingsRepo;
      let offline = true;
      const { inbox } = yield* services({
        settings: {
          overridesOfUser: (id) => {
            if (!offline) return settings.overridesOfUser(id);
            offline = false;
            return down();
          },
        },
      });
      const error = yield* Effect.flip(inbox.setPreferences(admin, { preferences: [daily] }));
      expect(error).toEqual(unavailable);
      const stored = yield* repo.preferencesOfUser(admin.userId);
      expect(stored).toEqual([]);
    }),
  ));
