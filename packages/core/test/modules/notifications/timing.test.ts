import { describe, expect, test } from "bun:test";
import type { AccessEvent, Caller } from "@kvitbit/domain/contract";
import { NotFound } from "@kvitbit/domain/contract";
import {
  EmailNotAccepted,
  EmailOutcomeUnknown,
  EmailRejected,
  EmailSender,
} from "@kvitbit/domain/ports";
import * as EffectArray from "effect/Array";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as TestClock from "effect/testing/TestClock";
import {
  Alerts,
  AlertsLive,
  Inbox,
  InboxLive,
  WorkspaceAlertPreferences,
  WorkspaceAlertPreferencesLive,
} from "../../../src/modules/notifications";
import { armDigests, runDigestWake, sendDigests } from "../../../src/modules/notifications/digests";
import type { NotificationDeliveryRecord } from "../../../src/modules/notifications/record";
import { NotificationsRepo } from "../../../src/modules/notifications/repo";
import { NotificationSettingsRepo } from "../../../src/modules/notifications/settings-repo";
import * as steps from "../../../src/modules/notifications/steps";
import { WorkspacesRepo } from "../../../src/modules/workspaces/repo";
import { CoreStore, StoreUnavailable } from "../../../src/store/CoreStore";
import { StartedAlertJobs, StartedNotificationTimers } from "../../../src/testing";
import { CaptureEmailSender } from "../../../src/testing/ports";
import type { Env } from "../workspaces/harness";
import {
  accountOf,
  as,
  failure,
  join,
  OUTSIDER,
  SECOND_ADMIN,
  scenario,
  seed,
  W,
} from "../workspaces/harness";
import { type PushServices, withPush } from "./push-fakes";

const services = Layer.mergeAll(InboxLive, WorkspaceAlertPreferencesLive);
type Services = Inbox | WorkspaceAlertPreferences;

const run = <A, E>(effect: Effect.Effect<A, E, Env | PushServices | Services>) =>
  scenario(effect.pipe(Effect.provide(services), withPush()));

const apiKey: AccessEvent = {
  action: "apiKey.create",
  subject: { entity: "ApiKey", id: "key-1", name: "CI key" },
};

// Tue 2026-12-01 23:30 Prague (CET)
const NIGHT = Date.parse("2026-12-01T22:30:00.000Z");
const MORNING = "2026-12-02T06:00:00.000Z";

const started = Effect.flatMap(StartedAlertJobs, Ref.get);
const clearStarted = Effect.flatMap(StartedAlertJobs, (ref) => Ref.set(ref, []));
const sentEmails = Effect.flatMap(CaptureEmailSender, (c) => Ref.get(c.sent));
const timers = Effect.flatMap(StartedNotificationTimers, Ref.get);
const clearTimers = Effect.flatMap(StartedNotificationTimers, (ref) => Ref.set(ref, []));

/** Fans out every started event; returns the deliveries of those events. */
const fanoutAll = Effect.gen(function* () {
  const jobs = yield* started;
  yield* clearStarted;
  const repo = yield* NotificationsRepo;
  const rows: Array<NotificationDeliveryRecord> = [];
  for (const job of jobs) {
    if (job._tag !== "Fanout") continue;
    yield* steps.fanout(job.workspaceId, job.id);
    rows.push(...(yield* repo.deliveriesOfEvent(job.workspaceId, job.id)));
  }
  return rows;
});

const quietFor = (userId: Parameters<NotificationSettingsRepo["Service"]["saveTiming"]>[0]) =>
  Effect.flatMap(NotificationSettingsRepo, (r) =>
    r.saveTiming(userId, { quietHours: { enabled: true, start: "22:00", end: "07:00" } }),
  );

const setup = Effect.gen(function* () {
  yield* TestClock.setTime(NIGHT);
  const s = yield* seed();
  yield* fanoutAll; // member.joined from seeding
  yield* clearStarted;
  return s;
});

const emailOf = (r: { readonly target: { readonly _tag: string; readonly address?: string } }) =>
  r.target._tag === "Email" ? (r.target.address ?? null) : null;

const raiseApiKey = (caller: Caller & { readonly _tag: "Member" }) =>
  Effect.flatMap(W, (ws) => as(caller)(ws.recordAccessEvent(caller, apiKey)));

