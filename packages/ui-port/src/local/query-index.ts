/** In-memory field and trigram indexes for repeated searches over a complete cached collection. */

import * as Arr from "effect/Array";
import * as Fn from "effect/Function";
import * as Option from "effect/Option";
import * as Order from "effect/Order";
import * as Predicate from "effect/Predicate";
import * as Rec from "effect/Record";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";

import type { CachedCollection } from "./schema";
import type { ListQuery } from "./specs";

type Row = Readonly<Record<string, Schema.Json>>;
type Query = ListQuery<CachedCollection>;

export interface QueryIndex {
  readonly fields: ReadonlyMap<string, ReadonlyMap<string, ReadonlySet<number>>>;
  readonly text: ReadonlyMap<string, ReadonlySet<number>>;
  readonly incomplete: ReadonlySet<string>;
  readonly size: number;
}

const RecordSchema = Schema.Record(Schema.String, Schema.Json);
const decodeRecord = Schema.decodeUnknownOption(RecordSchema);
export const MAX_QUERY_INDEXES = 24;

const asRow = (value: Schema.Json): Option.Option<Row> => decodeRecord(value);

const stringAt = (row: Row, key: string): string | undefined => {
  const value = row[key];
  return Predicate.isString(value) ? value : undefined;
};

const nestedString = (row: Row, objectKey: string, valueKey: string): string | undefined => {
  const nested = row[objectKey];
  return Fn.pipe(
    Option.flatMap(Option.fromNullishOr(nested), asRow),
    Option.flatMap((value) => Option.fromNullishOr(stringAt(value, valueKey))),
    Option.getOrUndefined,
  );
};

const valuesFor = (
  collection: CachedCollection,
  row: Row,
): ReadonlyArray<readonly [string, string]> => {
  const values: Array<readonly [string, string]> = [];
  const add = (field: string, value: string | undefined) => {
    if (value !== undefined) values.push([field, value]);
  };
  switch (collection) {
    case "contacts": {
      add("archived", String(row["archived"] === true));
      const roles = row["roles"];
      if (Arr.isArray(roles)) {
        for (const role of roles) if (Predicate.isString(role)) add("role", role);
      }
      break;
    }
    case "priceListItems":
      add("archived", String(row["archived"] === true));
      break;
    case "expenses":
      add("status", stringAt(row, "status"));
      break;
    case "documents":
      for (const field of ["kind", "status", "settlement", "issuedOn", "number"]) {
        add(field, stringAt(row, field));
      }
      if (Predicate.isBoolean(row["overdue"])) add("overdue", String(row["overdue"]));
      add("contact", nestedString(row, "contact", "id"));
      break;
    case "bankMovements":
      for (const field of ["status", "direction", "bankAccountId"]) {
        add(field, stringAt(row, field));
      }
      break;
  }
  return values;
};

const textsFor = (collection: CachedCollection, row: Row): ReadonlyArray<string> => {
  switch (collection) {
    case "contacts": {
      const emails = row["billingEmails"];
      const result = Arr.appendAll(
        [row["name"], row["ico"], row["dic"]],
        Arr.isArray(emails) ? emails : [],
      );
      return Arr.filter(result, Predicate.isString);
    }
    case "priceListItems":
      return Arr.filter([row["name"], row["description"]], Predicate.isString);
    case "expenses": {
      const tags = row["tags"];
      const values = [
        row["supplierName"],
        row["supplierDocumentNumber"],
        row["variableSymbol"],
        row["category"],
      ];
      return Arr.filter(Arr.appendAll(values, Arr.isArray(tags) ? tags : []), Predicate.isString);
    }
    case "documents":
      return Arr.filter(
        [stringAt(row, "number"), nestedString(row, "contact", "name")],
        Predicate.isString,
      );
    case "bankMovements":
      return Arr.filter(
        [
          row["variableSymbol"],
          row["counterpartyName"],
          row["counterpartyAccount"],
          row["message"],
        ],
        Predicate.isString,
      );
  }
};

const nullableText = (row: Row, key: string): boolean =>
  row[key] === null || Predicate.isString(row[key]);

const validStringArray = (value: Schema.Json | undefined): boolean =>
  Arr.isArray(value) && Arr.every(value, Predicate.isString);

