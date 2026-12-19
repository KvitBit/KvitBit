import { RequestCaller } from "@kvitbit/api-contract";
/** `priceList` group handlers (http-mcp-contracts 3.5.4): one PriceList method per endpoint. */

import { API_PREFIX, Api } from "@kvitbit/api-contract";
import { PriceList, PriceListItemInput, Sync } from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";
import * as Predicate from "effect/Predicate";
import {
  compact,
  conditionalList,
  requestOptions,
  setLocation,
  withRevision,
  withRevisionTag,
} from "../conventions";
import { jsonizePriceListItem } from "./records/json";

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
            Effect.map(priceList.list(caller, compact(query)), Arr.map(jsonizePriceListItem)),
          ),
        ),
      )
      .handle("create", ({ params, headers, payload }) =>
        Effect.flatMap(RequestCaller, (caller) =>
          priceList.save(caller, payload, { ...requestOptions(headers), create: true }).pipe(
            Effect.map(jsonizePriceListItem),
            Effect.tap((view) => {
              if (!Predicate.isString(view["id"])) return Effect.void;
              return setLocation(
                `${API_PREFIX}/workspaces/${params.workspaceId}/price-list-items/${view["id"]}`,
              );
            }),
            Effect.flatMap(withRevisionTag),
          ),
        ),
      )
      .handle("update", ({ params, headers, payload }) =>
        Effect.flatMap(RequestCaller, (caller) =>
          withRevision(headers["if-match"], (expectedRevision) => {
            const fields = Predicate.isObject(payload) ? payload : {};
            return Effect.map(
              priceList.save(caller, {
                ...PriceListItemInput.make(fields),
                id: params.itemId,
                expectedRevision,
              }),
              jsonizePriceListItem,
            );
          }).pipe(Effect.flatMap(withRevisionTag)),
        ),
      )
      .handle("archive", ({ params }) =>
        Effect.flatMap(RequestCaller, (caller) => priceList.archive(caller, params.itemId)),
      );
  }),
);
