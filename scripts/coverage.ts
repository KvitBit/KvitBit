import * as BunRuntime from "@effect/platform-bun/BunRuntime";
import * as BunServices from "@effect/platform-bun/BunServices";
import { transformEtsx } from "@kvitbit/effect-ui-jsx";
import * as Arr from "effect/Array";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";

class CoverageError extends Schema.TaggedError<CoverageError, { readonly brand: unique symbol }>()(
  "CoverageError",
  {
    message: Schema.String,
  },
) {}

const PackageManifest = Schema.Struct({
  packageManager: Schema.optional(Schema.String),
});

const pinnedBunPrefix = /^bun@([^\s+]+)/;

/** Extract the pinned Bun version from a package.json `packageManager` field. */
export const pinnedBunVersion = (packageManager: string | undefined): Option.Option<string> => {
  if (packageManager === undefined) return Option.none();
  const match = pinnedBunPrefix.exec(Str.trim(packageManager));
  return match?.[1] === undefined ? Option.none() : Option.some(match[1]);
};

/** Reject coverage runs whose Bun runtime differs from package.json's pinned Bun version. */
export const checkPinnedBunVersion = (input: {
  readonly actual: string;
  readonly packageManager: string | undefined;
}): Effect.Effect<void, CoverageError> => {
  const expected = pinnedBunVersion(input.packageManager);
  if (Option.isNone(expected) || expected.value === input.actual) return Effect.void;
  return CoverageError.make({
    message: `Coverage requires Bun ${expected.value} (pinned in package.json), but running Bun ${input.actual}. Bun's line instrumentation varies across versions and breaks the Crapload baseline.`,
  });
};

const requirePinnedBunVersion = Effect.fn("Coverage.requirePinnedBunVersion")(function* (
  root: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const pathApi = yield* Path.Path;
  const manifestText = yield* fs.readFileString(pathApi.join(root, "package.json"));
  const manifest = yield* Schema.decodeEffect(Schema.fromJsonString(PackageManifest))(manifestText);
  yield* checkPinnedBunVersion({
    actual: Bun.version,
    packageManager: manifest.packageManager,
  });
});

interface WorkspaceTarget {
  readonly path: string;
  readonly testArgs: readonly string[];
}

const WORKSPACES: readonly WorkspaceTarget[] = [
  { path: "packages/domain", testArgs: ["--pass-with-no-tests"] },
  { path: "packages/api-contract", testArgs: ["--pass-with-no-tests"] },
  { path: "packages/brand", testArgs: ["--pass-with-no-tests"] },
  { path: "packages/db", testArgs: ["--pass-with-no-tests"] },
  { path: "packages/ui-port", testArgs: ["--pass-with-no-tests"] },
  { path: "packages/local-adapters", testArgs: ["--pass-with-no-tests"] },
  { path: "packages/effect-ui-jsx", testArgs: ["test"] },
  { path: "packages/adapters", testArgs: ["--pass-with-no-tests"] },
  { path: "packages/core", testArgs: ["--pass-with-no-tests"] },
  { path: "packages/cli", testArgs: [] },
  { path: "apps/server", testArgs: ["--pass-with-no-tests"] },
  { path: "apps/web", testArgs: ["test"] },
  { path: "apps/mobile", testArgs: [] },
  {
    path: "infra/alchemy",
    // The Docker role sandbox exercises shell scripts and SQL. CI runs it in the regular test job.
    testArgs: [
      "--pass-with-no-tests",
      "--test-name-pattern",
      "^(?!.*PostgreSQL 17 (?:init and reconcile|rejects runtime ownership|allows inactive|revokes database CREATE))",
    ],
  },
];

const rewriteLcovPaths = (
  lcov: string,
  root: string,
  workspaceDir: string,
  pathApi: Path.Path,
): string => {
  const lines = Str.split("\n")(lcov);
  const rewritten = Arr.map(lines, (line) => {
    if (!Str.startsWith("SF:")(line)) return line;
    const raw = Str.slice(3)(line);
    if (Str.isEmpty(raw)) return line;
    const absolute = pathApi.isAbsolute(raw) ? raw : pathApi.resolve(workspaceDir, raw);
    const relative = Str.replaceAll("\\", "/")(pathApi.relative(root, absolute));
    return `SF:${relative}`;
  });
  return Arr.join(rewritten, "\n");
};

// A test that imports a `data:` module gets an LCOV record whose SF is that URL. No file backs it,
// and Crapload fails on the stat. A scheme of two or more letters leaves Windows drive paths alone.
const urlSource = /^SF:[a-z][a-z\d+.-]+:/im;

/** Whether an LCOV record covers a file rather than a module loaded from a URL. */
export const isFileRecord = (record: string): boolean => !urlSource.test(record);

const lcovLineHit = /^DA:(\d+),(\d+)(?:,.*)?$/;
const lcovLineFields = /^(?:DA|LF|LH):/;
const lcovRecordEnd = /^end_of_record$/m;

