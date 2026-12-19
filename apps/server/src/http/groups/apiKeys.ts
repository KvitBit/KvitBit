/**
 * `apiKeys` group handlers (http-mcp-contracts 2.2 & 3.5.3): thin HTTP adapters over
 * `ApiKeysService` with Location header and analytics.
 */

import { API_PREFIX, Api, CurrentPrincipal } from "@kvitbit/api-contract";
import * as Effect from "effect/Effect";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";
import { ApiKeysService } from "../../auth/apiKeysService";
import { Analytics } from "../../runtime/analytics";
import { setLocation } from "../conventions";
import { authorizeMember } from "./credentials/helpers";

export const ApiKeysGroupLive = HttpApiBuilder.group(
  Api,
  "apiKeys",
  Effect.fnUntraced(function* (handlers) {
    const apiKeys = yield* ApiKeysService;
    const analytics = yield* Analytics;

    return handlers
      .handle(
        "listApiKeys",
        Effect.fnUntraced(function* () {
          const caller = yield* authorizeMember("apiKey.manage");
          return yield* apiKeys.list(caller);
        }),
      )
      .handle(
        "createApiKey",
        Effect.fnUntraced(function* ({ params, payload }) {
          const caller = yield* authorizeMember("apiKey.manage");
          const principal = yield* CurrentPrincipal;
          const created = yield* apiKeys.create(caller, principal, payload);
          yield* setLocation(
            `${API_PREFIX}/workspaces/${params.workspaceId}/api-keys/${created.key.id}`,
          );
          yield* analytics.capture({
            event: "api_key_created",
            userId: caller.userId,
            workspaceId: caller.workspaceId,
            access: created.key.access,
          });
          return created;
        }),
      )
      .handle(
        "revokeApiKey",
        Effect.fnUntraced(function* ({ params }) {
          const caller = yield* authorizeMember("apiKey.manage");
          const revokedAccess = yield* apiKeys.revoke(caller, params.keyId);
          yield* analytics.capture({
            event: "api_key_revoked",
            userId: caller.userId,
            workspaceId: caller.workspaceId,
            access: revokedAccess,
          });
        }),
      );
  }),
);
