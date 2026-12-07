import { describe, expect, test } from "bun:test";
import * as PgliteClient from "@effect/sql-pglite/PgliteClient";
import {
  type CronJob,
  CurrentScheduledTime,
  cronJobs,
  cronLayer,
  cronSpecs,
  cronsLayer,
  parseCron,
  selfHostedRunnerLayer,
  testRunnerLayer,
} from "@kvitbit/adapters/jobs";
import * as Arr from "effect/Array";
import * as Cron from "effect/Cron";
import * as SqlMessageStorage from "effect/cluster/SqlMessageStorage";
import * as SqlRunnerStorage from "effect/cluster/SqlRunnerStorage";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as References from "effect/References";
import * as Result from "effect/Result";
import * as Str from "effect/String";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";

const nextAfter = (job: CronJob, iso: string): string =>
  Cron.next(parseCron(cronSpecs[job]), DateTime.toDateUtc(DateTime.makeUnsafe(iso))).toISOString();

const sequenceAfter = (job: CronJob, iso: string, count: number): ReadonlyArray<string> => {
  const out: string[] = [];
  for (const date of Cron.sequence(
    parseCron(cronSpecs[job]),
    DateTime.toDateUtc(DateTime.makeUnsafe(iso)),
  )) {
    out.push(date.toISOString());
    if (out.length === count) break;
  }
  return out;
};

describe("cron table", () => {
  test("every row parses and names are unique kvitbit/ names", () => {
    const names = Arr.map(cronJobs, (job) => cronSpecs[job].name);
    expect(new Set(names).size).toBe(names.length);
    for (const job of cronJobs) {
      const spec = cronSpecs[job];
      expect(Str.startsWith("kvitbit/")(spec.name)).toBe(true);
      Cron.parse(spec.expression, spec.timeZone).pipe(Result.isSuccess, expect).toBe(true);
      spec.skipIfOlderThan.pipe(Duration.toMillis, expect).toBeGreaterThan(0);
    }
  });

  test("names and schedules match core-ports 7.3", () => {
    expect(cronSpecs.recurringSweep).toMatchObject({
      name: "kvitbit/recurring-sweep",
      expression: "5 0 * * *",
      timeZone: "Europe/Prague",
    });
    expect(cronSpecs.cnbFixing).toMatchObject({
      name: "kvitbit/cnb-fixing",
      expression: "45 14-17 * * 1-5",
      timeZone: "Europe/Prague",
    });
    expect(cronSpecs.outboxReconcile).toMatchObject({
      name: "kvitbit/outbox-reconcile",
      expression: "0 */6 * * *",
      timeZone: "UTC",
    });
    expect(cronSpecs.addressBookProbe).toMatchObject({
      name: "kvitbit/address-book-probe",
      expression: "15 4 * * *",
      timeZone: "Europe/Prague",
    });
    expect(cronSpecs.housekeeping).toMatchObject({
      name: "kvitbit/housekeeping",
      expression: "30 3 * * *",
      timeZone: "Europe/Prague",
    });
    cronSpecs.recurringSweep.skipIfOlderThan.pipe(Duration.toMillis, expect).toBe(6 * 3_600_000);
    cronSpecs.outboxReconcile.skipIfOlderThan.pipe(Duration.toMillis, expect).toBe(6 * 3_600_000);
    cronSpecs.housekeeping.skipIfOlderThan.pipe(Duration.toMillis, expect).toBe(6 * 3_600_000);
    cronSpecs.addressBookProbe.skipIfOlderThan.pipe(Duration.toMillis, expect).toBe(6 * 3_600_000);
  });

  test("reminder sweep stays at 08:00 Prague across both 2026 DST switches", () => {
    // CET (UTC+1) before 29 March, CEST (UTC+2) after; back to CET on 25 October.
    expect(sequenceAfter("reminderSweep", "2026-03-27T12:00:00Z", 3)).toEqual([
      "2026-03-28T07:00:00.000Z",
      "2026-03-29T06:00:00.000Z",
      "2026-03-30T06:00:00.000Z",
    ]);
    expect(sequenceAfter("reminderSweep", "2026-10-24T12:00:00Z", 2)).toEqual([
      "2026-10-25T07:00:00.000Z",
      "2026-10-26T07:00:00.000Z",
    ]);
  });

  test("housekeeping 03:30 Prague on spring-forward and fall-back days", () => {
    expect(nextAfter("housekeeping", "2026-03-28T12:00:00Z")).toBe("2026-03-29T01:30:00.000Z");
    expect(nextAfter("housekeeping", "2026-10-24T12:00:00Z")).toBe("2026-10-25T02:30:00.000Z");
  });

  test("CNB warm-up retries hourly on weekdays and skips the weekend", () => {
    expect(sequenceAfter("cnbFixing", "2026-03-27T12:00:00Z", 5)).toEqual([
      "2026-03-27T13:45:00.000Z", // Fri 14:45 CET
      "2026-03-27T14:45:00.000Z",
      "2026-03-27T15:45:00.000Z",
      "2026-03-27T16:45:00.000Z", // Fri 17:45 CET, last attempt
      "2026-03-30T12:45:00.000Z", // Mon 14:45 CEST
    ]);
  });

  test("outbox reconcile runs every 6 hours UTC; the probe safety net daily at 04:15 Prague", () => {
    expect(sequenceAfter("outboxReconcile", "2026-05-01T10:07:30Z", 3)).toEqual([
      "2026-05-01T12:00:00.000Z",
      "2026-05-01T18:00:00.000Z",
      "2026-05-02T00:00:00.000Z",
    ]);
    // CET before the spring switch, CEST after it.
    expect(sequenceAfter("addressBookProbe", "2026-03-28T12:00:00Z", 2)).toEqual([
      "2026-03-29T02:15:00.000Z",
      "2026-03-30T02:15:00.000Z",
    ]);
    expect(nextAfter("addressBookProbe", "2026-03-27T12:00:00Z")).toBe("2026-03-28T03:15:00.000Z");
  });

  test("recurring sweep is a daily 00:05 Prague safety net across both 2026 DST switches", () => {
    expect(nextAfter("recurringSweep", "2026-05-01T10:07:30Z")).toBe("2026-05-01T22:05:00.000Z");
    expect(sequenceAfter("recurringSweep", "2026-03-28T12:00:00Z", 2)).toEqual([
      "2026-03-28T23:05:00.000Z", // 29 March 00:05 CET
      "2026-03-29T22:05:00.000Z", // 30 March 00:05 CEST
    ]);
    expect(sequenceAfter("recurringSweep", "2026-10-24T12:00:00Z", 2)).toEqual([
      "2026-10-24T22:05:00.000Z", // 25 October 00:05 CEST
      "2026-10-25T23:05:00.000Z", // 26 October 00:05 CET
    ]);
  });
});

