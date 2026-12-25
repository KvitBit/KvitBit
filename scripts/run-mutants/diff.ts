import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";

const decodeQuotedPath = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.String));
const TRAILING_SLASHES = /\/+$/;
const LEADING_B_PREFIX = /^b\//;

const normalizeDirPrefix = (packageDir: string): string => {
  const trimmed = Str.replace(TRAILING_SLASHES, "")(packageDir);
  return `${trimmed}/`;
};

const extractNewPathFromSection = (
  lines: ReadonlyArray<string>,
): Option.Option<Option.Option<string>> => {
  for (const line of lines) {
    if (Str.startsWith("@@")(line)) return Option.none();
    if (!Str.startsWith("+++ ")(line)) continue;
    const afterPrefix = Str.slice(4)(line);
    const tabIndex = Str.indexOf("\t")(afterPrefix);
    const raw = Option.isSome(tabIndex) ? Str.slice(0, tabIndex.value)(afterPrefix) : afterPrefix;
    if (raw === "/dev/null") return Option.none();
    if (Str.startsWith('"')(raw)) {
      const decoded = decodeQuotedPath(raw);
      if (Option.isNone(decoded)) {
        // Conservatively signal an unparseable quoted path so we never drop a matching section.
        return Option.some(Option.none());
      }
      return Option.some(Option.some(Str.replace(LEADING_B_PREFIX, "")(decoded.value)));
    }
    return Option.some(Option.some(Str.replace(LEADING_B_PREFIX, "")(raw)));
  }
  return Option.none();
};

const splitDiffSections = (fullDiff: string): ReadonlyArray<ReadonlyArray<string>> => {
  const rawLines = Str.split("\n")(fullDiff);
  const lines = rawLines.at(-1) === "" ? Arr.dropRight(rawLines, 1) : rawLines;
  const sections: Array<Array<string>> = [];
  let current: Array<string> | undefined;
  for (const line of lines) {
    if (Str.startsWith("diff --git ")(line)) {
      current = [line];
      sections.push(current);
    } else if (current !== undefined) {
      current.push(line);
    }
  }
  return sections;
};

/**
 * Filter a whole-repo unified diff down to file sections targeting `packageDir`.
 * Preserves rename headers and hunk lines exactly as git emitted them for the full repo,
 * so cross-package renames and plain copies hash differently while unrelated changes outside
 * `packageDir` keep the same hash.
 */
export const extractPackageDiff = (params: {
  readonly fullDiff: string;
  readonly packageDir: string;
}): string => {
  if (params.fullDiff === "") return "";
  const prefix = normalizeDirPrefix(params.packageDir);
  const matched = Arr.filter(splitDiffSections(params.fullDiff), (section) => {
    const newPath = extractNewPathFromSection(section);
    if (Option.isNone(newPath)) return false;
    if (Option.isNone(newPath.value)) return true;
    return Str.startsWith(prefix)(newPath.value.value);
  });
  return Arr.join(
    Arr.map(matched, (section) => Arr.join(section, "\n")),
    "\n",
  );
};

const hasUnifiedDiffFileHeader = (fullDiff: string): boolean =>
  Arr.some(Str.split("\n")(fullDiff), Str.startsWith("+++ "));

export const hashPackageDiff = (params: {
  readonly fullDiff: string;
  readonly packageDir: string;
}): string => Bun.CryptoHasher.hash("sha256", extractPackageDiff(params), "hex");

/** Run the exact whole-repo `git diff` that mutant-cafe runs and hash only sections for `packageDir`. */
export const computePackageDiffSha = (params: {
  readonly repoRoot: string;
  readonly packageDir: string;
  readonly range: string;
}): Effect.Effect<Option.Option<string>> =>
  Effect.tryPromise({
    try: () => {
      const proc = Bun.spawn(["git", "diff", "--no-ext-diff", "--no-color", params.range, "--"], {
        cwd: params.repoRoot,
        stdin: "ignore",
        stdout: "pipe",
        stderr: "ignore",
      });
      return Promise.all([proc.exited, new Response(proc.stdout).text()]).then(([code, stdout]) => {
        if (code !== 0) return Option.none();
        // A non-empty diff with no unified `+++ ` header (e.g., mode-only or 100% pure rename)
        // causes mutant-cafe to raise DiffParseError; bypass cache so it runs directly.
        if (stdout !== "" && !hasUnifiedDiffFileHeader(stdout)) return Option.none();
        return Option.some(hashPackageDiff({ fullDiff: stdout, packageDir: params.packageDir }));
      });
    },
    catch: () => Option.none<string>(),
  }).pipe(Effect.orElseSucceed(() => Option.none<string>()));
