/**
 * `cliAuth` group handlers: thin HTTP adapters over `CliAuthService` with rate limiting and
 * analytics (ADR-0017).
 */

import { Api, CurrentPrincipal, RATE_LIMITS, RequestCaller } from "@kvitbit/api-contract";
import * as Effect from "effect/Effect";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";
import { CliAuthService } from "../../auth/cliAuthService";
import { Analytics } from "../../runtime/analytics";
import { HttpConfig } from "../config";
import { RateLimiter } from "../edge/RateLimiter";
import { consumeRestRateLimit } from "../edge/rateLimitHeaders";
import { clientIp } from "../edge/request";

export const CliAuthGroupLive = HttpApiBuilder.group(
  Api,
  "cliAuth",
  Effect.fnUntraced(function* (handlers) {
    const cliAuth = yield* CliAuthService;
    const limiter = yield* RateLimiter;
    const config = yield* HttpConfig;
    const analytics = yield* Analytics;

    return handlers
      .handle(
        "start",
        Effect.fnUntraced(function* ({ payload }) {
          const request = yield* HttpServerRequest.HttpServerRequest;
          yield* consumeRestRateLimit(
            limiter,
            { name: "cli-auth-start", rule: RATE_LIMITS.cliAuthStart },
            clientIp(request, config),
          );
          return yield* cliAuth.start(payload.deviceName);
        }),
      )
      .handle(
        "poll",
        Effect.fnUntraced(function* ({ payload }) {
          const request = yield* HttpServerRequest.HttpServerRequest;
          yield* consumeRestRateLimit(
            limiter,
            { name: "cli-auth-poll", rule: RATE_LIMITS.cliAuthPoll },
            clientIp(request, config),
          );
          return yield* cliAuth.poll(payload.pollToken);
        }),
      )
      .handle(
        "getSession",
        Effect.fnUntraced(function* ({ params }) {
          const caller = yield* RequestCaller;
          return yield* cliAuth.getSession(caller, params.token);
        }),
      )
      .handle(
        "decide",
        Effect.fnUntraced(function* ({ params, payload }) {
          const caller = yield* RequestCaller;
          const principal = yield* CurrentPrincipal;
          const result = yield* cliAuth.decide(caller, principal.channel, params.token, payload);
          if (result._tag === "Denied") return result;
          yield* analytics.capture({
            event: "api_key_created",
            userId: result.userId,
            workspaceId: result.workspaceId,
            access: result.access,
          });
          return {
            _tag: "Approved" as const,
            workspaceId: result.workspaceId,
            workspaceName: result.workspaceName,
            keyName: result.keyName,
          };
        }),
      )
      .handle(
        "whoami",
        Effect.fnUntraced(function* () {
          const principal = yield* CurrentPrincipal;
          return yield* cliAuth.whoami(principal);
        }),
      )
      .handle(
        "revoke",
        Effect.fnUntraced(function* () {
          const principal = yield* CurrentPrincipal;
          const account = yield* RequestCaller;
          const revoked = yield* cliAuth.revoke(account, principal);
          yield* analytics.capture({
            event: "api_key_revoked",
            userId: revoked.userId,
            workspaceId: revoked.workspaceId,
            access: revoked.access,
          });
        }),
      );
  }),
);