describe("quiet hours (ADR-0011)", () => {
  test("a non-critical email inside the window is deferred and not started; others queue", async () => {
    await run(
      Effect.gen(function* () {
        const s = yield* setup;
        yield* quietFor(s.admin.userId);
        yield* raiseApiKey(s.admin);
        const rows = yield* fanoutAll;
        const admin = Option.getOrUndefined(
          EffectArray.findFirst(rows, (r) => emailOf(r) === "admin@example.cz"),
        );
        const owner = Option.getOrUndefined(
          EffectArray.findFirst(rows, (r) => emailOf(r) === "owner@example.cz"),
        );
        expect(admin?.status).toBe("deferred");
        expect(admin?.deliverAfter).toBe(MORNING);
        expect(owner?.status).toBe("queued");
        const startedJobs = yield* started;
        const dispatched = EffectArray.filter(startedJobs, (j) => j._tag === "Dispatch");
        expect(EffectArray.map(dispatched, (j) => j.id)).toEqual(
          owner === undefined ? [] : [owner.id],
        );
        // A stray dispatch of the deferred row does not send it early.
        if (admin === undefined) return yield* Effect.die("no admin row");
        const stray = yield* steps.deliver(admin.workspaceId, admin.id);
        expect(stray).toBe("deferred");
        // OutboxReconcile never picks up a deferred row, however old.
        yield* TestClock.adjust("6 hours");
        yield* clearStarted;
        const stale = yield* steps.reconcileStaleAlerts(60 * 1000);
        expect(EffectArray.map(stale.deliveries, (d) => d.id)).not.toContain(admin.id);
      }),
    );
  });

  test("release queues due rows and starts their dispatch once", async () => {
    await run(
      Effect.gen(function* () {
        const s = yield* setup;
        yield* quietFor(s.admin.userId);
        yield* raiseApiKey(s.admin);
        const rows = yield* fanoutAll;
        const admin = Option.getOrUndefined(
          EffectArray.findFirst(rows, (r) => emailOf(r) === "admin@example.cz"),
        );
        if (admin === undefined) return yield* Effect.die("no admin row");
        yield* clearStarted;
        const early = yield* steps.releaseDeferred();
        expect(early).toEqual([]);
        yield* TestClock.setTime(Date.parse(MORNING));
        const released = yield* steps.releaseDeferred();
        expect(EffectArray.map(released, (r) => r.id)).toEqual([admin.id]);
        const startedJobs = yield* started;
        expect(EffectArray.map(startedJobs, (j) => j.id)).toEqual([admin.id]);
        const again = yield* steps.releaseDeferred();
        expect(again).toEqual([]);
        const sent = yield* steps.deliver(admin.workspaceId, admin.id);
        expect(sent).toBe("sent");
      }),
    );
  });
});

