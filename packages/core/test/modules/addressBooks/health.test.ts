import { describe, expect, test } from "bun:test";
import * as EffectArray from "effect/Array";
import * as DateTime from "effect/DateTime";
import * as Str from "effect/String";
import type {
  HealthEvent,
  HealthState,
  Transition,
} from "../../../src/modules/addressBooks/health";
import { HEALTHY, transition } from "../../../src/modules/addressBooks/health";

const defined = <A>(value: A | undefined | null): A => {
  if (value === undefined || value === null) throw new Error("expected a value");
  return value;
};

const BOOK = "book-1";
const T0 = "2026-12-01T10:00:00.000Z";
const H = 3_600_000;
const plus = (hours: number) => DateTime.formatIso(DateTime.makeUnsafe(Date.parse(T0) + hours * H));

const probeFail = (reason: "timeout" | "credentials" = "timeout"): HealthEvent => ({
  _tag: "Failure",
  source: "probe",
  reason,
});
const ok: HealthEvent = { _tag: "Success", source: "probe" };

const step = (
  state: HealthState,
  event: HealthEvent,
  now: string,
  outage = "outage-a",
): Transition => transition({ bookId: BOOK, state, event, now, freshOutageId: outage });

/** Fails every scheduled probe from the opening failure at T0; returns each step. */
const failAll = (outage = "outage-a", start = T0) => {
  const steps: Transition[] = [];
  let state = step(HEALTHY, probeFail(), start, outage).next;
  steps.push({ next: state, alerts: [], schedules: null });
  while (state.health === "unstable" && state.nextProbeAt !== null) {
    const s = step(state, probeFail(), state.nextProbeAt, "unused");
    steps.push(s);
    state = s.next;
  }
  return steps;
};

describe("healthy", () => {
  test("first failure opens an outage with a fresh id and probes at +1h", () => {
    const { next, alerts, schedules } = step(HEALTHY, probeFail(), T0);
    expect(next).toMatchObject({
      health: "unstable",
      outageId: "outage-a",
      unstableSince: T0,
      consecutiveFailures: 1,
      probeAttempt: 1,
      nextProbeAt: plus(1),
    });
    expect(alerts).toEqual([]);
    expect(schedules).toBeNull();
  });

  test("a refresh failure opens the outage too", () => {
    const { next } = step(HEALTHY, { _tag: "Failure", source: "refresh", reason: "server" }, T0);
    expect(next.health).toBe("unstable");
    expect(next.lastProbeAt).toBeNull();
  });

  test("success stays healthy and resumes nothing", () => {
    const { next, schedules } = step(HEALTHY, ok, T0);
    expect(next).toEqual({ ...HEALTHY, probeAttempt: 1, lastProbeAt: T0 });
    expect(schedules).toBeNull();
  });
});

