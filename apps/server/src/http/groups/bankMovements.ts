/** `bankMovements` HTTP group handlers (ADR-0015). */

import { Api, RequestCaller } from "@kvitbit/api-contract";
import { BankMovements, Sync } from "@kvitbit/domain/contract";
import * as Effect from "effect/Effect";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";
import { conditionalList, requestOptions, withRevision, withRevisionTag } from "../conventions";

export const BankMovementsGroupLive = HttpApiBuilder.group(
  Api,
  "bankMovements",
  Effect.fnUntraced(function* (handlers) {
    const bankMovements = yield* BankMovements;
    const sync = yield* Sync;
    return handlers
      .handle("listFeeds", () =>
        Effect.flatMap(RequestCaller, (caller) => bankMovements.listFeeds(caller)),
      )
      .handle("getFeed", ({ params }) =>
        Effect.flatMap(RequestCaller, (caller) =>
          bankMovements.getFeed(caller, params.bankAccountId),
        ),
      )
      .handle("updateFeed", ({ params, payload }) =>
        Effect.flatMap(RequestCaller, (caller) =>
          bankMovements.updateFeed(caller, params.bankAccountId, payload),
        ),
      )
      .handle("rotateFeed", ({ params }) =>
        Effect.flatMap(RequestCaller, (caller) =>
          bankMovements.rotateFeed(caller, params.bankAccountId),
        ),
      )
      .handle("listInboundLogs", ({ params, query }) =>
        Effect.flatMap(RequestCaller, (caller) =>
          bankMovements.listInboundLogs(caller, params.bankAccountId, query),
        ),
      )
      .handle("list", ({ query }) =>
        Effect.flatMap(RequestCaller, (caller) =>
          conditionalList(sync, caller, "bankMovements").pipe(
            Effect.andThen(bankMovements.list(caller, query)),
          ),
        ),
      )
      .handle("get", ({ params }) =>
        Effect.flatMap(RequestCaller, (caller) =>
          Effect.flatMap(bankMovements.get(caller, params.movementId), withRevisionTag),
        ),
      )
      .handle("allocate", ({ params, headers, payload }) =>
        Effect.flatMap(RequestCaller, (caller) =>
          withRevision(headers["if-match"], (expectedRevision) =>
            bankMovements.allocate(
              caller,
              params.movementId,
              { allocations: payload.allocations, expectedRevision },
              requestOptions(headers),
            ),
          ).pipe(Effect.flatMap(withRevisionTag)),
        ),
      )
      .handle("ignore", ({ params, headers, payload }) =>
        Effect.flatMap(RequestCaller, (caller) =>
          withRevision(headers["if-match"], (expectedRevision) =>
            bankMovements.ignore(
              caller,
              params.movementId,
              payload.reason === undefined
                ? { expectedRevision }
                : { reason: payload.reason, expectedRevision },
            ),
          ).pipe(Effect.flatMap(withRevisionTag)),
        ),
      )
      .handle("ignoreRemainder", ({ params, headers, payload }) =>
        Effect.flatMap(RequestCaller, (caller) =>
          withRevision(headers["if-match"], (expectedRevision) =>
            bankMovements.ignoreRemainder(
              caller,
              params.movementId,
              payload.reason === undefined
                ? { expectedRevision }
                : { reason: payload.reason, expectedRevision },
            ),
          ).pipe(Effect.flatMap(withRevisionTag)),
        ),
      )
      .handle("reopen", ({ params, headers }) =>
        Effect.flatMap(RequestCaller, (caller) =>
          withRevision(headers["if-match"], (expectedRevision) =>
            bankMovements.reopen(caller, params.movementId, { expectedRevision }),
          ).pipe(Effect.flatMap(withRevisionTag)),
        ),
      );
  }),
);