describe("exact-time notification wakes (ADR-0011)", () => {
  test("a deferral requests one release wake at deliver_after, which releases the row", async () => {
    await run(
      Effect.gen(function* () {
        const s = yield* setup;
        yield* quietFor(s.admin.userId);
        yield* clearTimers;
        yield* raiseApiKey(s.admin);
        const all = yield* started;
        const events = EffectArray.filter(all, (j) => j._tag === "Fanout");
        const rows = yield* fanoutAll;
        const admin = Option.getOrUndefined(
          EffectArray.findFirst(rows, (r) => emailOf(r) === "admin@example.cz"),
        );
        if (admin === undefined) return yield* Effect.die("no admin row");
        const got1 = yield* timers;
        expect(got1).toEqual([{ _tag: "Release", deliverAfter: MORNING }]);
        // A fan-out retried after `fanned_out` requests the wake again (a lost start recovers).
        for (const job of events) yield* steps.fanout(job.workspaceId, job.id);
        const got2 = yield* timers;
        expect(got2).toEqual([
          { _tag: "Release", deliverAfter: MORNING },
          { _tag: "Release", deliverAfter: MORNING },
        ]);
        // The wake passes its own instant, so a clock a second behind still releases the row.
        yield* clearStarted;
        yield* TestClock.setTime(Date.parse(MORNING) - 1000);
        const got3 = yield* steps.releaseDeferred();
        expect(got3).toEqual([]);
        const released = yield* steps.releaseDeferred(MORNING);
        expect(EffectArray.map(released, (r) => r.id)).toEqual([admin.id]);
        const got4 = yield* started;
        expect(EffectArray.map(got4, (j) => j.id)).toEqual([admin.id]);
      }),
    );
  });

  test("a switch into daily arms the next 08:00 wake; the wake sends once and arms the next", async () => {
    await run(
      Effect.gen(function* () {
        const s = yield* setup;
        const inbox = yield* Inbox;
        yield* clearTimers;
        yield* inbox.setPreferences(s.admin, {
          preferences: [
            {
              topic: "workspace.api_key_created",
              channel: "email",
              enabled: true,
              digestMode: "daily",
            },
          ],
        });
        const user = s.admin.userId;
        const slot = "2026-12-02T07:00:00.000Z";
        const got5 = yield* timers;
        expect(got5).toEqual([{ _tag: "Digest", userId: user, kind: "daily", slot }]);
        yield* TestClock.adjust("1 minute");
        yield* raiseApiKey(s.admin);
        yield* fanoutAll;
        const before = (yield* sentEmails).length;
        yield* clearTimers;
        // The wake fires a second early: it still belongs to its slot.
        yield* TestClock.setTime(Date.parse(slot) - 1000);
        const first = yield* runDigestWake({ userId: user, kind: "daily", slot });
        const next = {
          _tag: "Digest",
          userId: user,
          kind: "daily",
          slot: "2026-12-03T07:00:00.000Z",
        } as const;
        expect(first).toBe("sent");
        const got6 = yield* sentEmails;
        expect(got6.length).toBe(before + 1);
        const got7 = yield* timers;
        expect(got7).toEqual([next]);
        // A replayed wake for the same slot sends nothing more.
        yield* TestClock.setTime(Date.parse(slot) + 60_000);
        const got8 = yield* runDigestWake({ userId: user, kind: "daily", slot });
        expect(got8).toBe("skipped");
        // A wake for a slot that is not the user's current one is a no-op that re-arms.
        yield* clearTimers;
        const stale = yield* runDigestWake({
          userId: user,
          kind: "daily",
          slot: "2026-12-02T13:00:00.000Z",
        });
        expect(stale).toBe("stale");
        const got9 = yield* sentEmails;
        expect(got9.length).toBe(before + 1);
        const got10 = yield* timers;
        expect(got10).toEqual([next]);
      }),
    );
  });

  test("a time-zone change re-arms the wake; a user out of digest mode is not re-armed", async () => {
    await run(
      Effect.gen(function* () {
        const s = yield* setup;
        const inbox = yield* Inbox;
        const user = s.admin.userId;
        const daily = (enabled: boolean, digestMode: "daily" | "instant") => ({
          topic: "workspace.api_key_created" as const,
          channel: "email" as const,
          enabled,
          digestMode,
        });
        yield* inbox.setPreferences(s.admin, { preferences: [daily(true, "daily")] });
        yield* clearTimers;
        yield* inbox.setPreferences(s.admin, { timeZone: "America/New_York" });
        // 17:30 New York on Tue 2026-12-01 -> Wed 08:00 EST = 13:00Z
        const nySlot = "2026-12-02T13:00:00.000Z";
        const got11 = yield* timers;
        expect(got11).toEqual([{ _tag: "Digest", userId: user, kind: "daily", slot: nySlot }]);
        // The Prague wake armed before the change is stale at its instant.
        yield* clearTimers;
        yield* TestClock.setTime(Date.parse("2026-12-02T07:00:00.000Z"));
        const old = yield* runDigestWake({
          userId: user,
          kind: "daily",
          slot: "2026-12-02T07:00:00.000Z",
        });
        expect(old).toBe("stale");
        const got12 = yield* timers;
        expect(got12).toEqual([{ _tag: "Digest", userId: user, kind: "daily", slot: nySlot }]);
        // Back to instant: the next wake sends nothing and arms nothing.
        yield* inbox.setPreferences(s.admin, { preferences: [daily(true, "instant")] });
        yield* clearTimers;
        yield* TestClock.setTime(Date.parse(nySlot));
        const got13 = yield* runDigestWake({ userId: user, kind: "daily", slot: nySlot });
        expect(got13).not.toBe("sent");
        const got14 = yield* timers;
        expect(got14).toEqual([]);
      }),
    );
  });

  test("re-enabling a daily topic re-arms the stopped chain without a mode switch", async () => {
    await run(
      Effect.gen(function* () {
        const s = yield* setup;
        const inbox = yield* Inbox;
        const user = s.admin.userId;
        const daily = (enabled: boolean) => ({
          topic: "workspace.api_key_created" as const,
          channel: "email" as const,
          enabled,
          digestMode: "daily" as const,
        });
        yield* inbox.setPreferences(s.admin, { preferences: [daily(true)] });
        yield* inbox.setPreferences(s.admin, { preferences: [daily(false)] });
        yield* clearTimers;
        // Disabled: the armed wake fires and stops the chain.
        const slot = "2026-12-02T07:00:00.000Z";
        yield* TestClock.setTime(Date.parse(slot));
        yield* runDigestWake({ userId: user, kind: "daily", slot });
        const stopped = yield* timers;
        expect(stopped).toEqual([]);
        yield* inbox.setPreferences(s.admin, { preferences: [daily(true)] });
        const rearmed = yield* timers;
        expect(rearmed).toEqual([
          { _tag: "Digest", userId: user, kind: "daily", slot: "2026-12-03T07:00:00.000Z" },
        ]);
      }),
    );
  });

  test("the daily safety net sends a due digest whose wake was lost and re-arms the chain", async () => {
    await run(
      Effect.gen(function* () {
        const s = yield* setup;
        const inbox = yield* Inbox;
        yield* inbox.setPreferences(s.admin, {
          preferences: [
            {
              topic: "workspace.api_key_created",
              channel: "email",
              enabled: true,
              digestMode: "daily",
            },
          ],
        });
        yield* TestClock.adjust("1 minute");
        yield* raiseApiKey(s.admin);
        yield* fanoutAll;
        yield* clearTimers;
        // Thu 2026-12-03 03:30 Prague: housekeeping finds Wednesday's slot unsent.
        yield* TestClock.setTime(Date.parse("2026-12-03T02:30:00.000Z"));
        const got15 = yield* sendDigests();
        expect(got15).toBe(1);
        const got16 = yield* timers;
        expect(got16).toEqual([
          {
            _tag: "Digest",
            userId: s.admin.userId,
            kind: "daily",
            slot: "2026-12-03T07:00:00.000Z",
          },
        ]);
      }),
    );
  });
});

