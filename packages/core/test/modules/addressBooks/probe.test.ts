import { describe, expect, test } from "bun:test";
import {
  AddressBookId,
  type ContactId,
  Invalid,
  IsoDate,
  NotFound,
  type TemplateId,
  type TemplateSchedule,
  Templates,
} from "@kvitbit/domain/contract";
import * as EffectArray from "effect/Array";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as TestClock from "effect/testing/TestClock";
import { HEALTHY } from "../../../src/modules/addressBooks/health";
import type { AddressBookHealthRow } from "../../../src/modules/addressBooks/healthRepo";
import { AddressBookHealthRepo } from "../../../src/modules/addressBooks/healthRepo";
import {
  AddressBookProbeJobsMemory,
  ScheduledProbeWakes,
} from "../../../src/modules/addressBooks/jobs";
import {
  RemoteAddressBook,
  RemoteUnavailable,
  SecretBoxError,
} from "../../../src/modules/addressBooks/ports";
import {
  AddressBookAnchors,
  dueProbes,
  markCardMissing,
  probeBook,
  recordRefresh,
  refreshEvent,
} from "../../../src/modules/addressBooks/probe";
import { type AlertInput, Alerts, NotificationsRepo } from "../../../src/modules/notifications";
import { RecurringIssuance } from "../../../src/runtime";
import { IdGeneratorTest } from "../../../src/shared/ids";
import { CoreStore, StoreUnavailable } from "../../../src/store/CoreStore";
import { AlertsTestLayer, StartedAlertJobs } from "../../../src/testing";
import { member, WORKSPACE_A } from "../../helpers";
import { TestCaller } from "../../helpers/callerContext";
import {
  DocumentsStub,
  MISSING_CONTACT,
  ok,
  scenario,
  templateInput,
  templateView,
} from "../recurring/fixtures";

const defined = <A>(value: A | undefined | null): A => {
  if (value === undefined || value === null) throw new Error("expected a value");
  return value;
};

const BOOK = AddressBookId.make("01900000-0000-7000-8000-0000000b0001");
const d = (s: string) => IsoDate.make(s);
const at = (iso: string) => TestClock.setTime(Date.parse(iso));
const H = 3_600_000;

const MONTHLY: TemplateSchedule = {
  every: { months: 1 },
  startOn: d("2026-12-20"),
  issueAs: "invoice",
  autoSend: false,
};

interface Fakes {
  readonly row: Ref.Ref<AddressBookHealthRow>;
  readonly alerts: Ref.Ref<ReadonlyArray<AlertInput>>;
  readonly reachable: Ref.Ref<boolean>;
  readonly missing: Ref.Ref<ReadonlyArray<ContactId>>;
  readonly sealOk: Ref.Ref<boolean>;
}

const makeFakes = (contacts: ReadonlyArray<ContactId>) =>
  Effect.gen(function* () {
    const fakes: Fakes = {
      row: yield* Ref.make<AddressBookHealthRow>({
        ...HEALTHY,
        workspaceId: WORKSPACE_A,
        bookId: BOOK,
        name: "Office NAS",
        connection: {
          kind: "carddav",
          url: "https://dav.example.test/books/1/",
          authCiphertext: null,
        },
      }),
      alerts: yield* Ref.make<ReadonlyArray<AlertInput>>([]),
      reachable: yield* Ref.make(false),
      missing: yield* Ref.make<ReadonlyArray<ContactId>>([]),
      sealOk: yield* Ref.make(true),
    };
    const layer = Layer.mergeAll(
      IdGeneratorTest,
      AddressBookProbeJobsMemory,
      Layer.succeed(AddressBookHealthRepo, {
        listDue: (until) =>
          fakes.row.pipe(
            Ref.get,
            Effect.map((r) =>
              r.nextProbeAt !== null && Date.parse(r.nextProbeAt) <= Date.parse(until) ? [r] : [],
            ),
          ),
        get: () => Ref.get(fakes.row),
        writeHealth: (_ws, _book, patch) => Ref.update(fakes.row, (r) => ({ ...r, ...patch })),
        markMissing: (_ws, contact) => Ref.update(fakes.missing, (m) => [...m, contact]),
      }),
      Layer.succeed(AddressBookAnchors, {
        contactsOnBook: () => Effect.succeed(contacts),
        connect: (row) =>
          fakes.sealOk.pipe(
            Ref.get,
            Effect.flatMap((sealed) =>
              sealed
                ? Effect.succeed({
                    kind: row.connection.kind,
                    url: row.connection.url,
                    basic: null,
                    timeout: "workflow" as const,
                  })
                : Effect.fail(SecretBoxError.make({ reason: "auth_failed" })),
            ),
          ),
      }),
      Layer.succeed(RemoteAddressBook, {
        probe: () =>
          fakes.reachable.pipe(
            Ref.get,
            Effect.flatMap((up) =>
              up
                ? Effect.void
                : Effect.fail(RemoteUnavailable.make({ reason: "server", detail: "503" })),
            ),
          ),
        list: () => Effect.succeed([]),
        fetchCard: () => Effect.succeed({ _tag: "Missing" as const }),
      }),
      Layer.succeed(Alerts, {
        emit: (input) => Ref.update(fakes.alerts, (a) => [...a, input]),
      }),
    );
    return { fakes, layer };
  });

