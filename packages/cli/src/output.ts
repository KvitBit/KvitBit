/**
 * What commands print. `--json` prints the response as the API sends it, re-encoded through the
 * endpoint's schema so dates and decimals keep their wire form. Text mode is for people and may
 * change between versions; scripts should use `--json`.
 */
import * as Arr from "effect/Array";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Rec from "effect/Record";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";

type Json = Schema.Json;
type JsonObject = Schema.JsonObject;

export const isJsonArray = (value: Json | undefined): value is Schema.JsonArray =>
  Arr.isArray(value);
export const isJsonObject = (value: Json | undefined): value is JsonObject =>
  Predicate.isObjectKeyword(value) && !Arr.isArray(value);
// Encoding a Json value to text cannot fail; the fallback only satisfies the Option.
const encodeCompact = Schema.encodeOption(Schema.fromJsonString(Schema.Json));
const encodeIndented = Schema.encodeOption(Schema.fromJsonString(Schema.Json, { space: 2 }));
const compact = (value: Json) => Option.getOrElse(encodeCompact(value), () => String(value));
const indented = (value: Json) => Option.getOrElse(encodeIndented(value), () => String(value));

/** Fields that identify a row in a list, in display order. */
const SUMMARY_FIELDS = [
  "id",
  "number",
  "name",
  "bookedOn",
  "direction",
  "amount",
  "status",
  "kind",
  "ico",
  "variableSymbol",
  "counterpartyName",
  "issuedOn",
  "dueOn",
];

const MoneyJson = Schema.Struct({ amount: Schema.String, currency: Schema.String });
const decodeMoney = Schema.decodeUnknownOption(MoneyJson, { onExcessProperty: "error" });

const scalar = (value: Json): string => {
  if (value === null) return "-";
  if (Predicate.isString(value)) return value;
  if (Predicate.isNumber(value) || Predicate.isBoolean(value)) return String(value);
  return compact(value);
};

/** `key: value` lines, keys padded to one column. */
export const renderRecord = (record: JsonObject): string => {
  const entries = Rec.toEntries(record);
  const width = Arr.reduce(entries, 0, (max, [key]) => Math.max(max, key.length));
  return Arr.join(
    Arr.map(entries, ([key, value]) => `${Str.padEnd(width + 1)(`${key}:`)} ${scalar(value)}`),
    "\n",
  );
};

const summaryField = (value: Json | undefined): ReadonlyArray<string> => {
  if (value === undefined) return [];
  const money = decodeMoney(value);
  if (Option.isSome(money)) return [`${money.value.amount} ${money.value.currency}`];
  if (isJsonObject(value) || isJsonArray(value)) return [];
  return [scalar(value)];
};

const summaryLine = (item: Json): string => {
  if (!isJsonObject(item)) return scalar(item);
  const parts = Arr.flatMap(SUMMARY_FIELDS, (field) => summaryField(item[field]));
  return parts.length === 0 ? compact(item) : Arr.join(parts, "  ");
};

const renderPage = (page: JsonObject): string => {
  const { items, nextCursor: cursor } = page;
  const rows = isJsonArray(items) ? items : [];
  const lines = rows.length === 0 ? ["No results."] : Arr.map(rows, summaryLine);
  return Arr.join(
    Predicate.isString(cursor) ? [...lines, `More results: --cursor ${cursor}`] : lines,
    "\n",
  );
};

/** Text rendering of an API response: pages as one row per item, records as `key: value`. */
export const renderText = (value: Json): string => {
  if (isJsonArray(value)) return Arr.join(Arr.map(value, summaryLine), "\n");
  if (!isJsonObject(value)) return scalar(value);
  return "items" in value && "nextCursor" in value ? renderPage(value) : renderRecord(value);
};

export const printJson = (value: Json) => Console.log(indented(value));

/** Compact JSON, one line, for error reports on stderr. */
export const jsonLine = (value: Json) => compact(value);

export interface Printer {
  /** Prints a decoded response through the schema it was decoded with. */
  readonly value: <S extends Schema.Top & { readonly EncodingServices: never }>(
    schema: S,
  ) => (value: S["Type"]) => Effect.Effect<void, Schema.SchemaError>;
  /** Prints the outcome of an action whose response has no body. */
  readonly done: (result: JsonObject, message: string) => Effect.Effect<void>;
}

export const printer = (json: boolean): Printer => ({
  value: (schema) =>
    Effect.fn("cli.print")(function* (value) {
      const encoded = yield* Schema.encodeEffect(Schema.toCodecJson(schema))(value);
      yield* json ? printJson(encoded) : Console.log(renderText(encoded));
    }),
  done: (result, message) => (json ? printJson(result) : Console.log(message)),
});