describe("digest mode (ADR-0011)", () => {
  test("a daily email topic writes no delivery and arrives in the 08:00 digest once", async () => {
    await run(
      Effect.gen(function* () {
        const s = yield* setup;
        const inbox = yield* Inbox;
        yield* inbox.setPreferences(s.admin, {
          preferences: [
            {
              topic: "workspace.api_key_created",
              channel: "email",
              enabled: true,
              digestMode: "daily",
            },
          ],
        });
        yield* TestClock.adjust("1 minute");
        yield* raiseApiKey(s.admin);
        const rows = yield* fanoutAll;
        expect(EffectArray.findFirst(rows, (r) => emailOf(r) === "admin@example.cz")).toEqual(
          Option.none(),
        );
        const emailsBefore = yield* sentEmails;
        const before = emailsBefore.length;
        // 07:30 Prague: the switch at 23:30 restarted the clock, so nothing is due yet.
        yield* TestClock.setTime(Date.parse("2026-12-02T06:30:00.000Z"));
        const early = yield* sendDigests();
        expect(early).toBe(0);
        // 08:05 Prague: the first slot after the switch.
        yield* TestClock.setTime(Date.parse("2026-12-02T07:05:00.000Z"));
        const firstSweep = yield* sendDigests();
        expect(firstSweep).toBe(1);
        const emailsAfter = yield* sentEmails;
        const digest = emailsAfter.slice(before);
        expect(EffectArray.flatMap(digest, (m) => m.message.to)).toEqual(["admin@example.cz"]);
        const secondSweep = yield* sendDigests();
        expect(secondSweep).toBe(0);
      }),
    );
  });

  test("a weekly switch waits for the next Monday 08:00 and lists only later rows", async () => {
    await run(
      Effect.gen(function* () {
        const s = yield* setup;
        yield* raiseApiKey(s.owner); // before the switch: emailed instantly, not in the digest
        yield* fanoutAll;
        yield* TestClock.adjust("1 minute");
        const prefs = yield* WorkspaceAlertPreferences;
        yield* prefs.set(s.admin, [
          { topic: "member.joined", channel: "email", enabled: true, digestMode: "weekly" },
        ]);
        // Thursday 10:00 Prague: the latest Monday slot predates the switch.
        yield* TestClock.setTime(Date.parse("2026-12-03T09:00:00.000Z"));
        const thursday = yield* sendDigests();
        expect(thursday).toBe(0);
        yield* join(s.owner)(SECOND_ADMIN, "admin"); // member.joined after the switch
        yield* fanoutAll;
        const before = yield* sentEmails;
        // Monday 2026-12-07 08:05 Prague.
        yield* TestClock.setTime(Date.parse("2026-12-07T07:05:00.000Z"));
        const monday = yield* sendDigests();
        expect(monday).toBe(1);
        const after = yield* sentEmails;
        const digest = after.slice(before.length);
        expect(EffectArray.map(digest, (m) => m.message.text)).toHaveLength(1);
        expect(digest[0]?.message.text).not.toContain("\n");
      }),
    );
  });

  test("an empty patch is Invalid", async () => {
    await run(
      Effect.gen(function* () {
        const s = yield* setup;
        const inbox = yield* Inbox;
        const empty = yield* failure(inbox.setPreferences(s.admin, {}));
        expect(empty._tag).toBe("Invalid");
      }),
    );
  });

  test("settings round-trip and validation", async () => {
    await run(
      Effect.gen(function* () {
        const s = yield* setup;
        const inbox = yield* Inbox;
        const initial = yield* inbox.preferences(s.admin);
        expect(initial.timeZone).toBe("Europe/Prague");
        expect(initial.quietHours.enabled).toBe(false);
        expect(EffectArray.some(initial.preferences, (p) => p.channel === "webhook")).toBe(true);
        const next = yield* inbox.setPreferences(s.admin, {
          timeZone: "America/New_York",
          quietHours: { enabled: true, start: "21:00", end: "06:30" },
          preferences: [
            { topic: "member.joined", channel: "push", enabled: true, digestMode: "weekly" },
          ],
        });
        expect(next.timeZone).toBe("America/New_York");
        expect(next.quietHours).toEqual({ enabled: true, start: "21:00", end: "06:30" });
        const push = Option.getOrUndefined(
          EffectArray.findFirst(
            next.preferences,
            (p) => p.topic === "member.joined" && p.channel === "push",
          ),
        );
        expect(push?.digestMode).toBe("instant");
        const badZone = yield* failure(inbox.setPreferences(s.admin, { timeZone: "Mars/Base" }));
        expect(badZone._tag).toBe("Invalid");
        const webhook = yield* inbox.setPreferences(s.admin, {
          preferences: [
            { topic: "member.joined", channel: "webhook", enabled: false, digestMode: "daily" },
          ],
        });
        const webhookPref = Option.getOrUndefined(
          EffectArray.findFirst(
            webhook.preferences,
            (p) => p.topic === "member.joined" && p.channel === "webhook",
          ),
        );
        expect(webhookPref).toMatchObject({ enabled: false, digestMode: "instant" });
        const mandatoryOff = yield* failure(
          inbox.setPreferences(s.admin, {
            preferences: [{ topic: "document.delivery_failed", channel: "in_app", enabled: false }],
          }),
        );
        expect(mandatoryOff._tag).toBe("Invalid");
      }),
    );
  });
});

type Mode = "instant" | "daily" | "weekly";
type Member = Effect.Success<typeof setup>["admin"];

const personal = (who: Member, topic: "workspace.api_key_created" | "member.joined", mode: Mode) =>
  Effect.flatMap(Inbox, (inbox) =>
    inbox.setPreferences(who, {
      preferences: [{ topic, channel: "email", enabled: true, digestMode: mode }],
    }),
  );

const override = (who: Member, topic: "workspace.api_key_created" | "member.joined", mode: Mode) =>
  Effect.flatMap(WorkspaceAlertPreferences, (prefs) =>
    prefs.set(who, [{ topic, channel: "email", enabled: true, digestMode: mode }]),
  );

/** Daily api-key digest already running; one api-key alert waits for Thursday's digest. */
const waitingApiKey = Effect.gen(function* () {
  const s = yield* setup;
  yield* personal(s.admin, "workspace.api_key_created", "daily");
  yield* TestClock.setTime(Date.parse("2026-12-02T07:05:00.000Z"));
  // Wednesday's sweep claims its slot (no rows yet), so the window starts here.
  yield* sendDigests();
  yield* TestClock.setTime(Date.parse("2026-12-02T08:00:00.000Z"));
  yield* raiseApiKey(s.owner);
  yield* fanoutAll;
  yield* TestClock.setTime(Date.parse("2026-12-02T09:00:00.000Z"));
  return s;
});