const lineStarts = (text: string) => [
  0,
  ...Array.from(
    Str.matchAll(/\r\n|[\n\r\u2028\u2029]/g)(text),
    (match) => (match.index ?? 0) + match[0].length,
  ),
];

const lineAt = (starts: readonly number[], offset: number): number => {
  let first = 0;
  let last = starts.length;
  while (first + 1 < last) {
    const middle = Math.floor((first + last) / 2);
    if ((starts[middle] ?? Number.POSITIVE_INFINITY) <= offset) first = middle;
    else last = middle;
  }
  return first + 1;
};

export const mapEtsxLineHits = (input: {
  readonly source: string;
  readonly fileName: string;
  readonly hits: ReadonlyMap<number, number>;
}) => {
  const { source, fileName, hits } = input;
  const transformed = transformEtsx(source, { fileName });
  const generatedLines = lineStarts(transformed.text);
  const originalLines = lineStarts(source);
  const mapped = new Map<number, number>();
  // Kind 0 is a verbatim span in the content mapper protocol.
  for (const [start, length, original, , kind] of transformed.mappings ?? []) {
    for (let offset = start; offset < start + length; offset++) {
      const count = hits.get(lineAt(generatedLines, offset));
      if (count === undefined) continue;
      const line = lineAt(originalLines, kind === 0 ? original + offset - start : original);
      mapped.set(line, Math.max(count, mapped.get(line) ?? 0));
    }
  }
  return mapped;
};

const mapEtsxCoverage = Effect.fn("Coverage.mapEtsx")(function* (record: string, root: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const lines = Str.split("\n")(record);
  const source = Arr.findFirst(lines, Str.startsWith("SF:")).pipe(
    Option.map(Str.slice(3)),
    Option.getOrUndefined,
  );
  if (source === undefined || !Str.endsWith(".etsx")(source)) return record;
  const contents = yield* fs.readFileString(path.resolve(root, source));
  const hits = new Map<number, number>();
  for (const line of lines) {
    const match = lcovLineHit.exec(line);
    if (match !== null) {
      hits.set(Number(match[1]), Number(match[2]));
    } else if (Str.startsWith("DA:")(line)) {
      return yield* CoverageError.make({
        message: `Invalid .etsx coverage record in ${source}: ${line}`,
      });
    }
  }
  const mapped = mapEtsxLineHits({ source: contents, fileName: source, hits });
  const entries = [...mapped].sort(([a], [b]) => a - b);
  return Arr.join(
    [
      ...Arr.filter(lines, (line) => !lcovLineFields.test(line)),
      ...Arr.map(entries, ([line, count]) => `DA:${line},${count}`),
      `LF:${entries.length}`,
      `LH:${Arr.filter(entries, ([, count]) => count > 0).length}`,
    ],
    "\n",
  );
});

const collectWorkspaceCoverage = Effect.fn("Coverage.collectWorkspace")(function* (
  root: string,
  tempDir: string,
  target: WorkspaceTarget,
) {
  const fs = yield* FileSystem.FileSystem;
  const pathApi = yield* Path.Path;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const workspaceDir = pathApi.join(root, target.path);
  const outDir = pathApi.join(tempDir, Str.replaceAll("/", "-")(target.path));

  yield* Console.log(`> coverage: ${target.path}`);
  const exitCode = yield* spawner.exitCode(
    ChildProcess.make(
      process.execPath,
      [
        "test",
        ...target.testArgs,
        "--coverage",
        "--coverage-reporter=lcov",
        `--coverage-dir=${outDir}`,
      ],
      { cwd: workspaceDir, stdout: "inherit", stderr: "inherit" },
    ),
  );
  if (exitCode !== 0) {
    return yield* CoverageError.make({
      message: `Tests failed in ${target.path} (exit ${String(exitCode)})`,
    });
  }

  const lcovPath = pathApi.join(outDir, "lcov.info");
  if (!(yield* fs.exists(lcovPath))) {
    return yield* CoverageError.make({ message: `Bun produced no LCOV report in ${target.path}.` });
  }
  const raw = yield* fs.readFileString(lcovPath);
  if (Str.isEmpty(Str.trim(raw))) {
    return yield* CoverageError.make({
      message: `Bun produced an empty LCOV report in ${target.path}.`,
    });
  }
  const records = Str.split(lcovRecordEnd)(Str.trimEnd(raw));
  records.pop();
  const mapped = yield* Effect.forEach(
    Arr.filter(records, isFileRecord),
    (record) =>
      mapEtsxCoverage(Str.trim(rewriteLcovPaths(record, root, workspaceDir, pathApi)), root),
    { concurrency: 1 },
  );
  return `${Arr.join(mapped, "\nend_of_record\n")}\nend_of_record\n`;
});

