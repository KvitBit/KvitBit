/**
 * Exact-time waits for scheduled workflows. A durable clock persists a `cluster_messages` row
 * with `deliver_at = dueAt`, which the worker's deliver_at wakeup driver releases on time.
 */
import * as Clock from "effect/Clock";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Activity from "effect/workflow/Activity";
import * as DurableClock from "effect/workflow/DurableClock";

/**
 * Suspends the current workflow until `dueAtMs` (epoch ms). The remaining delay is journaled as
 * an activity so a replay after the wake reuses it, and the clock is always durable (no
 * in-memory sleep). A past `dueAtMs` returns at once.
 */
export const sleepUntil = Effect.fn("sleepUntil")(function* (name: string, dueAtMs: number) {
  const remainingMs = yield* Activity.make({
    name: `${name}/remaining`,
    success: Schema.Finite,
    execute: Effect.map(Clock.currentTimeMillis, (nowMs) => Math.max(0, dueAtMs - nowMs)),
  });
  if (remainingMs <= 0) return;
  yield* DurableClock.sleep({
    name,
    duration: Duration.millis(remainingMs),
    inMemoryThreshold: Duration.zero,
  });
});

/**
 * Retries a wake step's typed failures (a Neon resume, a dropped connection) for about a minute
 * before the activity dies. Wake steps are idempotent behind their own guards. A step that still
 * fails ends its execution; housekeeping prunes it after 24 h and the daily safety net restarts it.
 */
export const retryWakeStep = <A, E, R>(step: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> =>
  Effect.retry(step, { times: 5, schedule: Schedule.exponential("2 seconds") });
