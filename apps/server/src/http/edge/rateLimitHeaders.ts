import { RateLimited } from "@kvitbit/api-contract";
import * as Effect from "effect/Effect";
import * as HttpEffect from "effect/http/HttpEffect";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import type { RateDecision, RateLimiterShape, RateRule } from "./RateLimiter";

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
    "cache-control": "no-store",
    ratelimit: `"${name}";a=${decision.remaining};w=${decision.resetSeconds}`,
    "ratelimit-policy": `"${name}";q=${decision.limit};w=${rule.windowSeconds}`,
  };
  yield* HttpEffect.appendPreResponseHandler((_request, response) =>
    Effect.succeed(HttpServerResponse.setHeaders(response, headers)),
  );
});

export const consumeRestRateLimit = Effect.fnUntraced(function* (
  limiter: RateLimiterShape,
  policy: RatePolicy,
  subject: string,
) {
  const decision = yield* limiter.consume(`${policy.name}:${subject}`, policy.rule);
  yield* publishRateLimit({ ...policy, decision });
  if (!decision.allowed) {
    return yield* RateLimited.make({ retryAfterSeconds: decision.retryAfterSeconds });
  }
});