const thursdayDigest = Effect.gen(function* () {
  const before = yield* sentEmails;
  yield* TestClock.setTime(Date.parse("2026-12-03T07:05:00.000Z"));
  const sent = yield* sendDigests();
  const after = yield* sentEmails;
  return { sent, texts: EffectArray.map(after.slice(before.length), (m) => m.message.text) };
});

const dueWake = Effect.gen(function* () {
  const { admin } = yield* waitingApiKey;
  const slot = "2026-12-03T07:00:00.000Z";
  yield* TestClock.setTime(Date.parse(slot));
  return { userId: admin.userId, kind: "daily", slot } as const;
});

describe("digest failure handling", () => {
  for (const error of [
    EmailRejected.make({}),
    EmailNotAccepted.make({}),
    EmailOutcomeUnknown.make({}),
  ]) {
    test(`a digest wake propagates ${error._tag} and never resends its claimed rows`, () =>
      run(
        Effect.gen(function* () {
          const wake = yield* dueWake;
          const failed = yield* runDigestWake(wake).pipe(
            Effect.provideService(EmailSender, { send: () => Effect.fail(error) }),
            Effect.flip,
          );
          expect(failed).toEqual(error);
          const replay = yield* runDigestWake(wake);
          expect(replay).toBe("skipped");
          const next = yield* Effect.andThen(TestClock.adjust("24 hours"), sendDigests());
          expect(next).toBe(0);
        }),
      ));
  }

  for (const reason of ["NotFound", "StoreUnavailable"] as const) {
    test(`a digest wake preserves ${reason} from workspace locale lookup`, () =>
      run(
        Effect.gen(function* () {
          const wake = yield* dueWake;
          const repo = yield* WorkspacesRepo;
          const error =
            reason === "NotFound"
              ? NotFound.make({ entity: "Workspace", id: "missing" })
              : StoreUnavailable.make({});
          const failed = yield* runDigestWake(wake).pipe(
            Effect.provideService(WorkspacesRepo, {
              ...repo,
              getWorkspace: () => Effect.fail(error),
            }),
            Effect.flip,
          );
          expect(failed).toEqual(error);
        }),
      ));
  }

  for (const operation of ["emailedAmong", "markDigested"] as const) {
    test(`a digest wake fails before email when ${operation} is unavailable`, () =>
      run(
        Effect.gen(function* () {
          const wake = yield* dueWake;
          const before = yield* sentEmails;
          const repo = yield* NotificationsRepo;
          const error = yield* runDigestWake(wake).pipe(
            Effect.provideService(NotificationsRepo, {
              ...repo,
              [operation]: () => Effect.fail(StoreUnavailable.make({})),
            }),
            Effect.flip,
          );
          expect(error).toEqual(StoreUnavailable.make({}));
          const after = yield* sentEmails;
          expect(after).toEqual(before);
        }),
      ));
  }

  test("a membership outage cannot silently omit a user's workspaces", () =>
    run(
      Effect.gen(function* () {
        const wake = yield* dueWake;
        const repo = yield* WorkspacesRepo;
        const error = yield* runDigestWake(wake).pipe(
          Effect.provideService(WorkspacesRepo, {
            ...repo,
            listMembershipsOfUser: () => Effect.fail(StoreUnavailable.make({})),
          }),
          Effect.flip,
        );
        expect(error).toEqual(StoreUnavailable.make({}));
      }),
    ));

  test("a transient preference outage fails the wake even if the next read succeeds", () =>
    run(
      Effect.gen(function* () {
        const wake = yield* dueWake;
        const repo = yield* NotificationsRepo;
        let offline = true;
        const error = yield* runDigestWake(wake).pipe(
          Effect.provideService(NotificationsRepo, {
            ...repo,
            preferencesOfUser: (id) => {
              if (!offline) return repo.preferencesOfUser(id);
              offline = false;
              return Effect.fail(StoreUnavailable.make({}));
            },
          }),
          Effect.flip,
        );
        expect(error).toEqual(StoreUnavailable.make({}));
      }),
    ));

  test("a weekly membership override leaves daily API key alerts in the digest", () =>
    run(
      Effect.gen(function* () {
        const s = yield* waitingApiKey;
        yield* override(s.admin, "member.joined", "weekly");
        const result = yield* thursdayDigest;
        expect(result.sent).toBe(1);
        expect(result.texts[0]).toContain("API");
      }),
    ));

  test("a settings outage prevents arming and a discovery outage fails the sweep", () =>
    run(
      Effect.gen(function* () {
        const wake = yield* dueWake;
        const settings = yield* NotificationSettingsRepo;
        const repo = yield* NotificationsRepo;
        const store = yield* CoreStore;
        const outage = StoreUnavailable.make({});
        const arm = yield* store.transaction(armDigests(wake.userId, wake.slot)).pipe(
          Effect.provideService(NotificationSettingsRepo, {
            ...settings,
            settingsOf: () => Effect.fail(outage),
          }),
          Effect.flip,
        );
        const sweep = yield* sendDigests().pipe(
          Effect.provideService(NotificationsRepo, {
            ...repo,
            digestUsers: () => Effect.fail(outage),
          }),
          Effect.flip,
        );
        expect(arm).toEqual(outage);
        expect(sweep).toEqual(outage);
      }),
    ));

  test("the sweep warns separately for a failed digest and failed re-arm without counting a send", () =>
    run(
      Effect.gen(function* () {
        yield* dueWake;
        const settings = yield* NotificationSettingsRepo;
        const levels: Array<string> = [];
        const logger = Logger.make((options) => {
          levels.push(options.logLevel);
        });
        const sent = yield* sendDigests().pipe(
          Effect.provideService(NotificationSettingsRepo, {
            ...settings,
            settingsOf: () => Effect.fail(StoreUnavailable.make({})),
          }),
          Effect.provide(Logger.layer([logger])),
        );
        expect(sent).toBe(0);
        expect(levels).toEqual(["Warn", "Warn"]);
      }),
    ));

  test("an alert insert outage fails the transaction without starting fanout", () =>
    run(
      Effect.gen(function* () {
        const s = yield* setup;
        const repo = yield* NotificationsRepo;
        const store = yield* CoreStore;
        const alerts = yield* Effect.service(Alerts).pipe(
          Effect.provide(AlertsLive.pipe(Layer.fresh)),
          Effect.provideService(NotificationsRepo, {
            ...repo,
            insertEvent: () => Effect.fail(StoreUnavailable.make({})),
          }),
        );
        const error = yield* Effect.flip(
          store.transaction(
            alerts.emit({
              workspaceId: s.workspaceId,
              actorUserId: s.owner.userId,
              resource: null,
              dedupeKey: "api-key-failure",
              params: {
                topic: "workspace.api_key_created",
                version: 1,
                apiKeyId: "key-1",
                name: "CI key",
              },
            }),
          ),
        );
        expect(error).toEqual(StoreUnavailable.make({}));
        const jobs = yield* started;
        expect(jobs).toEqual([]);
      }),
    ));
});