const incompleteFor = (collection: CachedCollection, row: Row): ReadonlyArray<string> => {
  const missing: string[] = [];
  const markMissing = (key: string, valid: boolean) => {
    if (!valid) missing.push(key);
  };
  switch (collection) {
    case "contacts":
      markMissing("contactsArchived", Predicate.isBoolean(row["archived"]));
      markMissing("contactsRoles", validStringArray(row["roles"]));
      markMissing(
        "contactsText",
        nullableText(row, "name") &&
          nullableText(row, "ico") &&
          nullableText(row, "dic") &&
          validStringArray(row["billingEmails"]),
      );
      break;
    case "priceListItems":
      markMissing("priceArchived", Predicate.isBoolean(row["archived"]));
      markMissing("priceText", Predicate.isString(row["name"]) && nullableText(row, "description"));
      break;
    case "expenses":
      markMissing("expenseStatus", Predicate.isString(row["status"]));
      break;
    case "documents": {
      for (const field of ["kind", "status", "settlement"]) {
        markMissing(`document:${field}`, Predicate.isString(row[field]));
      }
      markMissing("documentOverdue", Predicate.isBoolean(row["overdue"]));
      markMissing("documentDate", Predicate.isString(row["issuedOn"]));
      markMissing("documentContact", Predicate.isString(nestedString(row, "contact", "id")));
      markMissing(
        "documentText",
        nullableText(row, "number") && Predicate.isString(nestedString(row, "contact", "name")),
      );
      break;
    }
    case "bankMovements":
      for (const field of ["status", "direction", "bankAccountId"]) {
        markMissing(`bankMovement:${field}`, Predicate.isString(row[field]));
      }
      break;
  }
  return missing;
};

const normalizedText = (collection: CachedCollection, value: string): string =>
  collection === "contacts" || collection === "priceListItems"
    ? Str.trim(Str.toLowerCase(Str.replace(/\p{Diacritic}/gu, "")(Str.normalize("NFD")(value))))
    : Str.toLowerCase(value);

const grams = (text: string): ReadonlyArray<string> => {
  const result: string[] = [];
  for (let index = 0; index <= text.length - 3; index++)
    result.push(Str.slice(index, index + 3)(text));
  return result;
};

const addField = (
  fields: Map<string, Map<string, Set<number>>>,
  key: string,
  value: string,
  row: number,
) => {
  let byValue = fields.get(key);
  if (byValue === undefined) {
    byValue = new Map();
    fields.set(key, byValue);
  }
  let rows = byValue.get(value);
  if (rows === undefined) {
    rows = new Set();
    byValue.set(value, rows);
  }
  rows.add(row);
};

const addText = (textIndex: Map<string, Set<number>>, gram: string, row: number) => {
  let rows = textIndex.get(gram);
  if (rows === undefined) {
    rows = new Set();
    textIndex.set(gram, rows);
  }
  rows.add(row);
};

const buildIndex = (
  collection: CachedCollection,
  items: ReadonlyArray<Schema.Json>,
): Option.Option<QueryIndex> => {
  const fields = new Map<string, Map<string, Set<number>>>();
  const text = new Map<string, Set<number>>();
  const incomplete = new Set<string>();
  for (const [position, item] of items.entries()) {
    const row = asRow(item);
    if (Option.isNone(row)) return Option.none();
    for (const field of incompleteFor(collection, row.value)) incomplete.add(field);
    for (const [field, value] of valuesFor(collection, row.value))
      addField(fields, field, value, position);
    for (const value of textsFor(collection, row.value)) {
      for (const gram of grams(normalizedText(collection, value))) addText(text, gram, position);
    }
  }
  return Option.some({ fields, text, incomplete, size: items.length });
};

const indexFor = (
  indexes: Map<string, QueryIndex>,
  key: string,
  collection: CachedCollection,
  items: ReadonlyArray<Schema.Json>,
): Option.Option<QueryIndex> => {
  const existing = indexes.get(key);
  if (existing !== undefined) return Option.some(existing);
  const built = buildIndex(collection, items);
  if (Option.isSome(built)) {
    indexes.set(key, built.value);
    if (indexes.size > MAX_QUERY_INDEXES) {
      const oldest = indexes.keys().next().value;
      if (oldest !== undefined) indexes.delete(oldest);
    }
  }
  return built;
};

// Match listKey and HTTP, where explicitly undefined optionals are absent.
const queryFields = (query: Query) =>
  decodeRecord(
    Rec.fromEntries(
      Arr.filter(Rec.toEntries<string, unknown>({ ...query }), ([, value]) => value !== undefined),
    ),
  );

const queryValue = (query: Query, key: string): Schema.Json | undefined =>
  Fn.pipe(
    queryFields(query),
    Option.flatMap((record) => Option.fromNullishOr(record[key])),
    Option.getOrUndefined,
  );

const queryText = (query: Query): string | undefined => {
  const value = queryValue(query, "text");
  return Predicate.isString(value) ? value : undefined;
};