/** Creates a template with a monthly schedule for `contact`. */
const setup = (contact?: ContactId) =>
  Effect.gen(function* () {
    const caller = yield* TestCaller;
    const t = yield* Templates;
    const input = contact === undefined ? templateInput() : templateInput({ contact });
    const saved = yield* t.save(caller, input);
    const created = yield* templateView(saved);
    const scheduled = yield* t.schedule(caller, created.id, MONTHLY, 1);
    yield* templateView(scheduled);
    return created.id;
  });

const view = (id: TemplateId) =>
  Effect.gen(function* () {
    const caller = yield* TestCaller;
    const t = yield* Templates;
    const got = yield* t.get(caller, id);
    return yield* templateView(got);
  });

const sweep = Effect.flatMap(RecurringIssuance, (r) =>
  r.sweep((caller, decision) =>
    Effect.asVoid(r.run(caller, decision.scheduleId, decision.occurrence)),
  ),
);

/** Runs every due probe for the book until it reaches `until`, failing each. */
type ProbeEffect = ReturnType<typeof probeBook>;

const probeUntil = (
  fakes: Fakes,
  until: number,
): Effect.Effect<AddressBookHealthRow, Effect.Error<ProbeEffect>, Effect.Services<ProbeEffect>> =>
  fakes.row.pipe(
    Ref.get,
    Effect.filterOrElse(
      (row) => row.nextProbeAt === null || Date.parse(row.nextProbeAt) > until,
      (row) =>
        TestClock.setTime(Date.parse(defined(row.nextProbeAt))).pipe(
          Effect.andThen(probeBook(WORKSPACE_A, BOOK, row.probeAttempt, row.nextProbeAt)),
          Effect.andThen(Effect.suspend(() => probeUntil(fakes, until))),
        ),
    ),
  );

const documents = Effect.flatMap(DocumentsStub, (s) => s.documents(WORKSPACE_A));

