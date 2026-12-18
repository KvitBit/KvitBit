import { Api, RATE_LIMITS, RequestCaller } from "@kvitbit/api-contract";
import { Caller, type InvitationToken, Workspaces } from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";
import * as Option from "effect/Option";
import { Analytics } from "../../runtime/analytics";
import { HttpConfig } from "../config";
import { RateLimiter } from "../edge/RateLimiter";
import { consumeRestRateLimit } from "../edge/rateLimitHeaders";
import { acceptLanguageLocale, clientIp } from "../edge/request";

/**
 * Shared invitation peek use case used by both `invitations.peek` and SSR preloading so
 * `Accept-Language` resolution and `Caller.invitationHolder` construction stay identical.
 */
export const peekInvitation = (input: {
  readonly workspaces: Pick<Context.Service.Shape<typeof Workspaces>, "peekInvitation">;
  readonly token: InvitationToken;
  readonly acceptLanguage: string | undefined;
}) =>
  input.workspaces.peekInvitation(
    Caller.invitationHolder({
      token: input.token,
      locale: acceptLanguageLocale(input.acceptLanguage) ?? "cs",
    }),
  );

export const InvitationsGroupLive = HttpApiBuilder.group(
  Api,
  "invitations",
  Effect.fnUntraced(function* (handlers) {
    const workspaces = yield* Workspaces;
    const limiter = yield* RateLimiter;
    const config = yield* HttpConfig;
    const analytics = yield* Analytics;

    return handlers
      .handle(
        "peek",
        Effect.fnUntraced(function* ({ params }) {
          const request = yield* HttpServerRequest.HttpServerRequest;
          const ip = clientIp(request, config);
          yield* consumeRestRateLimit(
            limiter,
            { name: "invite-peek", rule: RATE_LIMITS.invitationPeek },
            ip,
          );
          return yield* peekInvitation({
            workspaces,
            token: params.token,
            acceptLanguage: request.headers["accept-language"],
          });
        }),
      )
      .handle(
        "accept",
        Effect.fnUntraced(function* ({ params }) {
          const caller = yield* RequestCaller;
          const member = yield* workspaces.acceptInvitation(caller, params.token);
          const mine = yield* workspaces.listMine(caller);
          const summary = Option.getOrUndefined(
            Arr.findFirst(mine, (ws) => ws.id === member.workspaceId),
          );
          if (summary === undefined) {
            return yield* Effect.die(
              `accepted workspace ${member.workspaceId} missing from listMine`,
            );
          }
          yield* analytics.capture({
            event: "invitation_accepted",
            userId: member.userId,
            workspaceId: member.workspaceId,
          });
          return summary;
        }),
      );
  }),
);