describe("digest window across switches", () => {
  test("a second topic switched to daily (personal) keeps rows already waiting", async () => {
    await run(
      Effect.gen(function* () {
        const s = yield* waitingApiKey;
        yield* personal(s.admin, "member.joined", "daily");
        const thursday = yield* thursdayDigest;
        expect(thursday.sent).toBe(1);
        expect(thursday.texts[0]).toContain("API");
      }),
    );
  });

  test("a second topic switched to daily (override) keeps rows already waiting", async () => {
    await run(
      Effect.gen(function* () {
        const s = yield* waitingApiKey;
        yield* override(s.admin, "member.joined", "daily");
        const thursday = yield* thursdayDigest;
        expect(thursday.sent).toBe(1);
        expect(thursday.texts[0]).toContain("API");
      }),
    );
  });

  test("an override equal to the mode in effect keeps rows already waiting", async () => {
    await run(
      Effect.gen(function* () {
        const s = yield* waitingApiKey;
        yield* override(s.admin, "workspace.api_key_created", "daily");
        const thursday = yield* thursdayDigest;
        expect(thursday.sent).toBe(1);
      }),
    );
  });

  test("daily, instant, daily again: an instantly emailed alert is not repeated", async () => {
    await run(
      Effect.gen(function* () {
        const s = yield* setup;
        yield* personal(s.admin, "workspace.api_key_created", "daily");
        yield* personal(s.admin, "member.joined", "daily");
        yield* TestClock.setTime(Date.parse("2026-12-02T08:00:00.000Z"));
        yield* personal(s.admin, "workspace.api_key_created", "instant");
        yield* raiseApiKey(s.owner);
        const rows = yield* fanoutAll;
        expect(EffectArray.map(rows, emailOf)).toContain("admin@example.cz");
        yield* TestClock.setTime(Date.parse("2026-12-02T09:00:00.000Z"));
        yield* personal(s.admin, "workspace.api_key_created", "daily");
        const thursday = yield* thursdayDigest;
        expect(thursday.sent).toBe(0);
      }),
    );
  });
});

test("a topic moved from daily to weekly does not repeat alerts the daily digest sent", async () => {
  await run(
    Effect.gen(function* () {
      const s = yield* waitingApiKey;
      yield* personal(s.admin, "member.joined", "weekly");
      const thursday = yield* thursdayDigest;
      expect(thursday.sent).toBe(1);
      yield* TestClock.setTime(Date.parse("2026-12-03T09:00:00.000Z"));
      yield* personal(s.admin, "workspace.api_key_created", "weekly");
      // Monday 2026-12-07 08:05 Prague: nothing new since the switch.
      yield* TestClock.setTime(Date.parse("2026-12-07T07:05:00.000Z"));
      const monday = yield* sendDigests();
      expect(monday).toBe(0);
    }),
  );
});

const atZ = (iso: string) => TestClock.setTime(Date.parse(iso));

const mondayDigest = Effect.gen(function* () {
  yield* atZ("2026-12-07T07:05:00.000Z");
  return yield* sendDigests();
});

/** User weekly, override daily; Thursday's daily digest lists the Wednesday api-key alert. */
const dailyOverOverride = Effect.gen(function* () {
  const s = yield* setup;
  yield* personal(s.admin, "workspace.api_key_created", "weekly");
  yield* override(s.admin, "workspace.api_key_created", "daily");
  yield* atZ("2026-12-02T07:05:00.000Z");
  yield* sendDigests();
  yield* atZ("2026-12-02T08:00:00.000Z");
  yield* raiseApiKey(s.owner);
  yield* fanoutAll;
  const thursday = yield* thursdayDigest;
  yield* atZ("2026-12-03T09:00:00.000Z");
  return { s, thursday };
});

