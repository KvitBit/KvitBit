/** `--input` values: inline JSON, or `@path` to read JSON from a file. */
import { STRICT_REQUEST } from "@kvitbit/api-contract";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Stdio from "effect/Stdio";
import * as Stream from "effect/Stream";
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
    .pipe(
      Effect.mapError((error) =>
        invalidInput(`Cannot read the input file ${file} (${error.reason._tag}).`),
      ),
    );
});

export const readJson = Effect.fn("cli.readJson")(function* (raw: string) {
  const text = yield* readText(raw);
  return yield* Schema.decodeEffect(JsonText)(text).pipe(
    Effect.catch((error) =>
      Effect.logDebug("--input failed to parse as JSON", error).pipe(
        Effect.andThen(Effect.fail(invalidInput("--input is not valid JSON."))),
      ),
    ),
  );
});

/**
 * Decodes a JSON value with the endpoint's schema through its JSON codec (the wire form), with
 * the server's strict options, so unknown fields and bad values fail before any request is sent.
 */
const decodeStrict =
  (prefix: string) =>
  <S extends Schema.Top & { readonly DecodingServices: never }>(schema: S) =>
  (value: Schema.Json) =>
    Schema.decodeEffect(
      Schema.toCodecJson(schema),
      STRICT_REQUEST,
    )(value).pipe(Effect.mapError((error) => invalidInput(`${prefix}: ${error.message}`)));

/** `--input` against the endpoint's payload schema. */
export const decodeInput = decodeStrict("The input does not match the API");

/** Flag values against the endpoint's query or payload schema. */
export const decodeFlags = decodeStrict("Invalid flag value");

/** Reads `--input` when given, else `{}` (commands that also take field flags). */
export const readOptionalJson = (raw: Option.Option<string>) =>
  Option.match(raw, {
    onNone: () => Effect.succeed<Schema.Json>({}),
    onSome: readJson,
  });

/** Reads an API key from stdin, keeping it out of shell history and the process list. */
export const readStdinKey = Effect.fn("cli.readStdinKey")(function* () {
  const stdio = yield* Stdio.Stdio;
  const text = yield* stdio.stdin.pipe(Stream.decodeText, Stream.mkString);
  return Str.trim(text);
});
