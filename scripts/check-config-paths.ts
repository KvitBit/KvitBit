import * as BunRuntime from "@effect/platform-bun/BunRuntime";
import * as BunServices from "@effect/platform-bun/BunServices";
import * as Arr from "effect/Array";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as EffectRecord from "effect/Record";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import { findUnmatchedInputParts } from "./turbo-cache-guard/match";

// Moves leave these paths behind silently: an override that matches no file stops applying,
// and a baseline entry for a vanished file keeps an old limit on the books. The Turbo task
// hashes every TypeScript source, so deleting a named file invalidates its cached pass.
const EFFECT_CONFIG = "tsconfig.effect.json";
const CRAP_BASELINE = "crapload-crap-baseline.json";

const EffectConfigSchema = Schema.Struct({
  compilerOptions: Schema.Struct({
    plugins: Schema.Array(
      Schema.Struct({
        overrides: Schema.Struct({ include: Schema.Array(Schema.String) }).pipe(
          Schema.Array,
          Schema.optionalKey,
        ),
      }),
    ),
  }),
});

const BaselineSchema = Schema.fromJsonString(
  Schema.Struct({ entries: Schema.Record(Schema.String, Schema.Unknown) }),
);

class ConfigPathsError extends Schema.TaggedError<
  ConfigPathsError,
  { readonly brand: unique symbol }
>()("ConfigPathsError", { message: Schema.String }) {}

const parseJsonc = (file: string, text: string) =>
  Effect.try({
    try: (): unknown => Bun.JSONC.parse(text),
    catch: (cause) => ConfigPathsError.make({ message: `${file} is not valid JSONC: ${cause}` }),
  });

/** Root-relative patterns match as Turbo cache guard inputs do: each brace literal must exist. */
const reportUnmatched = Effect.fn("ConfigPaths.reportUnmatched")(function* (
  root: string,
  label: string,
  patterns: ReadonlyArray<string>,
) {
  const issues = yield* Effect.forEach(
    patterns,
    (pattern) =>
      Effect.map(findUnmatchedInputParts(pattern, [root]), (parts) =>
        Arr.map(parts, (part) =>
          part === pattern
            ? `${label} "${pattern}" matches no file`
            : `${label} "${pattern}" names missing file "${part}"`,
        ),
      ),
    { concurrency: "unbounded" },
  );
  return Arr.flatten(issues);
});

/**
 * Override includes that name a path must match a file. Patterns rooted at `**` describe a
 * naming convention (`**\/*.spec.tsx`) rather than a location, so they may match nothing.
 */
export const findStaleOverrideIncludes = Effect.fn("ConfigPaths.findStaleOverrideIncludes")(
  function* (root: string) {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const text = yield* fs.readFileString(path.join(root, EFFECT_CONFIG));
    const config = yield* parseJsonc(EFFECT_CONFIG, text).pipe(
      Effect.flatMap(Schema.decodeUnknownEffect(EffectConfigSchema)),
    );
    const includes = Arr.dedupe(
      Arr.flatMap(config.compilerOptions.plugins, (plugin) =>
        Arr.flatMap(plugin.overrides ?? [], (override) => override.include),
      ),
    );
    const located = Arr.filter(includes, (include) => !Str.startsWith("**/")(include));
    return yield* reportUnmatched(root, `${EFFECT_CONFIG}: override include`, located);
  },
);

/**
 * Baseline keys are `<path>::<unit>`; each path must still be a file. The paths are literal,
 * not globs: Expo route files such as `app/w/[ws]/index.tsx` contain brackets.
 */
export const findStaleBaselinePaths = Effect.fn("ConfigPaths.findStaleBaselinePaths")(function* (
  root: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const text = yield* fs.readFileString(path.join(root, CRAP_BASELINE));
  const baseline = yield* Schema.decodeEffect(BaselineSchema)(text);
  const files = Arr.dedupe(
    Arr.map(EffectRecord.keys(baseline.entries), (key) => Str.split("::")(key)[0] ?? key),
  );
  const missing = yield* Effect.filter(
    files,
    (file) =>
      fs.stat(path.join(root, file)).pipe(
        Effect.map((info) => info.type !== "File"),
        Effect.orElseSucceed(() => true),
      ),
    { concurrency: "unbounded" },
  );
  return Arr.map(missing, (file) => `${CRAP_BASELINE}: entry file "${file}" matches no file`);
});

export const checkConfigPaths = Effect.fn("ConfigPaths.check")(function* (root: string) {
  const [overrides, baseline] = yield* Effect.all(
    [findStaleOverrideIncludes(root), findStaleBaselinePaths(root)],
    { concurrency: 2 },
  );
  return [...overrides, ...baseline];
});

const main = Effect.fn("ConfigPaths.main")(function* () {
  const path = yield* Path.Path;
  const root = path.resolve(import.meta.dir, "..");
  const issues = yield* checkConfigPaths(root);
  if (issues.length > 0) {
    yield* Console.error(Arr.join(issues, "\n"));
    return yield* ConfigPathsError.make({
      message: `${issues.length} config path(s) name files that do not exist.`,
    });
  }
  yield* Console.log("Config paths: every override include and baseline entry names a file.");
});

if (import.meta.main) {
  BunRuntime.runMain(main().pipe(Effect.provide(BunServices.layer)));
}