describe("digest switches through overrides", () => {
  test("override daily -> weekly does not repeat the daily-digested alert", async () => {
    await run(
      Effect.gen(function* () {
        const { s, thursday } = yield* dailyOverOverride;
        expect(thursday.sent).toBe(1);
        yield* override(s.admin, "workspace.api_key_created", "weekly");
        const monday = yield* mondayDigest;
        expect(monday).toBe(0);
      }),
    );
  });

  test("override removed back to a weekly user preference does not repeat", async () => {
    await run(
      Effect.gen(function* () {
        const { s, thursday } = yield* dailyOverOverride;
        expect(thursday.sent).toBe(1);
        yield* Effect.flatMap(WorkspaceAlertPreferences, (prefs) =>
          prefs.set(s.admin, [
            { topic: "workspace.api_key_created", channel: "email", inherit: true },
          ]),
        );
        const monday = yield* mondayDigest;
        expect(monday).toBe(0);
      }),
    );
  });

  test("override equal to the user mode, then the user preference changes: still digested", async () => {
    await run(
      Effect.gen(function* () {
        const s = yield* setup;
        yield* personal(s.admin, "workspace.api_key_created", "weekly");
        yield* atZ("2026-12-02T08:00:00.000Z");
        yield* raiseApiKey(s.owner);
        yield* fanoutAll;
        yield* atZ("2026-12-02T09:00:00.000Z");
        yield* override(s.admin, "workspace.api_key_created", "weekly");
        yield* atZ("2026-12-02T10:00:00.000Z");
        yield* personal(s.admin, "workspace.api_key_created", "daily");
        const thursday = yield* thursdayDigest;
        const monday = yield* mondayDigest;
        expect(thursday.sent + monday).toBe(1);
      }),
    );
  });
});

describe("weekly to daily", () => {
  const weeklyThenDaily = (dailyRunning: boolean) =>
    Effect.gen(function* () {
      const s = yield* setup;
      yield* personal(s.admin, "workspace.api_key_created", "weekly");
      if (dailyRunning) yield* personal(s.admin, "member.joined", "daily");
      yield* atZ("2026-12-02T08:00:00.000Z");
      yield* raiseApiKey(s.owner);
      yield* fanoutAll;
      yield* atZ("2026-12-04T12:00:00.000Z");
      yield* personal(s.admin, "workspace.api_key_created", "daily");
      const before = yield* sentEmails;
      yield* atZ("2026-12-05T07:05:00.000Z");
      const saturday = yield* sendDigests();
      const after = yield* sentEmails;
      const texts = EffectArray.map(after.slice(before.length), (m) => m.message.text);
      const monday = yield* mondayDigest;
      return { saturday, texts, monday };
    });

  test("the alert waiting for Monday goes out in the next daily digest (clock restarted)", async () => {
    await run(
      Effect.gen(function* () {
        const r = yield* weeklyThenDaily(false);
        expect(r.saturday).toBe(1);
        expect(r.texts[0]).toContain("API");
        expect(r.monday).toBe(0);
      }),
    );
  });

  test("the alert waiting for Monday goes out in the next daily digest (daily running)", async () => {
    await run(
      Effect.gen(function* () {
        const r = yield* weeklyThenDaily(true);
        expect(r.saturday).toBe(1);
        expect(r.texts[0]).toContain("API");
        expect(r.monday).toBe(0);
      }),
    );
  });
});

describe("digest window edges", () => {
  const sweepAt = (iso: string) =>
    Effect.gen(function* () {
      const before = yield* sentEmails;
      yield* atZ(iso);
      const sent = yield* sendDigests();
      const after = yield* sentEmails;
      return { sent, texts: EffectArray.map(after.slice(before.length), (m) => m.message.text) };
    });

  test("a 169-hour DST week still reaches the alert after a weekly->daily switch", async () => {
    await run(
      Effect.gen(function* () {
        const s = yield* setup;
        yield* personal(s.admin, "workspace.api_key_created", "weekly");
        // Monday 2027-10-25 08:05 CEST: the weekly sweep runs, nothing to list.
        yield* sweepAt("2027-10-25T06:05:00.000Z");
        yield* atZ("2027-10-25T06:30:00.000Z");
        yield* raiseApiKey(s.owner);
        yield* fanoutAll;
        yield* atZ("2027-10-31T12:00:00.000Z");
        yield* personal(s.admin, "workspace.api_key_created", "daily");
        // Monday 2027-11-01 08:05 CET.
        const monday = yield* sweepAt("2027-11-01T07:05:00.000Z");
        expect(monday.sent).toBe(1);
        expect(monday.texts[0]).toContain("API");
      }),
    );
  });

  test("a switch after the slot but before the sweep keeps the week-old alert", async () => {
    await run(
      Effect.gen(function* () {
        const s = yield* setup;
        yield* personal(s.admin, "workspace.api_key_created", "weekly");
        yield* sweepAt("2026-11-30T07:05:00.000Z");
        yield* atZ("2026-11-30T07:30:00.000Z");
        yield* raiseApiKey(s.owner);
        yield* fanoutAll;
        // Monday 2026-12-07 08:01 Prague: after the weekly slot, before its sweep.
        yield* atZ("2026-12-07T07:01:00.000Z");
        yield* personal(s.admin, "workspace.api_key_created", "daily");
        const monday = yield* sweepAt("2026-12-07T07:05:00.000Z");
        expect(monday.sent).toBe(0);
        const tuesday = yield* sweepAt("2026-12-08T07:05:00.000Z");
        expect(tuesday.sent).toBe(1);
        expect(tuesday.texts[0]).toContain("API");
      }),
    );
  });
});

