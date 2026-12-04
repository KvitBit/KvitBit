import { AddressBookInput, type AddressBookView } from "@kvitbit/api-contract";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { type DemoRoute, status } from "./router";

const collection = "/api/v1/workspaces/:workspaceId/address-books";
const detail = `${collection}/:bookId`;
const booksByWorkspace = new Map<string, Map<string, AddressBookView>>();
let bookSequence = 0;
const decodeInput = Schema.decodeUnknownOption(AddressBookInput);
const missing = (id = "") => status(404, { _tag: "NotFound", entity: "AddressBook", id });

const booksFor = (workspaceId = "") => {
  const existing = booksByWorkspace.get(workspaceId);
  if (existing !== undefined) return existing;
  const books = new Map<string, AddressBookView>();
  booksByWorkspace.set(workspaceId, books);
  return books;
};

const create: DemoRoute["respond"] = ({ body, params }) => {
  const decoded = decodeInput(body);
  if (Option.isNone(decoded)) return status(400, null);
  const { name, kind, url, credentials } = decoded.value;
  if (name === undefined || kind === undefined || url === undefined) return status(400, null);
  const book: AddressBookView = {
    id: `demo-address-book-${++bookSequence}`,
    name,
    kind,
    url,
    hasCredentials: credentials !== undefined && credentials !== null,
    health: "healthy",
    unstableSince: null,
    lastProbeAt: null,
    revision: 1,
  };
  booksFor(params["workspaceId"]).set(book.id, book);
  return status(201, book);
};

const update: DemoRoute["respond"] = ({ body, params }) => {
  const books = booksFor(params["workspaceId"]);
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

export const addressBookRoutes: ReadonlyArray<DemoRoute> = [
  {
    method: "GET",
    path: collection,
    respond: ({ params }) => Array.from(booksFor(params["workspaceId"]).values()),
  },
  { method: "POST", path: collection, respond: create },
  {
    method: "GET",
    path: detail,
    respond: ({ params }) =>
      booksFor(params["workspaceId"]).get(params["bookId"] ?? "") ?? missing(params["bookId"]),
  },
  { method: "PUT", path: detail, respond: update },
  {
    method: "DELETE",
    path: detail,
    respond: ({ params }) =>
      booksFor(params["workspaceId"]).delete(params["bookId"] ?? "")
        ? undefined
        : missing(params["bookId"]),
  },
  {
    method: "GET",
    path: `${detail}/cards`,
    respond: ({ params }) =>
      booksFor(params["workspaceId"]).has(params["bookId"] ?? "")
        ? { items: [], nextCursor: null }
        : missing(params["bookId"]),
  },
  {
    method: "GET",
    path: "/api/v1/workspaces/:workspaceId/contacts-backend",
    respond: () => ({ backend: "builtin" }),
  },
];
