/**
 * `me` group handlers (http-mcp-contracts 3.5.2, rule T5): thin HTTP adapters over `MeService`
 * with optimistic concurrency (`If-Match` -> 428 / 412, `ETag` via `Revisioned`).
 */

import { Api, CurrentPrincipal } from "@kvitbit/api-contract";
import * as Effect from "effect/Effect";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";
import { MeService } from "../../auth/meService";
import { withRevision, withRevisionTag } from "../conventions";

export const MeGroupLive = HttpApiBuilder.group(
  Api,
  "me",
  Effect.fnUntraced(function* (handlers) {
    const me = yield* MeService;

    return handlers
      .handle(
        "getPreferences",
        Effect.fnUntraced(function* () {
          const principal = yield* CurrentPrincipal;
          return yield* Effect.flatMap(me.getPreferences(principal.userId), withRevisionTag);
        }),
      )
      .handle(
        "updatePreferences",
        Effect.fnUntraced(function* ({ headers, payload }) {
          const principal = yield* CurrentPrincipal;
          return yield* withRevision(headers["if-match"], (expectedRevision) =>
            me.updatePreferences(principal.userId, payload, expectedRevision),
          ).pipe(
            Effect.flatMap(withRevisionTag),
            Effect.catchTag("Conflict", (e) => Effect.die(e)),
          );
        }),
      );
  }),
);