test("a frozen weekly stamp does not widen later daily digests", async () => {
  await run(
    Effect.gen(function* () {
      const s = yield* setup;
      const sweep = (iso: string) => Effect.andThen(atZ(iso), sendDigests());
      yield* personal(s.admin, "member.joined", "daily");
      yield* personal(s.admin, "workspace.api_key_created", "weekly");
      yield* sweep("2026-12-07T07:05:00.000Z"); // Monday: weekly and daily slots claimed
      yield* atZ("2026-12-07T09:00:00.000Z");
      const inbox = yield* Inbox;
      yield* inbox.setPreferences(s.admin, {
        preferences: [
          {
            topic: "workspace.api_key_created",
            channel: "email",
            enabled: false,
            digestMode: "instant",
          },
        ],
      });
      yield* atZ("2026-12-09T10:00:00.000Z");
      yield* raiseApiKey(s.owner); // raised while its email is off
      yield* fanoutAll;
      yield* sweep("2026-12-21T07:05:00.000Z");
      yield* atZ("2026-12-21T12:00:00.000Z");
      yield* personal(s.admin, "workspace.api_key_created", "daily");
      const tuesday = yield* sweep("2026-12-22T07:05:00.000Z");
      expect(tuesday).toBe(0);
    }),
  );
});

test("a weekly->daily switch followed by two missed daily sweeps keeps the alert", async () => {
  await run(
    Effect.gen(function* () {
      const s = yield* setup;
      const sweep = (iso: string) => Effect.andThen(atZ(iso), sendDigests());
      yield* personal(s.admin, "workspace.api_key_created", "weekly");
      yield* sweep("2026-12-07T07:05:00.000Z");
      yield* atZ("2026-12-07T07:30:00.000Z");
      yield* raiseApiKey(s.owner);
      yield* fanoutAll;
      yield* atZ("2026-12-13T12:00:00.000Z");
      yield* personal(s.admin, "workspace.api_key_created", "daily");
      // No sweep on Monday or Tuesday; Wednesday 2026-12-16 08:05 Prague is the first.
      const wednesday = yield* sweep("2026-12-16T07:05:00.000Z");
      expect(wednesday).toBe(1);
    }),
  );
});

describe("WorkspaceAlertPreferences", () => {
  test("an override beats the user preference and inherit drops it", async () => {
    await run(
      Effect.gen(function* () {
        const s = yield* setup;
        const prefs = yield* WorkspaceAlertPreferences;
        const key = { topic: "member.joined", channel: "email" } as const;
        const pick = (views: ReadonlyArray<{ topic: string; channel: string }>) =>
          Option.getOrUndefined(
            EffectArray.findFirst(views, (v) => v.topic === key.topic && v.channel === key.channel),
          );
        const initialViews = yield* prefs.get(s.admin);
        expect(pick(initialViews)).toMatchObject({ enabled: true, inherited: true });
        const set = yield* prefs.set(s.admin, [{ ...key, enabled: false }]);
        expect(pick(set)).toMatchObject({ enabled: false, inherited: false });
        // The override silences this Workspace's email.
        yield* Effect.flatMap(W, (ws) => as(s.owner)(ws.recordAccessEvent(s.owner, apiKey)));
        yield* fanoutAll;
        const dropped = yield* prefs.set(s.admin, [{ ...key, inherit: true }]);
        expect(pick(dropped)).toMatchObject({ enabled: true, inherited: true });
        const mandatory = yield* failure(
          prefs.set(s.admin, [
            { topic: "document.delivery_failed", channel: "in_app", enabled: false },
          ]),
        );
        expect(mandatory._tag).toBe("Invalid");
        const outsider = yield* failure(prefs.get(accountOf(OUTSIDER)));
        expect(outsider._tag).toBe("Forbidden");
      }),
    );
  });

  test("an email override off suppresses that member's email row", async () => {
    await run(
      Effect.gen(function* () {
        const s = yield* setup;
        const prefs = yield* WorkspaceAlertPreferences;
        yield* prefs.set(s.admin, [
          { topic: "workspace.api_key_created", channel: "email", enabled: false },
        ]);
        yield* raiseApiKey(s.owner);
        const rows = yield* fanoutAll;
        expect(EffectArray.map(rows, emailOf)).toEqual(["owner@example.cz"]);
      }),
    );
  });
});

test("a failed release lock leaves the deferred delivery available for retry", () =>
  run(
    Effect.gen(function* () {
      const s = yield* setup;
      yield* quietFor(s.admin.userId);
      yield* raiseApiKey(s.admin);
      const rows = yield* fanoutAll;
      const deferred = Option.getOrUndefined(
        EffectArray.findFirst(rows, (row) => row.status === "deferred"),
      );
      if (deferred === undefined) return yield* Effect.die("expected deferred delivery");
      yield* clearStarted;
      const repo = yield* NotificationsRepo;
      for (const error of [
        NotFound.make({ entity: "Workspace", id: deferred.id }),
        StoreUnavailable.make({}),
      ]) {
        const failed = yield* steps.releaseDeferred(MORNING).pipe(
          Effect.provideService(NotificationsRepo, {
            ...repo,
            lockDelivery: () => Effect.fail(error),
          }),
          Effect.flip,
        );
        expect(failed).toEqual(error);
      }
      const jobs = yield* started;
      expect(jobs).toEqual([]);
      const released = yield* steps.releaseDeferred(MORNING);
      expect(released).toEqual([{ workspaceId: s.workspaceId, id: deferred.id }]);
    }),
  ));
