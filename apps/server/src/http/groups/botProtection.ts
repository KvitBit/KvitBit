/** `botProtection` group handler (http-mcp-contracts 2.6, 3.5.1): ALTCHA v2 challenge issuance. */
import { BotProtection } from "@kvitbit/adapters/altcha";
import { AltchaChallenge, Api, RATE_LIMITS } from "@kvitbit/api-contract";
import { Unavailable } from "@kvitbit/domain/contract";
import * as Effect from "effect/Effect";
import * as HttpEffect from "effect/http/HttpEffect";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { HttpConfig } from "../config";
import { compact } from "../conventions";
import { RateLimiter } from "../edge/RateLimiter";
import { consumeRestRateLimit } from "../edge/rateLimitHeaders";
import { clientIp } from "../edge/request";

export const BotProtectionGroupLive = HttpApiBuilder.group(
  Api,
  "botProtection",
  Effect.fnUntraced(function* (handlers) {
    const botProtection = yield* BotProtection;
    const limiter = yield* RateLimiter;
    const config = yield* HttpConfig;

    return handlers.handle(
      "issueChallenge",
      Effect.fnUntraced(function* ({ params }) {
        const request = yield* HttpServerRequest.HttpServerRequest;
        const ip = clientIp(request, config);
        yield* consumeRestRateLimit(
          limiter,
          { name: "bot-challenge", rule: RATE_LIMITS.botChallenge },
          ip,
        );

        const challenge = yield* botProtection
          .issue(params.scope)
          .pipe(
            Effect.catch((error) =>
              Effect.logError("Bot challenge issue failed", error).pipe(
                Effect.andThen(
                  Effect.fail(Unavailable.make({ dependency: "database", retryAfterSeconds: 5 })),
                ),
              ),
            ),
          );

        yield* HttpEffect.appendPreResponseHandler((_req, res) =>
          res.pipe(HttpServerResponse.setHeader("cache-control", "no-store"), Effect.succeed),
        );

        // NoopBotProtection returns Option.none() -> 204 No Content so clients skip the widget.
        if (Option.isNone(challenge)) {
          return HttpServerResponse.empty({
            status: 204,
            headers: { "cache-control": "no-store" },
          });
        }

        const issued = challenge.value;
        const data =
          issued.parameters.data === undefined
            ? undefined
            : yield* Schema.decodeEffect(Schema.JsonObject)(issued.parameters.data).pipe(
                Effect.orDie,
              );
        return AltchaChallenge.make({
          parameters: {
            algorithm: issued.parameters.algorithm,
            nonce: issued.parameters.nonce,
            salt: issued.parameters.salt,
            cost: issued.parameters.cost,
            keyLength: issued.parameters.keyLength,
            keyPrefix: issued.parameters.keyPrefix,
            ...compact({
              memoryCost: issued.parameters.memoryCost,
              parallelism: issued.parameters.parallelism,
              expiresAt: issued.parameters.expiresAt,
              data,
            }),
          },
          ...compact({ signature: issued.signature }),
        });
      }),
    );
  }),
);
