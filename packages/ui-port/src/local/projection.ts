/**
 * Safe projections from a complete, default-filter cache page. These let a filtered first page
 * render from local data while its exact server query runs in the background. A projection is
 * unavailable whenever the cache cannot prove it has the complete source set or a filter field
 * needed to reproduce the server result.
 */

import { PAGE_LIMIT_DEFAULT, PAGE_LIMIT_MAX } from "@kvitbit/api-contract";
import * as Arr from "effect/Array";
import * as Fn from "effect/Function";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Rec from "effect/Record";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";

import { CachePlanner } from "./cache";
import { type QueryIndex, QueryIndexing } from "./query-index";
import type { CachedCollection, CachedList } from "./schema";
import type { ListQuery } from "./specs";

type JsonRecord = Readonly<Record<string, Schema.Json>>;
type Query = ListQuery<CachedCollection>;

export interface ProjectedPages {
  readonly body: Schema.Json;
  readonly nextLocalOffset?: number;
  readonly stale: boolean;
}

const pageItemsForQuery = (
  collection: CachedCollection,
  page: CachedList,
): Option.Option<ReadonlyArray<Schema.Json>> =>
  collection === "priceListItems"
    ? decodeArray(page.body)
    : Option.map(decodeCompletePage(page.body), (body) => body.items);

/** Index complete server-ordered pages, then return one local offset slice. */
const projectPagesImpl = <C extends CachedCollection>(
  indexes: Map<string, QueryIndex>,
  collection: C,
  query: ListQuery<C>,
  pages: ReadonlyArray<CachedList>,
  options: {
    readonly complete: boolean;
    readonly offset: number;
    readonly localAll?: boolean;
    readonly cacheKey: string;
    readonly now: number;
  },
): Option.Option<ProjectedPages> => {
  if (
    !(options.complete && supportedQuery(collection, query) && firstPage(query)) ||
    pages.length === 0 ||
    Arr.some(
      pages,
      (page) => page.collection !== collection || !CachePlanner.isListFresh(page, options.now),
    )
  ) {
    return Option.none();
  }
  if (collection === "priceListItems" && boolQuery(query, "includeArchived") === true) {
    return Option.none();
  }
  if (collection === "priceListItems" && pages.length !== 1) return Option.none();
  const pageItems = Arr.map(pages, (page) => pageItemsForQuery(collection, page));
  if (Arr.some(pageItems, Option.isNone)) return Option.none();
  const items = Arr.flatten(Arr.getSomes(pageItems));
  const selected = QueryIndexing.selectIndexed(
    indexes,
    options.cacheKey,
    collection,
    query,
    items,
    (row, q) => matchesFor(collection, row, q),
  );
  if (Option.isNone(selected)) return Option.none();
  const requestedLimit = queryValue(query, "limit");
  const resolvePageSize = (): number => {
    if (options.localAll === true) return selected.value.length;
    if (collection === "priceListItems") {
      return options.offset === 0 ? selected.value.length : PAGE_LIMIT_DEFAULT;
    }
    return Predicate.isNumber(requestedLimit) ? requestedLimit : PAGE_LIMIT_DEFAULT;
  };
  const pageSize = resolvePageSize();
  const slice = selected.value.slice(options.offset, options.offset + pageSize);
  const nextLocalOffset = options.offset + slice.length;
  const result = { body: pageBody(collection, slice), stale: false };
  return Option.some(
    nextLocalOffset < selected.value.length ? { ...result, nextLocalOffset } : result,
  );
};

export const projectPages: {
  <C extends CachedCollection>(
    indexes: Map<string, QueryIndex>,
    collection: C,
    query: ListQuery<C>,
    pages: ReadonlyArray<CachedList>,
    options: {
      readonly complete: boolean;
      readonly offset: number;
      readonly localAll?: boolean;
      readonly cacheKey: string;
      readonly now: number;
    },
  ): Option.Option<ProjectedPages>;
  <C extends CachedCollection>(
    indexes: Map<string, QueryIndex>,
    collection: C,
    query: ListQuery<C>,
    pages: ReadonlyArray<CachedList>,
  ): (options: {
    readonly complete: boolean;
    readonly offset: number;
    readonly localAll?: boolean;
    readonly cacheKey: string;
    readonly now: number;
  }) => Option.Option<ProjectedPages>;
} = Fn.dual(5, projectPagesImpl);

