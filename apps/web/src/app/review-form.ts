import * as Equal from "effect/Equal";
import * as Option from "effect/Option";
import * as Rec from "effect/Record";
import * as Schema from "effect/Schema";

const isRecord = Schema.is(Schema.JsonObject);
export const encodeForm =
  <A>(schema: Schema.Codec<A, unknown>) =>
  (value: A) =>
    Option.getOrUndefined(
      Schema.encodeOption(Schema.toCodecJson(schema))(value).pipe(
        Option.flatMap(Schema.decodeUnknownOption(Schema.JsonObject)),
      ),
    );

// Apply only controls the user actually changed. A complete replacement may contain defaults
// (e.g. email translations and preferred series) the web form never rendered.
export const applyFormChanges =
  (candidate: Schema.JsonObject) =>
  (before: Schema.JsonObject, after: Schema.JsonObject): Schema.JsonObject => {
    const result = { ...candidate };
    for (const key of new Set([
      ...Rec.keys<string, Schema.Json>(before),
      ...Rec.keys<string, Schema.Json>(after),
    ])) {
      const old = before[key];
      const value = after[key];
      if (Equal.equals(old, value)) continue;
      if (value === undefined) delete result[key];
      else if (isRecord(old) && isRecord(value) && isRecord(candidate[key]))
        result[key] = applyFormChanges(candidate[key])(old, value);
      else result[key] = value;
    }
    return result;
  };