const postings = (index: QueryIndex, field: string, value: string): ReadonlySet<number> =>
  index.fields.get(field)?.get(value) ?? new Set<number>();

const intersect = (
  left: ReadonlySet<number> | null,
  right: ReadonlySet<number>,
): ReadonlySet<number> =>
  left === null ? right : new Set(Arr.filter([...left], (position) => right.has(position)));

const textPostings = (
  collection: CachedCollection,
  queryTextValue: string,
  index: Pick<QueryIndex, "text">,
): ReadonlySet<number> | null => {
  const queryGrams = grams(normalizedText(collection, queryTextValue));
  if (queryGrams.length === 0) return null;
  let rows: ReadonlySet<number> | null = null;
  for (const gram of queryGrams) rows = intersect(rows, index.text.get(gram) ?? new Set());
  return rows;
};

const addQueryField = (
  index: QueryIndex,
  current: ReadonlySet<number> | null,
  field: string,
  value: string | undefined,
): ReadonlySet<number> | null =>
  value === undefined ? current : intersect(current, postings(index, field, value));

const addFields = (
  index: QueryIndex,
  query: Query,
  current: ReadonlySet<number> | null,
  fields: ReadonlyArray<string>,
): ReadonlySet<number> | null => {
  let rows = current;
  for (const field of fields) {
    rows = addQueryField(index, rows, field, asString(queryValue(query, field)));
  }
  return rows;
};

const indexedRows = (
  collection: CachedCollection,
  query: Query,
  index: QueryIndex,
): ReadonlyArray<number> => {
  const rows = indexedRowSet(collection, query, index);
  return Arr.sort(
    rows === null ? Array.from({ length: index.size }, (_, position) => position) : [...rows],
    Order.Number,
  );
};

const indexedRowSet = (
  collection: CachedCollection,
  query: Query,
  index: QueryIndex,
): ReadonlySet<number> | null => {
  switch (collection) {
    case "contacts": {
      const byRole = addQueryField(index, null, "role", asString(queryValue(query, "role")));
      const byText = addTextQuery(collection, query, index, byRole);
      return intersect(byText, postings(index, "archived", "false"));
    }
    case "priceListItems":
      if (queryValue(query, "includeArchived") === true) return new Set();
      return intersect(
        addTextQuery(collection, query, index, null),
        postings(index, "archived", "false"),
      );
    case "expenses":
      return queryValue(query, "incomplete") === true
        ? addQueryField(index, null, "status", "incomplete")
        : null;
    case "documents": {
      const byFields = addFields(index, query, null, ["kind", "status", "settlement", "contact"]);
      const byOverdue = addQueryField(
        index,
        byFields,
        "overdue",
        asBooleanString(queryValue(query, "overdue")),
      );
      return addTextQuery(collection, query, index, addDateRange(index, query, byOverdue));
    }
    case "bankMovements":
      return addFields(index, query, null, ["status", "direction", "bankAccountId"]);
  }
};

const requiredDocumentIndexes = (query: Query): ReadonlyArray<string> => {
  const required: string[] = [
    ...Arr.getSomes(
      Arr.map(["kind", "status", "settlement"], (field) =>
        Predicate.isString(queryValue(query, field))
          ? Option.some(`document:${field}`)
          : Option.none(),
      ),
    ),
  ];
  if (asBooleanString(queryValue(query, "overdue")) !== undefined) required.push("documentOverdue");
  const hasDate =
    asString(queryValue(query, "from")) !== undefined ||
    asString(queryValue(query, "to")) !== undefined;
  if (hasDate) required.push("documentDate");
  if (asString(queryValue(query, "contact")) !== undefined) required.push("documentContact");
  if (hasText(query, "documents")) required.push("documentText");
  return required;
};

const requiredBankMovementIndexes = (query: Query): ReadonlyArray<string> =>
  Arr.getSomes(
    Arr.map(["status", "direction", "bankAccountId"], (field) =>
      Predicate.isString(queryValue(query, field))
        ? Option.some(`bankMovement:${field}`)
        : Option.none(),
    ),
  );

const requiredIndexes = (collection: CachedCollection, query: Query): ReadonlyArray<string> => {
  switch (collection) {
    case "contacts":
      return [
        "contactsArchived",
        "contactsRoles",
        ...(hasText(query, collection) ? ["contactsText"] : []),
      ];
    case "priceListItems":
      return ["priceArchived", ...(hasText(query, collection) ? ["priceText"] : [])];
    case "expenses":
      return queryValue(query, "incomplete") === true ? ["expenseStatus"] : [];
    case "documents":
      return requiredDocumentIndexes(query);
    case "bankMovements":
      return requiredBankMovementIndexes(query);
  }
};