const JsonRecord = Schema.Record(Schema.String, Schema.Json);
const JsonArray = Schema.Array(Schema.Json);
const CompletePage = Schema.Struct({ items: JsonArray, nextCursor: Schema.NullOr(Schema.String) });
const StringArray = Schema.Array(Schema.String);
const decodeRecord = Schema.decodeUnknownOption(JsonRecord);

const decodeArray = Schema.decodeUnknownOption(JsonArray);
const decodeCompletePage = Schema.decodeUnknownOption(CompletePage);
const decodeStringArray = Schema.decodeUnknownOption(StringArray);
const DIACRITICS = /\p{Diacritic}/gu;

const asRecord = (value: Schema.Json): Option.Option<JsonRecord> => decodeRecord(value);
const recordAt = (row: JsonRecord, key: string): Option.Option<JsonRecord> =>
  Option.flatMap(Option.fromNullishOr(row[key]), asRecord);
const stringArrayAt = (row: JsonRecord, key: string): Option.Option<ReadonlyArray<string>> =>
  Option.flatMap(Option.fromNullishOr(row[key]), decodeStringArray);

const textAt = (row: JsonRecord, key: string): Option.Option<string> => {
  const value = row[key];
  return Predicate.isString(value) ? Option.some(value) : Option.none();
};

const optionalTextAt = (row: JsonRecord, key: string): Option.Option<string | null> => {
  const value = row[key];
  if (value === null) return Option.some(null);
  return Predicate.isString(value) ? Option.some(value) : Option.none();
};

const booleanAt = (row: JsonRecord, key: string): Option.Option<boolean> => {
  const value = row[key];
  return Predicate.isBoolean(value) ? Option.some(value) : Option.none();
};

const foldText = (text: string): string =>
  Str.trim(Str.toLowerCase(Str.replace(DIACRITICS, "")(Str.normalize("NFD")(text))));

const contains = (value: string, needle: string): boolean => Str.includes(needle)(foldText(value));

const includesText = (values: ReadonlyArray<string | null>, needle: string): boolean =>
  Arr.some(values, (value) => value !== null && contains(value, needle));

const activeMatch = (row: JsonRecord): Option.Option<boolean> =>
  Option.map(booleanAt(row, "archived"), (archived) => !archived);

const pageItems = (body: Schema.Json): Option.Option<ReadonlyArray<Schema.Json>> =>
  Option.flatMap(decodeCompletePage(body), (page) =>
    page.nextCursor === null ? Option.some(page.items) : Option.none(),
  );

const completeItems = (
  collection: CachedCollection,
  body: Schema.Json,
): Option.Option<ReadonlyArray<Schema.Json>> =>
  collection === "priceListItems" ? decodeArray(body) : pageItems(body);

const defaultListKey = (collection: CachedCollection): string =>
  CachePlanner.listKey(CachePlanner.defaultQuery(collection));

const allowedKeys: Readonly<Record<CachedCollection, ReadonlyArray<string>>> = {
  contacts: ["text", "role", "ico", "cursor", "limit"],
  priceListItems: ["text", "includeArchived"],
  expenses: ["incomplete", "supplierContactId", "cursor", "limit"],
  documents: [
    "kind",
    "status",
    "settlement",
    "overdue",
    "contact",
    "from",
    "to",
    "text",
    "cursor",
    "limit",
  ],
  bankMovements: ["status", "direction", "bankAccountId", "cursor", "limit"],
};

const validQueryField = (key: string, value: Schema.Json | undefined): boolean => {
  if (value === undefined) return true;
  if (key === "cursor") return value === null || Predicate.isString(value);
  if (key === "limit") {
    return (
      Predicate.isNumber(value) && Number.isInteger(value) && value >= 1 && value <= PAGE_LIMIT_MAX
    );
  }
  if (["overdue", "includeArchived", "incomplete"].includes(key)) {
    return Predicate.isBoolean(value);
  }
  return Predicate.isString(value);
};

const supportedQuery = (collection: CachedCollection, query: Query): boolean => {
  const fields = QueryIndexing.queryFields(query);
  if (Option.isNone(fields)) return false;
  for (const key of Rec.keys(fields.value)) {
    if (!(allowedKeys[collection].includes(key) && validQueryField(key, fields.value[key]))) {
      return false;
    }
  }
  return true;
};

const firstPage = (query: Query): boolean => {
  const cursor = queryValue(query, "cursor");
  return cursor === undefined || cursor === null;
};

const fitsLimit = (collection: CachedCollection, query: Query, size: number): boolean => {
  if (collection === "priceListItems") return true;
  const limit = queryValue(query, "limit");
  const maximum = limit === undefined ? PAGE_LIMIT_DEFAULT : limit;
  return Predicate.isNumber(maximum) && maximum >= size;
};

