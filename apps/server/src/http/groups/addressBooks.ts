/** `addressBooks` group handlers (http-mcp-contracts 3.5.4a): one AddressBooks method per endpoint. */

import { API_PREFIX, Api, RequestCaller } from "@kvitbit/api-contract";
import { AddressBooks } from "@kvitbit/core";
import { AddressBookId, ContactId } from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";
import {
  compact,
  requestOptions,
  setLocation,
  withRevision,
  withRevisionTag,
} from "../conventions";

export const AddressBooksGroupLive = HttpApiBuilder.group(
  Api,
  "addressBooks",
  Effect.fnUntraced(function* (handlers) {
    const books = yield* AddressBooks;
    return handlers
      .handle("list", () =>
        Effect.flatMap(RequestCaller, (caller) =>
          Effect.map(books.list(caller), Arr.map(toBookView)),
        ),
      )
      .handle("get", ({ params }) =>
        Effect.flatMap(RequestCaller, (caller) =>
          books
            .get(caller, params.bookId)
            .pipe(Effect.map(toBookView), Effect.flatMap(withRevisionTag)),
        ),
      )
      .handle("create", ({ params, headers, payload }) =>
        Effect.flatMap(RequestCaller, (caller) =>
          createAddressBook(books, caller, params.workspaceId, payload, headers),
        ),
      )
      .handle("update", ({ params, headers, payload }) =>
        Effect.flatMap(RequestCaller, (caller) =>
          updateAddressBook(books, caller, params.bookId, payload, headers),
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
        Effect.flatMap(RequestCaller, (caller) =>
          Effect.map(books.getBackend(caller), toBackendSetting),
        ),
      )
      .handle("setBackend", ({ payload }) =>
        Effect.flatMap(RequestCaller, (caller) =>
          Effect.map(books.setBackend(caller, payload), toBackendSetting),
        ),
      )
      .handle("browse", ({ params, query }) =>
        Effect.flatMap(RequestCaller, (caller) =>
          Effect.map(books.browse(caller, params.bookId, compact(query)), toBrowsePage),
        ),
      )
      .handle("adopt", ({ params, headers, payload }) =>
        Effect.flatMap(RequestCaller, (caller) =>
          Effect.flatMap(
            books.adopt(caller, params.bookId, payload, requestOptions(headers)),
            withRevisionTag,
          ),
        ),
      )
      .handle("refresh", ({ params }) =>
        Effect.flatMap(RequestCaller, (caller) =>
          Effect.flatMap(books.refresh(caller, params.contactId), withRevisionTag),
        ),
      );
  }),
);

function createAddressBook(
  books: AddressBooks["Service"],
  caller: Parameters<AddressBooks["Service"]["create"]>[0],
  workspaceId: string,
  payload: Parameters<AddressBooks["Service"]["create"]>[1],
  headers: Parameters<typeof requestOptions>[0],
) {
  return Effect.map(books.create(caller, payload, requestOptions(headers)), toBookView).pipe(
    Effect.tap((view) =>
      setLocation(`${API_PREFIX}/workspaces/${workspaceId}/address-books/${view.id}`),
    ),
    Effect.flatMap(withRevisionTag),
  );
}

function updateAddressBook(
  books: AddressBooks["Service"],
  caller: Parameters<AddressBooks["Service"]["update"]>[0],
  bookId: AddressBookId,
  payload: Omit<Parameters<AddressBooks["Service"]["update"]>[2], "expectedRevision">,
  headers: { readonly "if-match"?: string | undefined },
) {
  return withRevision(headers["if-match"], (expectedRevision) =>
    Effect.map(books.update(caller, bookId, { ...payload, expectedRevision }), toBookView),
  ).pipe(Effect.flatMap(withRevisionTag));
}

type CoreAddressBookView = Effect.Success<ReturnType<AddressBooks["Service"]["get"]>>;
type CoreContactsBackendSetting = Effect.Success<ReturnType<AddressBooks["Service"]["getBackend"]>>;
type CoreBrowseCard = Effect.Success<
  ReturnType<AddressBooks["Service"]["browse"]>
>["items"][number];

export function toBookView(view: CoreAddressBookView) {
  return {
    ...view,
    id: AddressBookId.make(view.id),
  };
}

export function toBackendSetting(setting: CoreContactsBackendSetting) {
  return setting.backend === "byo"
    ? { backend: "byo" as const, addressBookId: AddressBookId.make(setting.addressBookId) }
    : setting;
}

function toBrowseCard(card: CoreBrowseCard) {
  return {
    ...card,
    bookId: AddressBookId.make(card.bookId),
    contactId: card.contactId === null ? null : ContactId.make(card.contactId),
  };
}

export function toBrowsePage(page: {
  readonly items: ReadonlyArray<CoreBrowseCard>;
  readonly nextCursor: string | null;
}) {
  return {
    ...page,
    items: Arr.map(page.items, toBrowseCard),
  };
}
