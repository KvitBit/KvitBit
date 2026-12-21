import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Fn from "effect/Function";
import * as Path from "effect/Path";
import * as Str from "effect/String";

const normalizeRelPathPattern = /\/+$/;
const normalizeRelPathPattern2 = /^(\.\/)+/;
const GLOB_META_PATTERN = /[*?[\]{}]/;
const BRACE_GROUP_PATTERN = /\{([^{}]*)\}/;

export const IGNORED_SEGMENT_PATTERN = /(^|\/)(node_modules|dist|\.turbo|\.expo|\.cache)(\/|$)/;

export const normalizeRelPath = (value: string): string =>
  Str.replace(
    normalizeRelPathPattern,
    "",
  )(Str.replace(normalizeRelPathPattern2, "")(Str.replaceAll("\\", "/")(value)));

/** Expands `{a,b}` groups (unnested, as Turbo inputs here use them) into separate patterns. */
export const expandBraces = (pattern: string): ReadonlyArray<string> => {
  const group = BRACE_GROUP_PATTERN.exec(pattern);
  if (group === null) return [pattern];
  const head = Str.slice(0, group.index)(pattern);
  const tail = Str.slice(group.index + group[0].length)(pattern);
  return Arr.flatMap(Str.split(",")(group[1] ?? ""), (alt) => expandBraces(`${head}${alt}${tail}`));
};

const globMatchesAnyFile = (baseAbs: string, pattern: string): boolean => {
  for (const rawPath of new Bun.Glob(pattern).scanSync({
    cwd: baseAbs,
    onlyFiles: true,
    dot: true,
  })) {
    if (!IGNORED_SEGMENT_PATTERN.test(normalizeRelPath(rawPath))) return true;
  }
  return false;
};

const isFile = Effect.fn("CacheGuard.isFile")(function* (absPath: string) {
  const fs = yield* FileSystem.FileSystem;
  return yield* fs.stat(absPath).pipe(
    Effect.map((info) => info.type === "File"),
    Effect.orElseSucceed(() => false),
  );
});

/**
 * Returns the parts of one pattern that match no file under any of `basesAbs`: each literal
 * brace alternative must be a file, and the glob alternatives together must match one.
 */
export const findUnmatchedInputParts = Effect.fn("CacheGuard.findUnmatchedInputParts")(function* (
  pattern: string,
  basesAbs: ReadonlyArray<string>,
) {
  const path = yield* Path.Path;
  const alternatives = expandBraces(pattern);
  const globs = Arr.filter(alternatives, (alt) => GLOB_META_PATTERN.test(alt));
  const literals = Arr.filter(alternatives, (alt) => !GLOB_META_PATTERN.test(alt));
  const missing: Array<string> = [];
  for (const literal of literals) {
    const found = yield* Effect.forEach(basesAbs, (base) => isFile(path.join(base, literal)), {
      concurrency: "unbounded",
    });
    if (!Arr.some(found, Fn.identity)) missing.push(literal);
  }
  const globMatched = Arr.some(globs, (glob) =>
    Arr.some(basesAbs, (base) => globMatchesAnyFile(base, glob)),
  );
  if (globs.length > 0 && !globMatched) missing.push(pattern);
  return missing;
});
