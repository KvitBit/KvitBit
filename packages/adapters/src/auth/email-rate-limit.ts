/**
 * Per-email rate limit for the bot-protected Better Auth endpoints (http-mcp-contracts
 * section 2.5: 5 per minute per email). Better Auth's own `rateLimit` keys by IP only, so this
 * limiter shares its `auth.rate_limit` table under `email:`-prefixed keys.
 *
 * One allowance per normalized address covers all the protected routes, over a sliding
 * window: at most `max` admissions in any trailing `windowSeconds`. Each admission is its own
 * row (`key` = `email:<address>#<id>`, `last_request` = admission time in epoch ms). A
 * transaction-scoped advisory lock on the address serializes concurrent requests for it, so
 * counting and inserting are atomic; the address's expired rows are deleted in the same
 * transaction, and a refused request writes nothing.
 */
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import * as SqlClient from "effect/sql/SqlClient";
import { generateId } from "./ids";

export interface EmailRateLimitRule {
  readonly windowSeconds: number;
  readonly max: number;
}

export const EMAIL_RATE_LIMIT: EmailRateLimitRule = { windowSeconds: 60, max: 5 };

export class EmailRateLimitUnavailable extends Schema.TaggedError<
  EmailRateLimitUnavailable,
  { readonly brand: unique symbol }
>()("EmailRateLimitUnavailable", { cause: Schema.optionalKey(Schema.Unknown) }) {}

export type EmailRateLimitDecision =
  | { readonly allowed: true }
  | { readonly allowed: false; readonly retryAfterSeconds: number };

export interface EmailRateLimiter {
  /** Counts one request for `email` and says whether it is within the limit. */
  readonly consume: (
    email: string,
  ) => Effect.Effect<EmailRateLimitDecision, EmailRateLimitUnavailable>;
}

/** Address key: the trimmed, lowercased address; admission rows extend it with `#<id>`. */
export const emailRateLimitKey = (email: string): string =>
  `email:${Str.toLowerCase(Str.trim(email))}`;

/** Rolling per-email limiter over `public.rate_limit_events` (`scope = 'email'`). */
export const makeEmailRateLimiter = (
  rule: EmailRateLimitRule = EMAIL_RATE_LIMIT,
): Effect.Effect<EmailRateLimiter, never, SqlClient.SqlClient> =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const windowMs = rule.windowSeconds * 1000;
    const consume = Effect.fn("EmailRateLimiter.consume")((email: string) =>
      sql
        .withTransaction(
          Effect.gen(function* () {
            const address = emailRateLimitKey(email);
            const prefix = `${address}#`;
            yield* sql`select pg_advisory_xact_lock(hashtextextended(${address}, 0))`;
            // Read the clock only once the lock is held: a request that waited for it must see
            // the admissions that expired meanwhile.
            const now = yield* Clock.currentTimeMillis;
            yield* sql`
              delete from rate_limit_events
              where scope = 'email'
                and starts_with(bucket, ${prefix})
                and window_start_ms <= ${now - windowMs}`;
            const live = yield* sql<{ window_start_ms: number | string }>`
              select window_start_ms from rate_limit_events
              where scope = 'email'
                and starts_with(bucket, ${prefix})
              order by window_start_ms asc`;
            if (live.length < rule.max) {
              yield* sql`
                insert into rate_limit_events (scope, bucket, count, window_start_ms)
                values ('email', ${`${prefix}${generateId()}`}, 1, ${now})`;
              return { allowed: true } as const;
            }
            // Free again when the oldest admission still in the window leaves it.
            const oldest = Number(live.at(live.length - rule.max)?.window_start_ms ?? now);
            return {
              allowed: false,
              retryAfterSeconds: Math.max(1, Math.ceil((oldest + windowMs - now) / 1000)),
            } as const;
          }),
        )
        .pipe(Effect.mapError((cause) => EmailRateLimitUnavailable.make({ cause }))),
    );
    return { consume };
  });