const queryValue = (query: Query, key: string): Schema.Json | undefined => {
  const fields = QueryIndexing.queryFields(query);
  return fields.pipe(
    Option.flatMap((record) => Option.fromNullishOr(record[key])),
    Option.getOrUndefined,
  );
};

const stringQuery = (query: Query, key: string): string | undefined => {
  const value = queryValue(query, key);
  return Predicate.isString(value) ? value : undefined;
};

const boolQuery = (query: Query, key: string): boolean | undefined => {
  const value = queryValue(query, key);
  return Predicate.isBoolean(value) ? value : undefined;
};

const contactIcoMatch = (row: JsonRecord, query: Query): Option.Option<boolean> => {
  const expected = stringQuery(query, "ico");
  return expected === undefined
    ? Option.some(true)
    : Option.map(optionalTextAt(row, "ico"), (actual) => actual === expected);
};

const contactMatches = (row: JsonRecord, query: Query): Option.Option<boolean> => {
  const active = activeMatch(row);
  if (Option.isNone(active) || !active.value) return active;
  const icoMatch = contactIcoMatch(row, query);
  if (Option.isNone(icoMatch) || !icoMatch.value) return icoMatch;
  const role = stringQuery(query, "role");
  const text = stringQuery(query, "text");
  const roles = stringArrayAt(row, "roles");
  if (Option.isNone(roles)) return Option.none();
  const roleMatch = role === undefined || roles.value.includes(role);
  if (!roleMatch || text === undefined || foldText(text) === "") return Option.some(roleMatch);
  const emails = stringArrayAt(row, "billingEmails");
  const name = optionalTextAt(row, "name");
  const ico = optionalTextAt(row, "ico");
  const dic = optionalTextAt(row, "dic");
  if (Option.isNone(emails) || Option.isNone(name) || Option.isNone(ico) || Option.isNone(dic)) {
    return Option.none();
  }
  const values = [name.value, ico.value, dic.value, ...emails.value];
  return Option.some(includesText(values, foldText(text)));
};

const priceListMatches = (row: JsonRecord, query: Query): Option.Option<boolean> => {
  if (boolQuery(query, "includeArchived") === true) return Option.none();
  const active = activeMatch(row);
  if (Option.isNone(active) || !active.value) return active;
  const raw = stringQuery(query, "text");
  if (raw === undefined || foldText(raw) === "") return Option.some(true);
  const name = textAt(row, "name");
  const description = optionalTextAt(row, "description");
  return Option.map(Option.all([name, description]), ([itemName, itemDescription]) =>
    includesText([itemName, itemDescription], foldText(raw)),
  );
};

const expenseMatches = (row: JsonRecord, query: Query): Option.Option<boolean> => {
  const incomplete = boolQuery(query, "incomplete");
  const supplierContactId = stringQuery(query, "supplierContactId");
  const checks = Option.all([
    incomplete === true
      ? Option.map(textAt(row, "status"), (status) => status === "incomplete")
      : Option.some(true),
    supplierContactId !== undefined
      ? Option.map(
          optionalTextAt(row, "supplierContactId"),
          (actual) => actual === supplierContactId,
        )
      : Option.some(true),
  ]);
  return Option.map(checks, (values) => Arr.every(values, (matched) => matched));
};

const enumMatch = (row: JsonRecord, query: Query, key: string): Option.Option<boolean> => {
  const expected = stringQuery(query, key);
  return expected === undefined
    ? Option.some(true)
    : Option.map(textAt(row, key), (actual) => actual === expected);
};

const overdueMatch = (row: JsonRecord, query: Query): Option.Option<boolean> => {
  const expected = boolQuery(query, "overdue");
  return expected === undefined
    ? Option.some(true)
    : Option.map(booleanAt(row, "overdue"), (actual) => actual === expected);
};

const contactIdMatch = (row: JsonRecord, query: Query): Option.Option<boolean> => {
  const expected = stringQuery(query, "contact");
  if (expected === undefined) return Option.some(true);
  const actual = Option.flatMap(recordAt(row, "contact"), (contact) => textAt(contact, "id"));
  return Option.map(actual, (id) => id === expected);
};

const issueDateMatch = (row: JsonRecord, query: Query): Option.Option<boolean> => {
  const from = stringQuery(query, "from");
  const to = stringQuery(query, "to");
  if (from === undefined && to === undefined) return Option.some(true);
  return Option.map(
    textAt(row, "issuedOn"),
    (issuedOn) => (from === undefined || issuedOn >= from) && (to === undefined || issuedOn <= to),
  );
};