describe("cron layers on the memory runner", () => {
  // Just before the 06:00 UTC outbox reconcile; its next tick is 12:00 UTC.
  const START = Date.parse("2026-05-01T05:30:30Z");

  const runWithClock = <A, E>(effect: Effect.Effect<A, E>, start = START) =>
    Effect.runPromise(
      Effect.gen(function* () {
        yield* TestClock.setTime(start);
        return yield* effect;
      }).pipe(
        Effect.provide(TestClock.layer()),
        Effect.provideService(References.MinimumLogLevel, "Error"),
      ),
    );

  const STEPS_PER_MINUTE = { "10 seconds": 6, "1 minute": 1, "10 minutes": 0.1 } as const;
  const advance = (minutes: number, step: keyof typeof STEPS_PER_MINUTE = "10 seconds") =>
    Effect.gen(function* () {
      const steps = Math.ceil(minutes * STEPS_PER_MINUTE[step]);
      for (let i = 0; i < steps; i++) {
        yield* TestClock.adjust(step);
        yield* Effect.yieldNow;
      }
    });

  test("an injected handler runs when its cron fires and sees CurrentScheduledTime", async () => {
    const fired = await runWithClock(
      Effect.gen(function* () {
        const seen = yield* Ref.make<ReadonlyArray<string>>([]);
        const handler = Effect.gen(function* () {
          const at = yield* CurrentScheduledTime;
          yield* Ref.update(seen, (xs) => [...xs, DateTime.formatIso(at)]);
        });
        yield* Effect.scoped(
          Effect.gen(function* () {
            yield* Layer.build(
              cronLayer("outboxReconcile", handler).pipe(Layer.provide(testRunnerLayer)),
            );
            yield* advance(400, "10 minutes");
          }),
        );
        return yield* Ref.get(seen);
      }),
    );
    expect(fired.slice(0, 2)).toEqual(["2026-05-01T06:00:00.000Z", "2026-05-01T12:00:00.000Z"]);
  });

  test("the recurring safety-net sweep fires once at 00:05 Prague", async () => {
    const fired = await runWithClock(
      Effect.gen(function* () {
        const seen = yield* Ref.make<ReadonlyArray<string>>([]);
        const handler = Effect.gen(function* () {
          const at = yield* CurrentScheduledTime;
          yield* Ref.update(seen, (xs) => [...xs, DateTime.formatIso(at)]);
        });
        yield* Effect.scoped(
          Effect.gen(function* () {
            yield* Layer.build(
              cronLayer("recurringSweep", handler).pipe(Layer.provide(testRunnerLayer)),
            );
            yield* advance(30, "1 minute");
          }),
        );
        return yield* Ref.get(seen);
      }),
      Date.parse("2026-05-03T21:50:30Z"), // 23:50:30 CEST
    );
    expect(fired).toEqual(["2026-05-03T22:05:00.000Z"]);
  });

  test("cronsLayer registers every job; a failing handler does not stop the schedule", async () => {
    // Mon 4 May 2026 (CEST): 03:29:30 Prague -> 14:46 Prague covers every job but the 00:05
    // recurring safety net (its own test above) once at least.
    const counts = await runWithClock(
      Effect.gen(function* () {
        const hits = yield* Ref.make<Record<string, number>>({});
        const hit = (job: CronJob) => Ref.update(hits, (m) => ({ ...m, [job]: (m[job] ?? 0) + 1 }));
        // Handlers with different error types: cronsLayer infers the union.
        const handlers = {
          recurringSweep: hit("recurringSweep"),
          reminderSweep: Effect.andThen(
            hit("reminderSweep"),
            Effect.fail({ _tag: "TestFailure" } as const),
          ),
          cnbFixing: hit("cnbFixing"),
          outboxReconcile: Effect.andThen(hit("outboxReconcile"), Effect.fail("boom" as const)),
          housekeeping: Effect.andThen(hit("housekeeping"), Effect.die("defect")),
          addressBookProbe: hit("addressBookProbe"),
        };
        yield* Effect.scoped(
          Effect.gen(function* () {
            yield* Layer.build(cronsLayer(handlers).pipe(Layer.provide(testRunnerLayer)));
            yield* advance(11 * 60 + 17, "1 minute");
          }),
        );
        return yield* Ref.get(hits);
      }),
      Date.parse("2026-05-04T01:29:30Z"),
    );
    expect(counts).toEqual({
      housekeeping: 1, // 03:30
      reminderSweep: 1, // 08:00
      cnbFixing: 1, // 14:45
      addressBookProbe: 1, // 04:15
      outboxReconcile: 2, // 08:00 and 14:00 (06:00Z, 12:00Z), once each despite failing
    });
  }, 60_000);

  const runtimeRoleSql = Layer.effectDiscard(
    Effect.gen(function* () {
      // Owner applies the cluster migrations at deploy, then the process runs as a DML-only role.
      const sql = yield* SqlClient.SqlClient;
      yield* sql`CREATE ROLE jobs_runtime`;
      yield* sql`GRANT USAGE ON SCHEMA public TO jobs_runtime`;
      yield* sql`GRANT SELECT, INSERT, UPDATE, DELETE ON cluster_messages, cluster_replies, cluster_runners, cluster_locks TO jobs_runtime`;
      yield* sql`GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO jobs_runtime`;
      yield* sql`SET ROLE jobs_runtime`;
      const [who] = yield* sql<{ readonly user: string }>`SELECT current_user AS user`;
      if (who?.user !== "jobs_runtime") return yield* Effect.die(`running as ${who?.user}`);
    }),
  ).pipe(
    // Fresh layers, not the shared constant, so memoization cannot hide a second migration run.
    Layer.provide(
      Layer.merge(SqlMessageStorage.layerMigrations({}), SqlRunnerStorage.layerMigrations({})),
    ),
  );

  const firesOnPglite = (runner: Layer.Layer<SqlClient.SqlClient>) =>
    runWithClock(
      Effect.gen(function* () {
        const seen = yield* Ref.make(0);
        yield* Effect.scoped(
          Effect.gen(function* () {
            yield* Layer.build(
              cronLayer(
                "outboxReconcile",
                Ref.update(seen, (n) => n + 1),
              ).pipe(Layer.provide(selfHostedRunnerLayer()), Layer.orDie, Layer.provide(runner)),
            );
            yield* advance(400, "10 minutes");
          }),
        );
        return yield* Ref.get(seen);
      }),
    );

  test("selfHostedRunnerLayer runs as a DML-only role after deploy migrations (S5)", async () => {
    const pglite = PgliteClient.layer().pipe(Layer.orDie);
    const fired = await firesOnPglite(Layer.provideMerge(runtimeRoleSql, pglite).pipe(Layer.orDie));
    expect(fired).toBe(2); // 06:00 and 12:00 UTC
  }, 60_000);

  test("selfHostedRunnerLayer with startup migrations fires on a fresh database", async () => {
    const pglite = PgliteClient.layer().pipe(Layer.orDie);
    const fired = await runWithClock(
      Effect.gen(function* () {
        const seen = yield* Ref.make(0);
        yield* Effect.scoped(
          Effect.gen(function* () {
            yield* Layer.build(
              cronLayer(
                "outboxReconcile",
                Ref.update(seen, (n) => n + 1),
              ).pipe(
                Layer.provide(selfHostedRunnerLayer({ migrations: "startup" })),
                Layer.orDie,
                Layer.provide(pglite),
              ),
            );
            yield* advance(400, "10 minutes");
          }),
        );
        return yield* Ref.get(seen);
      }),
    );
    expect(fired).toBe(2);
  }, 60_000);
});
