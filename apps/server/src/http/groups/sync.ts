/** `sync` group handlers (http-mcp-contracts 3.5.10): the Workspace change feed. */

import { Api, RequestCaller } from "@kvitbit/api-contract";
import { Sync } from "@kvitbit/domain/contract";
import * as Effect from "effect/Effect";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";
import { compact, conditionalGet } from "../conventions";

export const SyncGroupLive = HttpApiBuilder.group(
  Api,
  "sync",
  Effect.fnUntraced(function* (handlers) {
    const sync = yield* Sync;
    return handlers.handle(
      "changes",
      Effect.fnUntraced(function* ({ query }) {
        const caller = yield* RequestCaller;
        const { collection, ...rest } = query;
        // Validates the cursor before any 304.
        const page = yield* sync.changes(caller, compact({ ...rest, collections: collection }));
        yield* conditionalGet(page.tag);
        return page;
      }),
    );
  }),
);