const documentTextMatch = (row: JsonRecord, query: Query): Option.Option<boolean> => {
  const text = stringQuery(query, "text");
  if (text === undefined || text === "") return Option.some(true);
  const number = optionalTextAt(row, "number");
  const name = Option.flatMap(recordAt(row, "contact"), (contact) => textAt(contact, "name"));
  return Option.map(Option.all([number, name]), ([numberValue, contactName]) => {
    const needle = Str.toLowerCase(text);
    return Arr.some(
      [numberValue, contactName],
      (value) => value !== null && Str.includes(needle)(Str.toLowerCase(value)),
    );
  });
};

const documentMatches = (row: JsonRecord, query: Query): Option.Option<boolean> => {
  const checks = Option.all([
    enumMatch(row, query, "kind"),
    enumMatch(row, query, "status"),
    enumMatch(row, query, "settlement"),
    overdueMatch(row, query),
    contactIdMatch(row, query),
    issueDateMatch(row, query),
    documentTextMatch(row, query),
  ]);
  return Option.map(checks, (values) => Arr.every(values, (matched) => matched));
};

const bankMovementMatches = (row: JsonRecord, query: Query): Option.Option<boolean> => {
  const checks = Option.all([
    enumMatch(row, query, "status"),
    enumMatch(row, query, "direction"),
    enumMatch(row, query, "bankAccountId"),
  ]);
  return Option.map(checks, (values) => Arr.every(values, (matched) => matched));
};

const matchesFor = (collection: CachedCollection, row: JsonRecord, query: Query) => {
  switch (collection) {
    case "contacts":
      return contactMatches(row, query);
    case "priceListItems":
      return priceListMatches(row, query);
    case "expenses":
      return expenseMatches(row, query);
    case "documents":
      return documentMatches(row, query);
    case "bankMovements":
      return bankMovementMatches(row, query);
  }
};

const hasFilter = (collection: CachedCollection, query: Query): boolean => {
  const fields = QueryIndexing.queryFields(query);
  if (Option.isNone(fields)) return true;
  return Arr.some(allowedKeys[collection], (key) => {
    if (key === "cursor" || key === "limit") return false;
    return Option.isSome(Option.fromNullishOr(fields.value[key]));
  });
};

const selectItems = (
  collection: CachedCollection,
  items: ReadonlyArray<Schema.Json>,
  query: Query,
): Option.Option<ReadonlyArray<Schema.Json>> => {
  const selected: Array<Schema.Json> = [];
  for (const item of items) {
    const row = asRecord(item);
    if (Option.isNone(row)) return Option.none();
    const matched = matchesFor(collection, row.value, query);
    if (Option.isNone(matched)) return Option.none();
    if (matched.value) selected.push(item);
  }
  return Option.some(selected);
};

const pageBody = (collection: CachedCollection, items: ReadonlyArray<Schema.Json>): Schema.Json =>
  collection === "priceListItems" ? items : { items, nextCursor: null };

/**
 * Project a first-page query from a complete cached default-filter page. Returns `None` when the
 * base page is incomplete, a cursor is requested, the requested limit would need pagination, or
 * the cache lacks a field required to reproduce server filtering.
 */
const projectListImpl = <C extends CachedCollection>(
  collection: C,
  query: ListQuery<C>,
  list: CachedList,
): Option.Option<Schema.Json> => {
  if (list.collection !== collection || list.key !== defaultListKey(collection))
    return Option.none();
  if (!(supportedQuery(collection, query) && firstPage(query))) return Option.none();

  const items = completeItems(collection, list.body);
  if (Option.isNone(items)) return Option.none();

  if (collection === "priceListItems" && boolQuery(query, "includeArchived") === true) {
    return Option.none();
  }
  if (!hasFilter(collection, query)) {
    return fitsLimit(collection, query, items.value.length)
      ? Option.some(list.body)
      : Option.none();
  }
  const selected = selectItems(collection, items.value, query);
  if (Option.isNone(selected) || !fitsLimit(collection, query, selected.value.length)) {
    return Option.none();
  }
  return Option.some(pageBody(collection, selected.value));
};

export const projectList: {
  <C extends CachedCollection>(
    collection: C,
    query: ListQuery<C>,
  ): (list: CachedList) => Option.Option<Schema.Json>;
  <C extends CachedCollection>(
    collection: C,
    query: ListQuery<C>,
    list: CachedList,
  ): Option.Option<Schema.Json>;
} = Fn.dual(3, projectListImpl);
