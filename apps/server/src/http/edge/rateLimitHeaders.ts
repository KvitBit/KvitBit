import { RateLimited, type RateRule } from "@kvitbit/api-contract";
import * as Effect from "effect/Effect";
import * as HttpEffect from "effect/http/HttpEffect";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import type { RateDecision, RateLimiterService } from "./RateLimiter";

export interface RatePolicy {
  readonly name: string;
  readonly rule: RateRule;
}

export interface CheckedRatePolicy extends RatePolicy {
  readonly decision: RateDecision;
}

export const publishRateLimit = Effect.fnUntraced(function* ({
  name,
  rule,
  decision,
}: CheckedRatePolicy) {
  if (decision.remaining === undefined) return;
  const headers = {
    ratelimit: `"${name}";a=${decision.remaining};w=${decision.resetSeconds}`,
    "ratelimit-policy": `"${name}";q=${decision.limit};w=${rule.windowSeconds}`,
  };
  yield* HttpEffect.appendPreResponseHandler((_request, response) => {
    const withQuota = HttpServerResponse.setHeaders(response, headers);
    return Effect.succeed(
      response.status === 429 || response.headers["cache-control"] === undefined
        ? HttpServerResponse.setHeader(withQuota, "cache-control", "no-store")
        : withQuota,
    );
  });
});

export const consumeRestRateLimit = Effect.fnUntraced(function* (
  limiter: RateLimiterService,
  policy: RatePolicy,
  subject: string,
) {
  const decision = yield* limiter.consume(`${policy.name}:${subject}`, policy.rule);
  yield* publishRateLimit({ ...policy, decision });
  if (!decision.allowed) {
    return yield* RateLimited.make({ retryAfterSeconds: decision.retryAfterSeconds });
  }
});
