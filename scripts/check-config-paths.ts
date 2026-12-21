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

// Moves leave these paths behind silently: an override that matches no file stops applying,
// and a baseline entry for a vanished file keeps an old limit on the books. The Turbo task
// hashes every TypeScript source, so deleting a named file invalidates its cached pass.
const EFFECT_CONFIG = "tsconfig.effect.json";
const CRAP_BASELINE = "crapload-crap-baseline.json";

const GLOB_META = /[*?[\]{}]/;
const IGNORED_SEGMENT = /(^|\/)(node_modules|dist|\.turbo|\.expo|\.cache)(\/|$)/;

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

/** Splits a pattern into the literal directory before its first glob segment and the rest. */
const splitGlob = (pattern: string) => {
  const segments = Str.split("/")(pattern);
  const firstGlob = Arr.findFirstIndex(segments, (segment) => GLOB_META.test(segment));
  if (firstGlob._tag === "None") return undefined;
  return {
    dir: Arr.join(Arr.take(segments, firstGlob.value), "/"),
    glob: Arr.join(Arr.drop(segments, firstGlob.value), "/"),
  };
};

const globMatchesFile = (cwd: string, glob: string): boolean => {
  for (const match of new Bun.Glob(glob).scanSync({ cwd, onlyFiles: true, dot: true })) {
    if (!IGNORED_SEGMENT.test(match)) return true;
  }
  return false;
};

/** True when a root-relative path names an existing file or a glob matches at least one. */
const patternMatches = Effect.fn("ConfigPaths.patternMatches")(function* (
  root: string,
  pattern: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const parts = splitGlob(pattern);
  if (parts === undefined) {
    return yield* fs.stat(path.join(root, pattern)).pipe(
      Effect.map((info) => info.type === "File"),
      Effect.orElseSucceed(() => false),
    );
  }
  const cwd = path.join(root, parts.dir);
  const dirExists = yield* fs.exists(cwd);
  return dirExists && globMatchesFile(cwd, parts.glob);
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
    return yield* Effect.filter(located, (include) =>
      Effect.map(patternMatches(root, include), (matched) => !matched),
    );
  },
);

/** Baseline keys are `<path>::<unit>`; each path must still be a file. */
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
  return yield* Effect.filter(files, (file) =>
    Effect.map(patternMatches(root, file), (matched) => !matched),
  );
});

export const checkConfigPaths = Effect.fn("ConfigPaths.check")(function* (root: string) {
  const [overrides, baseline] = yield* Effect.all(
    [findStaleOverrideIncludes(root), findStaleBaselinePaths(root)],
    { concurrency: 2 },
  );
  return [
    ...Arr.map(
      overrides,
      (include) => `${EFFECT_CONFIG}: override include "${include}" matches no file`,
    ),
    ...Arr.map(baseline, (file) => `${CRAP_BASELINE}: entries name missing file "${file}"`),
  ];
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
