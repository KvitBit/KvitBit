/** `taxProfile` group handlers: the Workspace's Tax Profile, saved by revision (`If-Match: "0"` creates). */

import { Api, RequestCaller } from "@kvitbit/api-contract";
import { TaxProfiles } from "@kvitbit/domain/contract";
import * as Effect from "effect/Effect";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";
import { withRevision, withRevisionTag } from "../conventions";

export const TaxProfileGroupLive = HttpApiBuilder.group(
  Api,
  "taxProfile",
  Effect.fnUntraced(function* (handlers) {
    const taxProfiles = yield* TaxProfiles;
    return handlers
      .handle("defaults", () => Effect.flatMap(RequestCaller, taxProfiles.defaults))
      .handle("get", () =>
        Effect.flatMap(RequestCaller, (caller) =>
          Effect.flatMap(taxProfiles.get(caller), withRevisionTag),
        ),
      )
      .handle("save", ({ headers, payload }) =>
        Effect.flatMap(RequestCaller, (caller) =>
          withRevision(headers["if-match"], (expectedRevision) =>
            taxProfiles.save(caller, payload, expectedRevision),
          ).pipe(Effect.flatMap(withRevisionTag)),
        ),
      );
  }),
);