const asString = (value: Schema.Json | undefined): string | undefined =>
  Predicate.isString(value) ? value : undefined;

const asBooleanString = (value: Schema.Json | undefined): string | undefined =>
  Predicate.isBoolean(value) ? String(value) : undefined;

const addTextQuery = (
  collection: CachedCollection,
  query: Query,
  index: QueryIndex,
  current: ReadonlySet<number> | null,
): ReadonlySet<number> | null => {
  const text = queryText(query);
  if (
    text === undefined ||
    text === "" ||
    (collection !== "documents" && normalizedText(collection, text) === "")
  ) {
    return current;
  }
  const matches = textPostings(collection, text, index);
  return matches === null ? current : intersect(current, matches);
};

const hasText = (query: Query, collection: CachedCollection): boolean => {
  const text = queryText(query);
  return text !== undefined && normalizedText(collection, text) !== "";
};

const addDateRange = (
  index: QueryIndex,
  query: Query,
  current: ReadonlySet<number> | null,
): ReadonlySet<number> | null => {
  const from = asString(queryValue(query, "from"));
  const to = asString(queryValue(query, "to"));
  if (from === undefined && to === undefined) return current;
  const matches = new Set<number>();
  for (const [date, positions] of index.fields.get("issuedOn") ?? []) {
    if ((from === undefined || date >= from) && (to === undefined || date <= to)) {
      for (const position of positions) matches.add(position);
    }
  }
  return intersect(current, matches);
};

/** Use indexed candidates, then the projection's authoritative matcher to keep server semantics. */
const selectIndexed = (
  indexes: Map<string, QueryIndex>,
  cacheKey: string,
  collection: CachedCollection,
  query: Query,
  items: ReadonlyArray<Schema.Json>,
  matches: (row: Row, query: Query) => Option.Option<boolean>,
): Option.Option<ReadonlyArray<Schema.Json>> => {
  const index = indexFor(indexes, cacheKey, collection, items);
  if (Option.isNone(index)) return Option.none();
  if (Arr.some(requiredIndexes(collection, query), (field) => index.value.incomplete.has(field))) {
    return Option.none();
  }
  const selected: Schema.Json[] = [];
  for (const position of indexedRows(collection, query, index.value)) {
    const item = Arr.get(items, position);
    if (Option.isNone(item)) continue;
    const row = asRow(item.value);
    if (Option.isNone(row)) return Option.none();
    const matched = matches(row.value, query);
    if (Option.isNone(matched)) return Option.none();
    if (matched.value) selected.push(item.value);
  }
  return Option.some(selected);
};

export const QueryIndexing = { selectIndexed, queryFields } as const;

interface ExpenseFields {
  readonly supplierName: string | null;
  readonly supplierDocumentNumber: string | null;
  readonly variableSymbol?: string | null;
  readonly category: string | null;
  readonly tags: ReadonlyArray<string>;
}

// Screens can also search partially loaded server pages. Key the index by the immutable
// displayed rows, so replacing the page releases the index with it.
const expenseIndexes = new WeakMap<ReadonlyArray<ExpenseFields>, Map<string, Set<number>>>();
const expenseText = (item: ExpenseFields) =>
  Str.toLowerCase(
    Arr.join(
      [
        item.supplierName ?? "",
        item.supplierDocumentNumber ?? "",
        item.variableSymbol ?? "",
        item.category ?? "",
        ...item.tags,
      ],
      " ",
    ),
  );

const expenseIndex = (items: ReadonlyArray<ExpenseFields>) => {
  const cached = expenseIndexes.get(items);
  if (cached !== undefined) return cached;
  const text = new Map<string, Set<number>>();
  for (const [position, item] of items.entries()) {
    for (const gram of grams(expenseText(item))) addText(text, gram, position);
  }
  expenseIndexes.set(items, text);
  return text;
};

const search = <A extends ExpenseFields>(
  items: ReadonlyArray<A>,
  input: string,
): ReadonlyArray<A> => {
  const needle = Str.toLowerCase(Str.trim(input));
  if (needle === "") return items;
  const positions = textPostings("expenses", needle, { text: expenseIndex(items) });
  const candidates =
    positions === null
      ? items
      : Arr.getSomes(Arr.map([...positions], (position) => Arr.get(items, position)));
  return Arr.filter(candidates, (item) => Str.includes(needle)(expenseText(item)));
};

export const ExpenseSearch = { search } as const;
