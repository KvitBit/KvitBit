import { AddressBookInput, type AddressBookView } from "@kvitbit/api-contract";
import { AddressBookId } from "@kvitbit/domain/contract";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { type DemoRoute, status } from "./router";
import { demoId } from "./shell";
import type { DemoStore } from "./store";

const collection = "/api/v1/workspaces/:workspaceId/address-books";
const detail = `${collection}/:bookId`;
const decodeInput = Schema.decodeUnknownOption(AddressBookInput);
const missing = (id = "") => status(404, { _tag: "NotFound", entity: "AddressBook", id });

const booksFor = (store: DemoStore, workspaceId = "") => {
  const existing = store.addressBooksByWorkspace.get(workspaceId);
  if (existing !== undefined) return existing;
  const books = new Map<string, AddressBookView>();
  store.addressBooksByWorkspace.set(workspaceId, books);
  return books;
};

const createBook =
  (store: DemoStore): DemoRoute["respond"] =>
  ({ body, params }) => {
    const decoded = decodeInput(body);
    if (Option.isNone(decoded)) return status(400, null);
    const { name, kind, url, credentials } = decoded.value;
    if (name === undefined || kind === undefined || url === undefined) return status(400, null);
    const book: AddressBookView = {
      id: AddressBookId.make(demoId(900 + store.nextAddressBookSeq())),
      name,
      kind,
      url,
      hasCredentials: credentials !== undefined && credentials !== null,
      health: "healthy",
      unstableSince: null,
      lastProbeAt: null,
      revision: 1,
    };
    booksFor(store, params["workspaceId"]).set(book.id, book);
    return status(201, book);
  };

const updateBook =
  (store: DemoStore): DemoRoute["respond"] =>
  ({ body, params }) => {
    const books = booksFor(store, params["workspaceId"]);
    const book = books.get(params["bookId"] ?? "");
    if (book === undefined) return missing(params["bookId"]);
    const decoded = decodeInput(body);
    if (Option.isNone(decoded)) return status(400, null);
    const { name = book.name, kind = book.kind, url = book.url, credentials } = decoded.value;
    const hasCredentials =
      credentials === undefined
        ? book.hasCredentials && kind === book.kind && url === book.url
        : credentials !== null;
    const updated = { ...book, name, kind, url, hasCredentials, revision: book.revision + 1 };
    books.set(book.id, updated);
    return updated;
  };

export const createAddressBookRoutes = (store: DemoStore): ReadonlyArray<DemoRoute> => [
  {
    method: "GET",
    path: collection,
    respond: ({ params }) => Array.from(booksFor(store, params["workspaceId"]).values()),
  },
  { method: "POST", path: collection, respond: createBook(store) },
  {
    method: "GET",
    path: detail,
    respond: ({ params }) =>
      booksFor(store, params["workspaceId"]).get(params["bookId"] ?? "") ??
      missing(params["bookId"]),
  },
  { method: "PUT", path: detail, respond: updateBook(store) },
  {
    method: "DELETE",
    path: detail,
    respond: ({ params }) =>
      booksFor(store, params["workspaceId"]).delete(params["bookId"] ?? "")
        ? undefined
        : missing(params["bookId"]),
  },
  {
    method: "GET",
    path: `${detail}/cards`,
    respond: ({ params }) =>
      booksFor(store, params["workspaceId"]).has(params["bookId"] ?? "")
        ? { items: [], nextCursor: null }
        : missing(params["bookId"]),
  },
  {
    method: "GET",
    path: "/api/v1/workspaces/:workspaceId/contacts-backend",
    respond: () => ({ backend: "builtin" }),
  },
];
