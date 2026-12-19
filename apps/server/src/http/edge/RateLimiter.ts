/**
 * Edge rate limiter for the rules in `@kvitbit/api-contract` `RATE_LIMITS`. Counters use a trailing sliding window:
 * at most `max` admissions in any trailing `windowSeconds`. Hosted and self-hosted installs
 * keep them in Postgres (`auth.rate_limit`, keys prefixed `edge:<key>#<id>`) so every instance
 * shares them. The Better Auth limits of `/api/auth/*` are Better Auth's own.
 */

import { generateId } from "@kvitbit/adapters/auth";
import { RATE_LIMITS, type RateRule } from "@kvitbit/api-contract";
import * as Arr from "effect/Array";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as EffectRecord from "effect/Record";
import * as SqlClient from "effect/sql/SqlClient";

interface RateQuota {
  readonly limit: number;
  readonly remaining: number;
  readonly resetSeconds: number;
}

export type RateDecision =
  | ({ readonly allowed: true } & RateQuota)
  | ({ readonly allowed: false; readonly retryAfterSeconds: number } & RateQuota)
  | {
      readonly allowed: true;
      readonly limit: number;
      readonly remaining: undefined;
      readonly resetSeconds: undefined;
    };

export interface RateLimiterService {
  /**
   * Counts one request for `key` under `rule`. A store failure admits the request (logged):
   * remaining and reset are unknown until a counter is available.
   */
  readonly consume: (key: string, rule: RateRule) => Effect.Effect<RateDecision>;
}

export class RateLimiter extends Context.Service<RateLimiter, RateLimiterService>()(
  "@kvitbit/server/http/edge/RateLimiter",
) {}

const MAX_EDGE_WINDOW_MS =
  Math.max(...Arr.map(EffectRecord.values(RATE_LIMITS), (rule) => rule.windowSeconds)) * 1000;
const IDLE_PRUNE_LIMIT = 100;

const retryAfterFrom = (oldestAdmissionMs: number, windowMs: number, now: number): number =>
  Math.max(1, Math.ceil((oldestAdmissionMs + windowMs - now) / 1000));

const admitted = (
  rule: RateRule,
  admissionCount: number,
  oldest: number,
  now: number,
): RateDecision => ({
  allowed: true,
  limit: rule.max,
  remaining: rule.max - admissionCount,
  resetSeconds: retryAfterFrom(oldest, rule.windowSeconds * 1000, now),
});

const denied = (rule: RateRule, oldest: number, now: number): RateDecision => {
  const resetSeconds = retryAfterFrom(oldest, rule.windowSeconds * 1000, now);
  return {
    allowed: false,
    limit: rule.max,
    remaining: 0,
    resetSeconds,
    retryAfterSeconds: resetSeconds,
  };
};

/** Process-local trailing sliding-window counters (tests, single-node fallback). */
export const RateLimiterMemory: Layer.Layer<RateLimiter> = Layer.sync(RateLimiter, () => {
  const admissions = new Map<string, Array<number>>();
  return RateLimiter.of({
    consume: Effect.fn("RateLimiter.consume")((key, rule) =>
      Effect.map(Clock.currentTimeMillis, (now) => {
        const windowMs = rule.windowSeconds * 1000;
        const cutoff = now - windowMs;
        const existing = admissions.get(key) ?? [];
        const live = Arr.filter(existing, (ts) => ts > cutoff);
        if (live.length < rule.max) {
          live.push(now);
          admissions.set(key, live);
          return admitted(rule, live.length, live[0] ?? now, now);
        }
        if (live.length === 0) {
          admissions.delete(key);
        } else {
          admissions.set(key, live);
        }
        const oldest = live[Math.max(0, live.length - rule.max)] ?? now;
        return denied(rule, oldest, now);
      }),
    ),
  });
});

/**
 * Shared trailing sliding-window counters in `public.rate_limit_events` (`scope = 'edge'`):
 * one admission row per accepted request (`<key>#<id>`), serialized per key with a
 * transaction-scoped advisory lock. Expired rows for the current key and a bounded batch of
 * expired idle edge rows are pruned in the same transaction; refused requests write nothing.
 */
export const RateLimiterSql: Layer.Layer<RateLimiter, never, SqlClient.SqlClient> = Layer.effect(
  RateLimiter,
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    return RateLimiter.of({
      consume: Effect.fn("RateLimiter.consume")((key, rule) =>
        sql
          .withTransaction(
            Effect.gen(function* () {
              const lockKey = `edge:${key}`;
              const prefix = `${key}#`;
              const windowMs = rule.windowSeconds * 1000;
              yield* sql`select pg_advisory_xact_lock(hashtextextended(${lockKey}, 0))`;
              // Read the clock after acquiring the lock so requests that waited observe
              // admissions that expired meanwhile.
              const now = yield* Clock.currentTimeMillis;
              const cutoff = now - windowMs;
              const idleCutoff = now - Math.max(windowMs, MAX_EDGE_WINDOW_MS);
              yield* sql`
                delete from rate_limit_events
                where scope = 'edge'
                  and starts_with(bucket, ${prefix})
                  and window_start_ms <= ${cutoff}`;
              yield* sql`
                delete from rate_limit_events
                where (scope, bucket) in (
                  select scope, bucket from rate_limit_events
                  where scope = 'edge' and window_start_ms <= ${idleCutoff}
                  limit ${IDLE_PRUNE_LIMIT}
                )`;
              const live = yield* sql<{ window_start_ms: string | number }>`
                select window_start_ms from rate_limit_events
                where scope = 'edge'
                  and starts_with(bucket, ${prefix})
                order by window_start_ms asc`;
              if (live.length < rule.max) {
                yield* sql`
                  insert into rate_limit_events (scope, bucket, count, window_start_ms)
                  values ('edge', ${`${prefix}${generateId()}`}, 1, ${now})`;
                return admitted(
                  rule,
                  live.length + 1,
                  Number(live[0]?.window_start_ms ?? now),
                  now,
                );
              }
              const oldest = Number(
                live[Math.max(0, live.length - rule.max)]?.window_start_ms ?? now,
              );
              return denied(rule, oldest, now);
            }),
          )
          .pipe(
            Effect.catchCause((cause) =>
              Effect.as(
                Effect.logWarning("edge rate limiter unavailable; admitting request", cause),
                {
                  allowed: true,
                  limit: rule.max,
                  remaining: undefined,
                  resetSeconds: undefined,
                } as const,
              ),
            ),
          ),
      ),
    });
  }),
);
