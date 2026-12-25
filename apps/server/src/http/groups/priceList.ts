import { API_PREFIX, Api, RequestCaller } from "@kvitbit/api-contract";
/** `priceList` group handlers (http-mcp-contracts 3.5.4): one PriceList method per endpoint. */
import { PriceList, Sync } from "@kvitbit/domain/contract";
import * as Effect from "effect/Effect";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";
import {
  compact,
  conditionalList,
  requestOptions,
  setLocation,
  withRevision,
  withRevisionTag,
} from "../conventions";

export const PriceListGroupLive = HttpApiBuilder.group(
  Api,
  "priceList",
  Effect.fnUntraced(function* (handlers) {
    const priceList = yield* PriceList;
    const sync = yield* Sync;
    return handlers
      .handle("list", ({ query }) =>
        Effect.flatMap(RequestCaller, (caller) =>
          Effect.andThen(
            conditionalList(sync, caller, "priceListItems"),
            priceList.list(caller, compact(query)),
          ),
        ),
      )
      .handle("create", ({ params, headers, payload }) =>
        Effect.flatMap(RequestCaller, (caller) =>
          priceList.save(caller, payload, { ...requestOptions(headers), create: true }).pipe(
            Effect.tap((view) =>
              setLocation(
                `${API_PREFIX}/workspaces/${params.workspaceId}/price-list-items/${view.id}`,
              ),
            ),
            Effect.flatMap(withRevisionTag),
          ),
        ),
      )
      .handle("update", ({ params, headers, payload }) =>
        Effect.flatMap(RequestCaller, (caller) =>
          withRevision(headers["if-match"], (expectedRevision) =>
            priceList.save(caller, { ...payload, id: params.itemId, expectedRevision }),
          ).pipe(Effect.flatMap(withRevisionTag)),
        ),
      )
      .handle("archive", ({ params }) =>
        Effect.flatMap(RequestCaller, (caller) => priceList.archive(caller, params.itemId)),
      );
  }),
);
