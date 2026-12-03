/** `addressBooks` group handlers (http-mcp-contracts 3.5.4a): one AddressBooks method per endpoint. */

import { API_PREFIX, Api, RequestCaller } from "@kvitbit/api-contract";
import { AddressBooks } from "@kvitbit/core";
import * as Effect from "effect/Effect";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";
import { compact, requestOptions, setLocation, withRevision } from "../conventions";

export const AddressBooksGroupLive = HttpApiBuilder.group(
  Api,
  "addressBooks",
  Effect.fnUntraced(function* (handlers) {
    const books = yield* AddressBooks;
    return handlers
      .handle("list", () => Effect.flatMap(RequestCaller, (caller) => books.list(caller)))
      .handle("get", ({ params }) =>
        Effect.flatMap(RequestCaller, (caller) => books.get(caller, params.bookId)),
      )
      .handle("create", ({ params, headers, payload }) =>
        Effect.flatMap(RequestCaller, (caller) =>
          Effect.tap(books.create(caller, payload, requestOptions(headers)), (view) =>
            setLocation(`${API_PREFIX}/workspaces/${params.workspaceId}/address-books/${view.id}`),
          ),
        ),
      )
      .handle("update", ({ params, headers, payload }) =>
        Effect.flatMap(RequestCaller, (caller) =>
          withRevision(headers["if-match"], (expectedRevision) =>
            books.update(caller, params.bookId, { ...payload, expectedRevision }),
          ),
        ),
      )
      .handle("remove", ({ params, headers }) =>
        Effect.flatMap(RequestCaller, (caller) =>
          withRevision(headers["if-match"], (expectedRevision) =>
            books.remove(caller, params.bookId, expectedRevision),
          ),
        ),
      )
      .handle("getBackend", () =>
        Effect.flatMap(RequestCaller, (caller) => books.getBackend(caller)),
      )
      .handle("setBackend", ({ payload }) =>
        Effect.flatMap(RequestCaller, (caller) => books.setBackend(caller, payload)),
      )
      .handle("browse", ({ params, query }) =>
        Effect.flatMap(RequestCaller, (caller) =>
          books.browse(caller, params.bookId, compact(query)),
        ),
      )
      .handle("adopt", ({ params, headers, payload }) =>
        Effect.flatMap(RequestCaller, (caller) =>
          books.adopt(caller, params.bookId, payload, requestOptions(headers)),
        ),
      )
      .handle("refresh", ({ params }) =>
        Effect.flatMap(RequestCaller, (caller) => books.refresh(caller, params.contactId)),
      );
  }),
);