const runSingleWorkspace = Effect.fn("Coverage.workspace")(function* (workspacePath: string) {
  const fs = yield* FileSystem.FileSystem;
  const pathApi = yield* Path.Path;
  const root = yield* pathApi.fromFileUrl(new URL("..", import.meta.url));
  yield* requirePinnedBunVersion(root);
  const target = Option.getOrUndefined(
    Arr.findFirst(WORKSPACES, (ws) => ws.path === workspacePath),
  );
  if (target === undefined) {
    return yield* CoverageError.make({ message: `Unknown coverage workspace: ${workspacePath}` });
  }
  const tempDir = yield* fs.makeTempDirectoryScoped({ prefix: "kvitbit-coverage-" });
  const chunk = yield* collectWorkspaceCoverage(root, tempDir, target);
  const outDir = pathApi.join(root, target.path, "coverage");
  yield* fs.makeDirectory(outDir, { recursive: true });
  const outPath = pathApi.join(outDir, "lcov.info");
  yield* fs.writeFileString(outPath, `${Str.trimEnd(chunk)}\n`);
  yield* Console.log(`Wrote workspace LCOV coverage to ${outPath}`);
});

const mergeWorkspaceCoverage = Effect.fn("Coverage.merge")(function* () {
  const fs = yield* FileSystem.FileSystem;
  const pathApi = yield* Path.Path;
  const root = yield* pathApi.fromFileUrl(new URL("..", import.meta.url));
  const chunks: Array<string> = [];
  for (const target of WORKSPACES) {
    const lcovPath = pathApi.join(root, target.path, "coverage", "lcov.info");
    if (!(yield* fs.exists(lcovPath))) {
      return yield* CoverageError.make({
        message: `Missing workspace LCOV report: ${lcovPath}. Run turbo run coverage first.`,
      });
    }
    const fileText = yield* fs.readFileString(lcovPath);
    const raw = Str.trimEnd(fileText);
    if (Str.isEmpty(raw)) {
      return yield* CoverageError.make({
        message: `Empty workspace LCOV report: ${lcovPath}.`,
      });
    }
    chunks.push(raw);
  }
  const coverageDir = pathApi.join(root, "coverage");
  yield* fs.makeDirectory(coverageDir, { recursive: true });
  const mergedPath = pathApi.join(coverageDir, "lcov.info");
  yield* fs.writeFileString(mergedPath, `${Arr.join(chunks, "\n")}\n`);
  yield* Console.log(`Wrote merged LCOV coverage to ${mergedPath}`);
});

const collectAllCoverage = Effect.fn("Coverage.run")(function* (filter: readonly string[]) {
  const fs = yield* FileSystem.FileSystem;
  const pathApi = yield* Path.Path;
  const root = yield* pathApi.fromFileUrl(new URL("..", import.meta.url));
  yield* requirePinnedBunVersion(root);
  const selected =
    filter.length === 0
      ? WORKSPACES
      : Arr.filter(WORKSPACES, (ws) =>
          Arr.some(filter, (arg) => ws.path === arg || Str.startsWith(`${arg}/`)(ws.path)),
        );

  if (selected.length === 0) {
    return yield* CoverageError.make({
      message: `No workspaces matched filter: ${Arr.join(filter, ", ")}`,
    });
  }

  const tempDir = yield* fs.makeTempDirectoryScoped({ prefix: "kvitbit-coverage-" });
  const chunks: Array<string> = [];
  for (const target of selected) {
    const chunk = yield* collectWorkspaceCoverage(root, tempDir, target);
    chunks.push(Str.trimEnd(chunk));
  }

  const coverageDir = pathApi.join(root, "coverage");
  yield* fs.makeDirectory(coverageDir, { recursive: true });
  const mergedPath = pathApi.join(coverageDir, "lcov.info");
  const content = `${Arr.join(chunks, "\n")}\n`;
  yield* fs.writeFileString(mergedPath, content);
  yield* Console.log(`Wrote merged LCOV coverage to ${mergedPath}`);
});

const cliProgram = Effect.fn("cliProgram")(function* (args: ReadonlyArray<string>) {
  if (args.includes("--help") || args.includes("-h")) {
    yield* Console.log(
      "Usage: bun run coverage [workspace-path...] | --workspace <path> | --merge",
    );
    return;
  }
  if (args.includes("--merge")) {
    yield* mergeWorkspaceCoverage();
    return;
  }
  const wsIdx = args.indexOf("--workspace");
  const workspace = wsIdx !== -1 ? args[wsIdx + 1] : undefined;
  if (workspace !== undefined) {
    yield* runSingleWorkspace(workspace);
    return;
  }
  yield* collectAllCoverage(args);
});

if (import.meta.main) {
  const args = Bun.argv.slice(2);
  BunRuntime.runMain(cliProgram(args).pipe(Effect.scoped, Effect.provide(BunServices.layer)));
}