describe("unstable", () => {
  const steps = failAll();

  test("probes at +1h, +4h, +16h, then daily, capped at day 7", () => {
    expect(EffectArray.map(steps, (s) => s.next.nextProbeAt)).toEqual([
      plus(1),
      plus(4),
      plus(16),
      plus(40),
      plus(64),
      plus(88),
      plus(112),
      plus(136),
      plus(160),
      plus(168),
      plus(168 + 24),
    ]);
  });

  test("no alert before the 16h probe", () => {
    expect(EffectArray.flatMap(steps.slice(0, 3), (s) => s.alerts)).toEqual([]);
  });

  test("16h probe failure alerts once with the :16h key", () => {
    expect(steps[3]?.alerts).toEqual([
      { topic: "carddav.server_unstable", dedupeKey: `carddav:unstable:${BOOK}:outage-a:16h` },
    ]);
  });

  test("each later failed daily probe alerts with its Prague date", () => {
    expect(
      EffectArray.map(steps.slice(4, 10), (s) => EffectArray.map(s.alerts, (a) => a.dedupeKey)),
    ).toEqual(
      EffectArray.map(["12-03", "12-04", "12-05", "12-06", "12-07", "12-08"], (d) => [
        `carddav:unstable:${BOOK}:outage-a:day-2026-${d}`,
      ]),
    );
  });

  test("Prague date, not UTC, names the day", () => {
    const late = defined(steps[3]).next;
    const { alerts } = step(late, probeFail(), "2026-12-03T23:30:00.000Z");
    expect(alerts[0]?.dedupeKey).toBe(`carddav:unstable:${BOOK}:outage-a:day-2026-12-04`);
  });

  test("no success within 7 days: damaged, one damaged alert, pause schedules", () => {
    const last = defined(steps.at(-1));
    expect(last.next.health).toBe("damaged");
    expect(last.next.outageId).toBe("outage-a");
    expect(last.alerts).toEqual([
      { topic: "carddav.server_damaged", dedupeKey: `carddav:damaged:${BOOK}:outage-a` },
    ]);
    expect(last.schedules).toBe("pause");
    expect(EffectArray.filter(steps, (s) => s.schedules === "pause")).toHaveLength(1);
  });

  test("a refresh failure counts but keeps the probe schedule", () => {
    const s = defined(steps[2]).next;
    const { next, alerts } = step(
      s,
      { _tag: "Failure", source: "refresh", reason: "network" },
      plus(5),
    );
    expect(next).toEqual({ ...s, consecutiveFailures: s.consecutiveFailures + 1 });
    expect(alerts).toEqual([]);
  });

  test("success → healthy, outage cleared, nothing to resume", () => {
    const { next, schedules, alerts } = step(defined(steps[5]).next, ok, plus(70));
    expect(next).toEqual({ ...HEALTHY, probeAttempt: 7, lastProbeAt: plus(70) });
    expect(schedules).toBeNull();
    expect(alerts).toEqual([]);
  });

  test("401/403 is transient: same schedule, alert reason is the caller's", () => {
    const s = defined(steps[2]).next;
    const { next, alerts } = step(s, probeFail("credentials"), defined(s.nextProbeAt));
    expect(next.health).toBe("unstable");
    expect(alerts[0]?.topic).toBe("carddav.server_unstable");
  });
});

describe("damaged", () => {
  const damaged = defined(failAll().at(-1)).next;

  test("keeps daily probes without further alerts or pauses", () => {
    const { next, alerts, schedules } = step(damaged, probeFail(), defined(damaged.nextProbeAt));
    expect(next.health).toBe("damaged");
    expect(next.nextProbeAt).toBe(plus(168 + 48));
    expect(alerts).toEqual([]);
    expect(schedules).toBeNull();
  });

  test("success → healthy and resumes the health-paused schedules", () => {
    const { next, schedules } = step(damaged, ok, plus(200));
    expect(next).toEqual({ ...HEALTHY, probeAttempt: 12, lastProbeAt: plus(200) });
    expect(schedules).toBe("resume");
  });
});

test("every probe advances the attempt, success included; refreshes do not", () => {
  const steps = failAll();
  expect(EffectArray.map(steps, (s) => s.next.probeAttempt)).toEqual([
    1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11,
  ]);
  const healed = step(defined(steps.at(-1)).next, ok, plus(200)).next;
  expect(healed.probeAttempt).toBe(12);
  expect(step(healed, { _tag: "Success", source: "refresh" }, plus(201)).next.probeAttempt).toBe(
    12,
  );
});

test("a late probe still lands on the next scheduled point", () => {
  const opened = step(HEALTHY, probeFail(), T0).next;
  const late = step(opened, probeFail(), plus(5)).next;
  expect(late.nextProbeAt).toBe(plus(16));
});

test("a later outage gets distinct dedupe keys", () => {
  const first = failAll("outage-a");
  const healed = step(defined(first.at(-1)).next, ok, plus(300)).next;
  const second = failAll("outage-b", plus(301));
  expect(healed.outageId).toBeNull();
  const keysA = new Set(
    EffectArray.flatMap(first, (s) => EffectArray.map(s.alerts, (a) => a.dedupeKey)),
  );
  const keysB = EffectArray.flatMap(second, (s) => EffectArray.map(s.alerts, (a) => a.dedupeKey));
  expect(keysB.length).toBeGreaterThan(0);
  expect(EffectArray.filter(keysB, (k) => keysA.has(k))).toEqual([]);
  expect(EffectArray.every(keysB, (k) => Str.includes(":outage-b")(k))).toBe(true);
});
