import { parseArgs } from "node:util";
import * as BunRuntime from "@effect/platform-bun/BunRuntime";
import * as BunServices from "@effect/platform-bun/BunServices";
import * as Arr from "effect/Array";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as Str from "effect/String";
import {
  contractionSourceRefs,
  contracts,
  discoverMigrationFiles,
  migrationRoot,
  normalizeSqlTokens,
  tableActions,
  tableHeader,
} from "../infra/alchemy/src/release/migration-contracts";

class MigrationError extends Schema.TaggedError<
  MigrationError,
  { readonly brand: unique symbol }
>()("MigrationError", {
  message: Schema.String,
  cause: Schema.optional(Schema.Unknown),
}) {}

const regexMetacharacters = /[.*+?^${}()|[\]\\]/g;
const migrationPath = /^packages\/db\/drizzle\/[^/]+\/migration\.sql$/;
// This migration predates compatibility checks. The digest limits the exception to its original SQL.
const historicalMigration = {
  path: `${migrationRoot}/20261201142002_push_devices/migration.sql`,
  digest: "f9425d43b947d5029a31f419428735271fc3fc42302b814f617b9874ca69de4f",
};

const dropTables = /^DROP TABLE (?:IF EXISTS )?(.*?)(?: (?:CASCADE|RESTRICT))?$/;
const lastTableIdentifier = /(\S+)(?: \*)? $/;
const pgTableCall = /\bpgTable\s*\(\s*(['"`])([^'"`]+)\1/g;

type ReferenceTarget =
  | { readonly kind: "table"; readonly table: string }
  | { readonly kind: "column"; readonly table: string; readonly column: string };

const decodeIdentifier = (token: string): string | undefined => {
  if (token === "?" || token === "U&?") return undefined;
  return Str.startsWith(token, "@")
    ? decodeURIComponent(Str.slice(token, 1))
    : Str.toLowerCase(token);
};

const identifierPattern = (name: string): string =>
  Str.replaceAll(Str.replace(name, regexMetacharacters, "\\$&"), "_", "_?");

function referenceTargets(tokens: string[]): ReferenceTarget[] {
  const sql = normalizeSqlTokens(tokens);
  const tables = dropTables.exec(sql)?.[1];
  if (tables !== undefined) {
    return Arr.map(Str.split(tables, " , "), (name) => ({
      kind: "table" as const,
      table: Str.split(name, " . ").at(-1) ?? "?",
    }));
  }
  const header = tableHeader.exec(sql)?.[0];
  if (header === undefined) return [];
  const table = lastTableIdentifier.exec(header)?.[1] ?? "?";
  const targets: ReferenceTarget[] = [];
  for (const action of tableActions(Str.split(sql, " "))) {
    const [verb, modifier, ...rest] = Str.split(action, " ");
    if (verb === "DROP" && modifier !== "CONSTRAINT") {
      const args = modifier === "COLUMN" ? rest : [modifier, ...rest];
      targets.push({
        kind: "column",
        table,
        column: (args[0] === "IF" ? args[2] : args[0]) ?? "?",
      });
    }
    if (verb === "RENAME" && modifier !== "CONSTRAINT") {
      if (modifier === "TO") {
        targets.push({ kind: "table", table });
      } else {
        const column = (modifier === "COLUMN" ? rest[0] : modifier) ?? "?";
        targets.push({ kind: "column", table, column });
      }
    }
  }
  return targets;
}

const findMatchingParen = (source: string, openIndex: number): number => {
  let depth = 0;
  let quote: string | null = null;
  for (let i = openIndex; i < source.length; i++) {
    const ch = source[i];
    if (quote !== null) {
      if (ch === "\\") {
        i++;
      } else if (ch === quote) {
        quote = null;
      }
      continue;
    }
    if (ch === "'" || ch === '"' || ch === "`") {
      quote = ch;
    } else if (ch === "(") {
      depth++;
    } else if (ch === ")") {
      depth--;
      if (depth === 0) return i;
    }
  }
  return source.length - 1;
};

interface PgTableBlock {
  readonly name: string;
  readonly start: number;
  readonly end: number;
  readonly body: string;
}

const extractPgTableBlocks = (content: string): PgTableBlock[] => {
  const blocks: PgTableBlock[] = [];
  for (const match of Str.matchAll(content, pgTableCall)) {
    const start = match.index ?? 0;
    const openOffset = Str.indexOf("(")(Str.slice(content, start));
    if (Option.isNone(openOffset)) continue;
    const open = start + openOffset.value;
    const end = findMatchingParen(content, open);
    blocks.push({
      name: Str.toLowerCase(match[2] ?? ""),
      start,
      end,
      body: Str.slice(content, open, end + 1),
    });
  }
  return blocks;
};

const stripRanges = (content: string, blocks: ReadonlyArray<PgTableBlock>): string => {
  if (blocks.length === 0) return content;
  const parts: string[] = [];
  let cursor = 0;
  for (const block of blocks) {
    if (block.start > cursor) parts.push(Str.slice(content, cursor, block.start));
    cursor = Math.max(cursor, block.end + 1);
  }
  if (cursor < content.length) parts.push(Str.slice(content, cursor));
  return Arr.join(parts, "\n");
};

const hasQualifiedColumnRef = (content: string, tablePat: string, colPat: string): boolean =>
  new RegExp(`\\b${tablePat}\\s*(?:\\.|\\[\\s*['"])${colPat}\\b`, "i").test(content);

const dbFileReferencesColumn = (
  content: string,
  table: string,
  tablePat: string,
  colPat: string,
): boolean => {
  const colRegex = new RegExp(`\\b${colPat}\\b`, "i");
  const blocks = extractPgTableBlocks(content);
  for (const block of blocks) {
    if (block.name === table && colRegex.test(block.body)) return true;
  }
  const outside = stripRanges(content, blocks);
  if (hasQualifiedColumnRef(outside, tablePat, colPat)) return true;
  if (blocks.length === 0) {
    return new RegExp(`\\b${tablePat}\\b`, "i").test(outside) && colRegex.test(outside);
  }
  return false;
};

const coreFileReferencesColumn = (
  filePath: string,
  content: string,
  table: string,
  tablePat: string,
  colPat: string,
): boolean => {
  if (hasQualifiedColumnRef(content, tablePat, colPat)) return true;
  const pathScoped = new RegExp(`(?:^|[/._-])${tablePat}(?:[/._-]|$)`, "i").test(filePath);
  const literalScoped = new RegExp(
    `['"\`]${Str.replace(table, regexMetacharacters, "\\$&")}['"\`]`,
    "i",
  ).test(content);
  return pathScoped || literalScoped;
};

export const fileReferencesTableColumn = (input: {
  readonly filePath: string;
  readonly content: string;
  readonly table: string;
  readonly column: string;
}): boolean => {
  const tablePat = identifierPattern(input.table);
  const colPat = identifierPattern(input.column);
  if (Str.startsWith(input.filePath, "packages/db/src/")) {
    return dbFileReferencesColumn(input.content, input.table, tablePat, colPat);
  }
  return coreFileReferencesColumn(input.filePath, input.content, input.table, tablePat, colPat);
};

const grepMatchingFiles = Effect.fn("MigrationCompat.grepMatchingFiles")(function* (
  pattern: string,
  paths: ReadonlyArray<string>,
) {
  if (paths.length === 0) return Arr.empty<string>();
  const result = yield* runCommand("git", [
    "grep",
    "--untracked",
    "--no-exclude-standard",
    "-Ewil",
    "-e",
    pattern,
    "--",
    ...paths,
  ]);
  if (result.exitCode > 1) return yield* MigrationError.make({ message: Str.trim(result.stderr) });
  if (result.exitCode !== 0) return Arr.empty<string>();
  return Arr.filter(Str.split(Str.trim(result.stdout), "\n"), Boolean);
});

const checkColumnReferences = Effect.fn("MigrationCompat.checkColumnReferences")(function* (
  table: string,
  column: string,
  paths: ReadonlyArray<string>,
) {
  const fs = yield* FileSystem.FileSystem;
  const candidates = yield* grepMatchingFiles(identifierPattern(column), paths);
  const matched: string[] = [];
  for (const file of candidates) {
    const content = yield* fs.readFileString(file);
    if (fileReferencesTableColumn({ filePath: file, content, table, column })) matched.push(file);
  }
  return matched;
});

const checkReferences = Effect.fn("MigrationCompat.checkReferences")(function* (tokens: string[]) {
  const fs = yield* FileSystem.FileSystem;
  const roots = ["packages/db/src", "packages/core/src"];
  const paths = yield* Effect.filter(roots, (path) => fs.exists(path));
  const errors: string[] = [];
  for (const target of referenceTargets(tokens)) {
    const table = decodeIdentifier(target.table);
    const column = target.kind === "column" ? decodeIdentifier(target.column) : undefined;
    if (table === undefined || (target.kind === "column" && column === undefined)) {
      errors.push("could not resolve SQL identifier for source reference scan");
      continue;
    }
    if (paths.length === 0) continue;
    const matches =
      target.kind === "table"
        ? yield* grepMatchingFiles(identifierPattern(table), paths)
        : yield* checkColumnReferences(table, column ?? "", paths);
    if (matches.length > 0) {
      const label = target.kind === "table" ? table : `${table}.${column}`;
      errors.push(`${label} still referenced in ${Arr.join(matches, ", ")}`);
    }
  }
  return errors;
});

export const migrationViolations = Effect.fn("MigrationCompat.violations")(function* <E, R>(
  sql: string,
  verifyContract: (sha: string, sourceTokens: string[]) => Effect.Effect<boolean | string[], E, R>,
) {
  const violations: string[] = [];
  for (const { statement, unsafe, sha } of contracts(sql)) {
    const contract = sha === undefined ? false : yield* verifyContract(sha, statement.sourceTokens);
    if (contract === true) continue;
    const line = Str.split(Str.slice(sql, 0, statement.offset), "\n").length;
    const reason =
      sha === undefined
        ? "valid contract annotation required"
        : "contract commit is absent or outside base ancestry";
    const details = Arr.isArray(contract) ? Arr.join(contract, "; ") : reason;
    violations.push(`${line}: ${unsafe} (${details})`);
  }
  return violations;
});

export const runCommand = Effect.fn("MigrationCompat.runCommand")(function* (
  executable: string,
  args: string[],
  cwd?: string,
) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  return yield* Effect.scoped(
    Effect.gen(function* () {
      const handle = yield* spawner.spawn(ChildProcess.make(executable, args, { cwd }));
      return yield* Effect.all(
        {
          stdout: handle.stdout.pipe(Stream.decodeText, Stream.mkString),
          stderr: handle.stderr.pipe(Stream.decodeText, Stream.mkString),
          exitCode: Effect.map(handle.exitCode, Number),
        },
        { concurrency: "unbounded" },
      );
    }),
  );
});

const main = Effect.fn("MigrationCompat.main")(function* (args: string[]) {
  const values = yield* readOptions(args);
  if (Boolean(values.base) === Boolean(values.all)) {
    return yield* MigrationError.make({
      message:
        "Usage: bun scripts/check-migration-compat.ts (--base <ref> | --all) [--no-verify-ancestry]",
    });
  }
  const base =
    values.base !== undefined
      ? yield* gitOutput(["rev-parse", "--verify", "--end-of-options", `${values.base}^{commit}`])
      : "HEAD";
  const { candidates, immutable, links } =
    values.all === true ? yield* allMigrations : yield* changedMigrations(base);
  const verifyContract = Effect.fn(function* (sha: string, tokens: string[]) {
    const valid = values["verify-ancestry"] === false || (yield* verifyAncestor(sha, base));
    if (!valid) return false;
    const references = yield* checkReferences(tokens);
    return references.length === 0 ? true : references;
  });
  const files = yield* Effect.forEach(
    candidates,
    (path) => checkFile(path, values.all === true, verifyContract),
    { concurrency: 1 },
  );
  const issues = [
    ...Arr.map(immutable, (path) => `${path}: existing migration modified or deleted`),
    ...Arr.map(links, (path) => `${path}: migration paths must not use symbolic links`),
    ...Arr.flatten(files),
  ];
  yield* Effect.forEach(issues, (issue) => Console.error(issue), { discard: true, concurrency: 1 });
  return issues.length > 0 ? 1 : 0;
});

const gitOutput = Effect.fn("MigrationCompat.gitOutput")(function* (args: string[]) {
  const result = yield* runCommand("git", args);
  if (result.exitCode !== 0)
    return yield* MigrationError.make({ message: Str.trim(result.stderr) });
  return Str.trimEnd(result.stdout);
});

const migrationFiles = discoverMigrationFiles("");
const allMigrations = Effect.map(migrationFiles, (files) => ({ ...files, immutable: [] }));

const changedMigrations = Effect.fn("MigrationCompat.changedMigrations")(function* (base: string) {
  const previous = yield* gitOutput([
    "ls-tree",
    "-r",
    "--name-only",
    "-z",
    base,
    "--",
    migrationRoot,
  ]);
  const changed = yield* gitOutput([
    "diff",
    "--name-only",
    "--no-renames",
    "-z",
    base,
    "--",
    migrationRoot,
  ]);
  const existing = new Set(
    Arr.filter(Str.split(previous, "\0"), (path) => migrationPath.test(path)),
  );
  const { candidates, links } = yield* migrationFiles;
  return {
    immutable: Arr.filter(Str.split(changed, "\0"), (path) => existing.has(path)),
    candidates: Arr.filter(candidates, (path) => !existing.has(path)),
    links,
  };
});

export const migrationCompatibilityRefs = Effect.fn("MigrationCompat.compatibilityRefs")(function* (
  ref: string,
) {
  const base = yield* gitOutput(["rev-parse", "--verify", "--end-of-options", `${ref}^{commit}`]);
  const { candidates } = yield* changedMigrations(base);
  if (candidates.length === 0) return [];
  const fs = yield* FileSystem.FileSystem;
  const refs = new Set([base]);
  for (const path of candidates) {
    const sql = yield* fs.readFileString(path);
    for (const sha of contractionSourceRefs(sql)) {
      if (!(yield* verifyAncestor(sha, base))) {
        return yield* MigrationError.make({ message: `${path}: invalid rollback floor ${sha}` });
      }
      const floor = yield* gitOutput(["rev-parse", "--verify", `${sha}^{commit}`]);
      refs.add(floor);
    }
  }
  return [...refs];
});

const verifyAncestor = Effect.fn("MigrationCompat.verifyAncestor")(function* (
  sha: string,
  base: string,
) {
  const objects = yield* gitOutput(["rev-parse", `--disambiguate=${sha}`]);
  const [object, ...ambiguous] = Str.split(objects, "\n");
  if (object === "" || ambiguous.length > 0) return false;
  const commit = yield* runCommand("git", ["cat-file", "-t", object]);
  if (commit.exitCode !== 0 || Str.trim(commit.stdout) !== "commit") return false;
  const ancestry = yield* runCommand("git", ["merge-base", "--is-ancestor", object, base]);
  return ancestry.exitCode === 0;
});

const checkFile = Effect.fn("MigrationCompat.checkFile")(function* <E, R>(
  path: string,
  all: boolean,
  verifyContract: (sha: string, tokens: string[]) => Effect.Effect<boolean | string[], E, R>,
) {
  const fs = yield* FileSystem.FileSystem;
  const bytes = yield* fs.readFile(path);
  if (
    all &&
    path === historicalMigration.path &&
    new Bun.CryptoHasher("sha256").update(bytes).digest("hex") === historicalMigration.digest
  )
    return [];
  const violations = yield* migrationViolations(new TextDecoder().decode(bytes), verifyContract);
  return Arr.map(violations, (violation) => `${path}:${violation}`);
});

const readOptions = (args: string[]) =>
  Effect.try({
    try: () =>
      parseArgs({
        args,
        allowNegative: true,
        options: {
          base: { type: "string" },
          all: { type: "boolean" },
          "verify-ancestry": { type: "boolean", default: true },
        },
      }).values,
    catch: (error) => MigrationError.make({ message: String(error) }),
  });

if (import.meta.main) {
  main(Bun.argv.slice(2)).pipe(
    Effect.catch((error) => Effect.as(Console.error(error.message), 2)),
    Effect.tap((exitCode) =>
      Effect.sync(() => {
        process.exitCode = exitCode;
      }),
    ),
    Effect.provide(BunServices.layer),
    BunRuntime.runMain,
  );
}
