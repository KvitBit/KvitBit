/**
 * `oauthConsent` group handlers (http-mcp-contracts 3.5.2, 6.2-6.3; board agreement #889):
 * thin HTTP adapters over `OauthConsentService` with analytics.
 */

import { Api, CurrentPrincipal, RequestCaller } from "@kvitbit/api-contract";
import * as Effect from "effect/Effect";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";
import { OauthConsentService } from "../../auth/oauthConsentService";
import { Analytics } from "../../runtime/analytics";

export const OauthConsentGroupLive = HttpApiBuilder.group(
  Api,
  "oauthConsent",
  Effect.fnUntraced(function* (handlers) {
    const consent = yield* OauthConsentService;
    const analytics = yield* Analytics;

    return handlers
      .handle(
        "getConsent",
        Effect.fnUntraced(function* ({ params }) {
          const caller = yield* RequestCaller;
          const principal = yield* CurrentPrincipal;
          return yield* consent.getConsent(caller, principal, params.consentId);
        }),
      )
      .handle(
        "decide",
        Effect.fnUntraced(function* ({ params, payload }) {
          const caller = yield* RequestCaller;
          const principal = yield* CurrentPrincipal;
          const request = yield* HttpServerRequest.HttpServerRequest;
          const result = yield* consent.decide({
            caller,
            principal,
            request,
            consentId: params.consentId,
            payload,
          });
          yield* analytics.capture({
            event: "product_action",
            action: payload._tag === "Approve" ? "oauth_consent_approved" : "oauth_consent_denied",
            userId: principal.userId,
            channel: principal.channel,
            workspaceId: payload._tag === "Approve" ? payload.workspace : undefined,
          });
          return result;
        }),
      );
  }),
);
