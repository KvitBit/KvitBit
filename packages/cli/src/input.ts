/** `--input` values: inline JSON, or `@path` to read JSON from a file. */
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import { usageFailure } from "./errors";

const invalidInput = usageFailure("invalid_input");
const JsonText = Schema.fromJsonString(Schema.Json);

const readText = Effect.fn("cli.readInputText")(function* (raw: string) {
  if (!Str.startsWith("@")(raw)) return raw;
  const file = Str.slice(1)(raw);
  const fs = yield* FileSystem.FileSystem;
  return yield* fs
    .readFileString(file)
    .pipe(Effect.mapError(() => invalidInput(`Cannot read the input file ${file}.`)));
});

export const readJson = Effect.fn("cli.readJson")(function* (raw: string) {
  const text = yield* readText(raw);
  return yield* Schema.decodeEffect(JsonText)(text).pipe(
    Effect.mapError(() => invalidInput("--input is not valid JSON.")),
  );
});

/**
 * Decodes a JSON value with the endpoint's payload schema through its JSON codec (the wire
 * form), so a mismatch is a usage error before any request is sent.
 */
export const decodeInput =
  <S extends Schema.Top & { readonly DecodingServices: never }>(schema: S) =>
  (value: Schema.Json) =>
    Schema.decodeEffect(Schema.toCodecJson(schema))(value).pipe(
      Effect.mapError((error) =>
        invalidInput(`The input does not match the API: ${error.message}`),
      ),
    );

/** Reads `--input` when given, else `{}` (commands that also take field flags). */
export const readOptionalJson = (raw: Option.Option<string>) =>
  Option.match(raw, {
    onNone: () => Effect.succeed<Schema.Json>({}),
    onSome: readJson,
  });
