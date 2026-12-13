/** `sync` group handlers (http-mcp-contracts 3.5.5): the Workspace change feed. */

import { Api, RequestCaller } from "@kvitbit/api-contract";
import { Sync } from "@kvitbit/domain/contract";
import * as Effect from "effect/Effect";
import * as HttpEffect from "effect/http/HttpEffect";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";
import { SyncBroadcaster } from "../../runtime/syncBroadcaster";
import { compact, conditionalGet } from "../conventions";
import { changeStream, recheckFactory } from "./changeStream";

export const SyncGroupLive = HttpApiBuilder.group(
  Api,
  "sync",
  Effect.fnUntraced(function* (handlers) {
    const sync = yield* Sync;
    const broadcaster = yield* SyncBroadcaster;
    const makeRecheck = yield* recheckFactory;
    return handlers
      .handle(
        "changes",
        Effect.fnUntraced(function* ({ query }) {
          const caller = yield* RequestCaller;
          const { collection, ...rest } = query;
          // Validates the cursor before any 304.
          const page = yield* sync.changes(caller, compact({ ...rest, collections: collection }));
          yield* conditionalGet(page.tag);
          return page;
        }),
      )
      .handle(
        "subscribeChanges",
        Effect.fnUntraced(function* ({ params, query, request }) {
          const caller = yield* RequestCaller;
          // Register first so a commit between the probe and the first body pull is buffered.
          const subscription = yield* broadcaster.subscribe(params.workspaceId);
          const cursor = query.cursor ?? request.headers["last-event-id"];
          const catchUp = yield* sync.changes(caller, compact({ cursor, limit: 0 })).pipe(
            Effect.map((page) => page.hasMore),
            Effect.catchTag("Invalid", (error) =>
              error.issues[0].code === "page.cursor_mismatch"
                ? Effect.succeed(true)
                : Effect.fail(error),
            ),
          );
          const { check } = yield* makeRecheck(params.workspaceId);
          yield* HttpEffect.appendPreResponseHandler((_request, response) =>
            response.pipe(
              HttpServerResponse.setHeaders({
                "cache-control": "no-cache, no-transform",
                "x-accel-buffering": "no",
              }),
              Effect.succeed,
            ),
          );
          return changeStream({ subscription, catchUp, check });
        }),
      );
  }),
);