describe("probeBook", () => {
  test("probe, safety net and missing-card writes report repository failures", async () => {
    const exit = await scenario(member("owner"))(
      Effect.gen(function* () {
        const { layer } = yield* makeFakes([]);
        return yield* Effect.gen(function* () {
          const repo = yield* AddressBookHealthRepo;
          const failure = StoreUnavailable.make({});
          const fail = () => Effect.fail(failure);
          const outage = Effect.provideService(AddressBookHealthRepo, {
            ...repo,
            get: fail,
            listDue: fail,
            markMissing: fail,
          });
          const probe = yield* probeBook(WORKSPACE_A, BOOK, 0, null).pipe(outage, Effect.flip);
          const due = yield* dueProbes().pipe(outage, Effect.flip);
          const mark = yield* markCardMissing(WORKSPACE_A, BOOK, MISSING_CONTACT).pipe(
            outage,
            Effect.flip,
          );
          const missing = NotFound.make({ entity: "Contact", id: MISSING_CONTACT });
          const absent = yield* markCardMissing(WORKSPACE_A, BOOK, MISSING_CONTACT).pipe(
            Effect.provideService(AddressBookHealthRepo, {
              ...repo,
              markMissing: () => Effect.fail(missing),
            }),
            Effect.flip,
          );
          return { probe, due, mark, absent };
        }).pipe(Effect.provide(layer));
      }),
    );
    const result = ok(exit);
    for (const error of [result.probe, result.due, result.mark])
      expect(error).toEqual(StoreUnavailable.make({}));
    expect(result.absent).toEqual(NotFound.make({ entity: "Contact", id: MISSING_CONTACT }));
  });

  test("damage cannot report success when the affected contacts cannot be read", async () => {
    const exit = await scenario(member("owner"))(
      Effect.gen(function* () {
        yield* at("2026-12-01T09:00:00Z");
        const { fakes, layer } = yield* makeFakes([]);
        return yield* Effect.gen(function* () {
          yield* probeBook(WORKSPACE_A, BOOK, 0, null);
          const anchors = yield* AddressBookAnchors;
          return yield* probeUntil(fakes, Date.parse("2026-12-09T09:00:00Z")).pipe(
            Effect.provideService(AddressBookAnchors, {
              ...anchors,
              contactsOnBook: () => Effect.fail(StoreUnavailable.make({})),
            }),
            Effect.flip,
          );
        }).pipe(Effect.provide(layer));
      }),
    );
    expect(exit.pipe(ok)).toEqual(StoreUnavailable.make({}));
  });

  test("day 7 pauses the book's schedules once; reconnect resumes and the held occurrence issues once (J1)", async () => {
    const exit = await scenario(member("owner"))(
      Effect.gen(function* () {
        yield* at("2026-12-01T09:00:00Z");
        const templateId = yield* setup();
        const contact = (yield* view(templateId)).input.contact;
        const { fakes, layer } = yield* makeFakes([contact]);
        return yield* Effect.gen(function* () {
          // Outage opens on the first probe failure.
          yield* probeBook(WORKSPACE_A, BOOK, 0, null);
          const opened = yield* Ref.get(fakes.row);
          // Day 7 falls on 12-08; the 12-20 occurrence is not yet due, so make it due by then.
          const damagedRow = yield* probeUntil(
            fakes,
            Date.parse(defined(opened.unstableSince)) + 7 * 24 * H,
          );
          const paused = yield* view(templateId);
          const alertsAtDamage = yield* Ref.get(fakes.alerts);
          yield* at("2026-12-21T09:00:00Z");
          const whilePaused = yield* sweep;
          yield* Ref.set(fakes.reachable, true);
          const due = yield* Ref.get(fakes.row);
          const healed = yield* probeBook(WORKSPACE_A, BOOK, due.probeAttempt, due.nextProbeAt);
          const resumed = yield* view(templateId);
          yield* sweep;
          yield* sweep;
          return {
            damagedRow,
            paused,
            alertsAtDamage,
            whilePaused,
            healed,
            resumed,
            row: yield* Ref.get(fakes.row),
            docs: yield* documents,
          };
        }).pipe(Effect.provide(layer));
      }),
    );
    const r = ok(exit);
    expect(r.damagedRow.health).toBe("damaged");
    expect(r.paused.schedule?.paused).toBe(true);
    const topics = EffectArray.map(r.alertsAtDamage, (a) => a.params.topic);
    expect(topics[0]).toBe("carddav.server_unstable");
    expect(topics.at(-1)).toBe("carddav.server_damaged");
    expect(EffectArray.filter(topics, (t) => t === "carddav.server_damaged")).toHaveLength(1);
    const damaged = defined(r.alertsAtDamage.at(-1));
    expect(damaged.params).toMatchObject({
      serverName: "Office NAS",
      pausedScheduleCount: 1,
      reason: "server",
    });
    expect(damaged.dedupeKey).toMatch(new RegExp(`^carddav:damaged:${BOOK}:[0-9a-f-]+$`));
    expect(r.whilePaused).toEqual([]);
    expect(r.healed._tag).toBe("Applied");
    expect(r.resumed.schedule?.paused).toBe(false);
    expect(r.row).toMatchObject({ health: "healthy", outageId: null, unstableSince: null });
    expect(EffectArray.map(r.docs, (x) => x.input.issuedOn)).toEqual([d("2026-12-20")]);
  });

  test("Alerts.emit stores unstable and damaged events once per outage and starts their fan-out", async () => {
    const exit = await scenario(member("owner"))(
      Effect.gen(function* () {
        yield* at("2026-12-01T09:00:00Z");
        const templateId = yield* setup();
        const contact = (yield* view(templateId)).input.contact;
        const { fakes, layer } = yield* makeFakes([contact]);
        return yield* Effect.gen(function* () {
          yield* probeBook(WORKSPACE_A, BOOK, 0, null);
          const opened = yield* Ref.get(fakes.row);
          yield* probeUntil(fakes, Date.parse(defined(opened.unstableSince)) + 8 * 24 * H);
          const started = yield* Effect.flatMap(StartedAlertJobs, Ref.get);
          const repo = yield* NotificationsRepo;
          const store = yield* CoreStore;
          return yield* Effect.forEach(
            started,
            (job) =>
              job._tag === "Fanout"
                ? store.transaction(repo.lockEvent(job.workspaceId, job.id))
                : Effect.die(job),
            { concurrency: 1 },
          );
        }).pipe(Effect.provide(AlertsTestLayer.pipe(Layer.provideMerge(layer))));
      }),
    );
    const events = ok(exit);
    // One unstable alert at 16h, then one per Prague day, then exactly one damaged alert.
    const unstable = events.slice(0, -1);
    const damaged = defined(events.at(-1));
    expect(unstable.length).toBeGreaterThan(1);
    for (const e of unstable)
      expect([e.topic, e.severity]).toEqual(["carddav.server_unstable", "warning"]);
    expect([damaged.topic, damaged.severity]).toEqual(["carddav.server_damaged", "critical"]);
    expect(new Set(EffectArray.map(events, (e) => e.dedupeKey)).size).toBe(events.length);
    expect(unstable[0]?.dedupeKey).toMatch(new RegExp(`^carddav:unstable:${BOOK}:[0-9a-f-]+:16h$`));
    for (const e of events) {
      expect(e).toMatchObject({
        workspaceId: WORKSPACE_A,
        actorUserId: null,
        resourceType: "carddav_server",
        resourceId: BOOK,
        status: "pending",
      });
    }
    expect(events[0]?.params).toMatchObject({
      topic: "carddav.server_unstable",
      version: 1,
      serverId: BOOK,
      serverName: "Office NAS",
      reason: "server",
    });
    expect(damaged.params).toEqual({
      topic: "carddav.server_damaged",
      version: 1,
      serverId: BOOK,
      serverName: "Office NAS",
      pausedScheduleCount: 1,
      reason: "server",
    });
    expect(damaged.dedupeKey).toMatch(new RegExp(`^carddav:damaged:${BOOK}:[0-9a-f-]+$`));
  });

  test("resume leaves schedules paused for other reasons", async () => {
    const exit = await scenario(member("owner"))(
      Effect.gen(function* () {
        yield* at("2026-12-01T09:00:00Z");
        // `invalidId` pauses first with an IssueCode, before the outage.
        const invalidId = yield* setup();
        const contact = (yield* view(invalidId)).input.contact;
        yield* at("2026-12-20T09:00:00Z");
        const stub = yield* DocumentsStub;
        yield* Ref.set(
          stub.failNextIssue,
          Invalid.make({ issues: [{ path: ["contact"], code: "document.buyer_vat_id_required" }] }),
        );
        yield* sweep;
        const healthId = yield* setup();
        const missingId = yield* setup(MISSING_CONTACT);
        const { fakes, layer } = yield* makeFakes([contact, MISSING_CONTACT]);
        return yield* Effect.gen(function* () {
          yield* markCardMissing(WORKSPACE_A, BOOK, MISSING_CONTACT);
          yield* probeBook(WORKSPACE_A, BOOK, 0, null);
          yield* probeUntil(fakes, Date.parse("2026-12-27T09:00:00Z"));
          const damaged = yield* Ref.get(fakes.row);
          yield* Ref.set(fakes.reachable, true);
          yield* probeBook(WORKSPACE_A, BOOK, damaged.probeAttempt, damaged.nextProbeAt);
          return {
            damaged,
            views: yield* Effect.forEach([healthId, missingId, invalidId], view, {
              concurrency: 1,
            }),
            missing: yield* Ref.get(fakes.missing),
          };
        }).pipe(Effect.provide(layer));
      }),
    );
    const r = ok(exit);
    expect(r.damaged.health).toBe("damaged");
    expect(r.missing).toEqual([MISSING_CONTACT]);
    // The schedule that issued before damage resumes; the missing card and the Invalid pause stay.
    const pausedFlags = EffectArray.map(r.views, (v) => v.schedule?.paused ?? null);
    expect(pausedFlags.slice(1)).toEqual([true, true]);
    expect(r.views[2]?.schedule?.pausedReason).toBe("document.buyer_vat_id_required");
    expect(pausedFlags[0]).toBe(false);
  });

  test("a replayed or overtaken attempt is stale and writes nothing", async () => {
    const exit = await scenario(member("owner"))(
      Effect.gen(function* () {
        yield* at("2026-12-01T09:00:00Z");
        const { fakes, layer } = yield* makeFakes([]);
        return yield* Effect.gen(function* () {
          const first = yield* probeBook(WORKSPACE_A, BOOK, 0, null);
          const before = yield* Ref.get(fakes.row);
          const replay = yield* probeBook(WORKSPACE_A, BOOK, 0, null);
          return { first, replay, before, after: yield* Ref.get(fakes.row) };
        }).pipe(Effect.provide(layer));
      }),
    );
    const r = ok(exit);
    expect(r.first._tag).toBe("Applied");
    expect(r.replay._tag).toBe("Stale");
    expect(r.after).toEqual(r.before);
  });

  test("a sealed secret that fails to open is a transient failure with its own reason", async () => {
    const exit = await scenario(member("owner"))(
      Effect.gen(function* () {
        yield* at("2026-12-01T09:00:00Z");
        const { fakes, layer } = yield* makeFakes([]);
        return yield* Effect.gen(function* () {
          yield* Ref.set(fakes.sealOk, false);
          const first = yield* probeBook(WORKSPACE_A, BOOK, 0, null);
          yield* probeUntil(fakes, Date.parse("2026-12-02T03:00:00Z"));
          return { first, alerts: yield* Ref.get(fakes.alerts) };
        }).pipe(Effect.provide(layer));
      }),
    );
    const r = ok(exit);
    expect(r.first._tag).toBe("Applied");
    expect(r.first).toMatchObject({ transition: { next: { health: "unstable" } } });
    expect(defined(r.alerts.at(-1)).params).toMatchObject({ reason: "sealed_credentials" });
  });

  test("a missing card overrides a damaged pause and stays paused on reconnect", async () => {
    const exit = await scenario(member("owner"))(
      Effect.gen(function* () {
        yield* at("2026-12-01T09:00:00Z");
        const templateId = yield* setup();
        const contact = (yield* view(templateId)).input.contact;
        const { fakes, layer } = yield* makeFakes([contact]);
        return yield* Effect.gen(function* () {
          yield* probeBook(WORKSPACE_A, BOOK, 0, null);
          yield* probeUntil(fakes, Date.parse("2026-12-08T09:00:00Z") + 24 * H);
          const damaged = yield* Ref.get(fakes.row);
          const pausedWhileDamaged = yield* view(templateId);
          yield* markCardMissing(WORKSPACE_A, BOOK, contact);
          yield* Ref.set(fakes.reachable, true);
          yield* probeBook(WORKSPACE_A, BOOK, damaged.probeAttempt, damaged.nextProbeAt);
          return {
            damaged,
            pausedWhileDamaged,
            row: yield* Ref.get(fakes.row),
            after: yield* view(templateId),
          };
        }).pipe(Effect.provide(layer));
      }),
    );
    const r = ok(exit);
    expect(r.damaged.health).toBe("damaged");
    expect(r.pausedWhileDamaged.schedule?.paused).toBe(true);
    expect(r.row.health).toBe("healthy");
    expect(r.after.schedule?.paused).toBe(true);
  });

  test("a committed outage requests its exact-time wake; a healthy commit requests none", async () => {
    const exit = await scenario(member("owner"))(
      Effect.gen(function* () {
        yield* at("2026-12-01T09:00:00Z");
        const { fakes, layer } = yield* makeFakes([]);
        return yield* Effect.gen(function* () {
          yield* probeBook(WORKSPACE_A, BOOK, 0, null);
          const opened = yield* Ref.get(fakes.row);
          const afterOpen = yield* Effect.flatMap(ScheduledProbeWakes, Ref.get);
          yield* at("2026-12-01T10:00:00Z");
          yield* Ref.set(fakes.reachable, true);
          const healed = yield* probeBook(
            WORKSPACE_A,
            BOOK,
            opened.probeAttempt,
            opened.nextProbeAt,
          );
          const afterHeal = yield* Effect.flatMap(ScheduledProbeWakes, Ref.get);
          return { opened, afterOpen, healed, afterHeal };
        }).pipe(Effect.provide(layer));
      }),
    );
    const r = ok(exit);
    expect(r.opened.nextProbeAt).toBe("2026-12-01T10:00:00.000Z");
    expect(r.afterOpen).toEqual([
      {
        workspaceId: WORKSPACE_A,
        bookId: BOOK,
        probeAttempt: 1,
        dueAt: "2026-12-01T10:00:00.000Z",
      },
    ]);
    expect(r.healed._tag).toBe("Applied");
    expect(r.afterHeal).toEqual(r.afterOpen);
  });

  test("a wake whose nextProbeAt no longer matches the row is stale", async () => {
    const exit = await scenario(member("owner"))(
      Effect.gen(function* () {
        yield* at("2026-12-01T09:00:00Z");
        const { fakes, layer } = yield* makeFakes([]);
        return yield* Effect.gen(function* () {
          yield* probeBook(WORKSPACE_A, BOOK, 0, null);
          const opened = yield* Ref.get(fakes.row);
          const attempt = opened.probeAttempt;
          const otherInstant = yield* probeBook(WORKSPACE_A, BOOK, attempt, "2026-12-01T11:00:00Z");
          // A refresh success heals the book while its wake is still pending.
          yield* recordRefresh(WORKSPACE_A, BOOK, refreshEvent(null));
          const healed = yield* Ref.get(fakes.row);
          const pending = yield* probeBook(WORKSPACE_A, BOOK, attempt, opened.nextProbeAt);
          return { otherInstant, healed, pending, after: yield* Ref.get(fakes.row) };
        }).pipe(Effect.provide(layer));
      }),
    );
    const r = ok(exit);
    expect(r.otherInstant._tag).toBe("Stale");
    expect(r.healed).toMatchObject({ health: "healthy", nextProbeAt: null, probeAttempt: 1 });
    expect(r.pending._tag).toBe("Stale");
    expect(r.after).toEqual(r.healed);
  });

  test("the daily safety net lists wakes due within the next day with their due instants", async () => {
    const exit = await scenario(member("owner"))(
      Effect.gen(function* () {
        yield* at("2026-12-01T09:00:00Z");
        const { fakes, layer } = yield* makeFakes([]);
        return yield* Effect.gen(function* () {
          const healthy = yield* dueProbes();
          yield* probeBook(WORKSPACE_A, BOOK, 0, null);
          const row = yield* Ref.get(fakes.row);
          return { healthy, outage: yield* dueProbes(), row };
        }).pipe(Effect.provide(layer));
      }),
    );
    const r = ok(exit);
    expect(r.healthy).toEqual([]);
    expect(r.outage).toEqual([
      {
        workspaceId: WORKSPACE_A,
        bookId: BOOK,
        probeAttempt: r.row.probeAttempt,
        dueAt: defined(r.row.nextProbeAt),
      },
    ]);
  });
});
