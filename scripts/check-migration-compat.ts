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

class MigrationError extends Schema.TaggedError<
  MigrationError,
  { readonly brand: unique symbol }
>()("MigrationError", {
  message: Schema.String,
  cause: Schema.optional(Schema.Unknown),
}) {}

const migrationRoot = "packages/db/drizzle";
const migrationPath = /^packages\/db\/drizzle\/[^/]+\/migration\.sql$/;
const statementBreakpoint = "--> statement-breakpoint";
// This migration predates compatibility checks. The digest limits the exception to its original SQL.
const historicalMigration = {
  path: `${migrationRoot}/20261201142002_push_devices/migration.sql`,
  digest: "f9425d43b947d5029a31f419428735271fc3fc42302b814f617b9874ca69de4f",
};

interface Statement {
  tokens: string[];
  annotation: string | undefined;
  offset: number;
}

// Quoted values and identifiers remain opaque tokens, including embedded semicolons.
const sqlToken =
  /\s+|--[^\r\n]*|\/\*|[eE]'(?:''|\\[\s\S]|[^'\\])*'|'(?:''|[^'])*'|(?:[uU]&)?"(?:""|[^"])*"|(\$(?:[a-zA-Z_\u0080-\uFFFF][a-zA-Z_0-9\u0080-\uFFFF]*)?\$)|[a-zA-Z_\u0080-\uFFFF][a-zA-Z_0-9$\u0080-\uFFFF]*|[^\s]/gy;

const blockDelimiter = /\/\*|\*\//g;
const unicodeToken = /^[uU]&"/;
const unicodeEscapeClause = /U&\?(?: UESCAPE \?)?/g;
const quotedToken = /^(?:[eE]?'|(?:[uU]&)?")/;
// ALTER TABLE [IF EXISTS] [ONLY] [schema.]name [*]
const tableHeader = /^ALTER TABLE (?:IF EXISTS )?(?:ONLY )?\S+(?: \. \S+)*(?: \*)? /;
const addColumn = /^ADD (?!(?:CONSTRAINT|CHECK|UNIQUE|PRIMARY|FOREIGN|EXCLUDE)\b)/;
const columnHeader = /^ADD (?:COLUMN )?(?:IF NOT EXISTS )?\S+ /;
const notNull = / NOT NULL\b/;
const nonNullDefault = /(?<! ON DELETE SET)(?<! ON UPDATE SET) DEFAULT (?!NULL\b)/;
const contractAnnotation =
  /^--[ \t]*kvitbit:contract-after=([a-fA-F0-9]{4,40})[ \t]+reason=[ \t]*\S.*$/;

function skipBlockComment(sql: string, start: number) {
  let depth = 1;
  for (const delimiter of Str.matchAll(Str.slice(sql, start), blockDelimiter)) {
    depth += delimiter[0] === "/*" ? 1 : -1;
    if (depth === 0) return start + (delimiter.index ?? 0) + 2;
  }
  return sql.length;
}

function readToken(sql: string, match: RegExpExecArray, lexer: RegExp) {
  const raw = match[0];
  if (raw === "/*") {
    lexer.lastIndex = skipBlockComment(sql, lexer.lastIndex);
    return "";
  }
  const dollar = match[1];
  if (dollar !== undefined) {
    const end = Str.indexOf(Str.slice(sql, lexer.lastIndex), dollar);
    lexer.lastIndex = Option.isNone(end) ? sql.length : lexer.lastIndex + end.value + dollar.length;
    return "?";
  }
  if (unicodeToken.test(raw)) return "U&?";
  if (quotedToken.test(raw)) return "?";
  return Str.toUpperCase(raw);
}

function* statements(sql: string): Generator<Statement> {
  let segmentOffset = 0;
  // Drizzle sends each breakpoint-separated segment to PostgreSQL independently.
  for (const segment of Str.split(sql, statementBreakpoint)) {
    yield* segmentStatements(segment, segmentOffset);
    segmentOffset += segment.length + statementBreakpoint.length;
  }
}

function* segmentStatements(sql: string, segmentOffset: number): Generator<Statement> {
  const lexer = new RegExp(sqlToken);
  let tokens: string[] = [];
  let annotation: string | undefined;
  let offset = 0;
  for (let match = lexer.exec(sql); match; match = lexer.exec(sql)) {
    const raw = match[0];
    if (Str.startsWith(raw, "--")) {
      if (tokens.length === 0) annotation = raw;
      continue;
    }
    const token = readToken(sql, match, lexer);
    if (Str.trim(token) === "") continue;
    if (token === ";") {
      if (tokens.length > 0) yield { tokens, annotation, offset };
      tokens = [];
      annotation = undefined;
      continue;
    }
    if (tokens.length === 0) offset = segmentOffset + match.index;
    tokens.push(token);
  }
  if (tokens.length > 0) yield { tokens, annotation, offset };
}

function* tableActions(tokens: string[]) {
  // ALTER TABLE [IF EXISTS] [ONLY] [schema.]name [*]
  const table = Str.replace(Arr.join(tokens, " "), unicodeEscapeClause, "?");
  const actions = Str.split(Str.replace(table, tableHeader, ""), " ");
  let depth = 0;
  let action: string[] = [];
  for (const token of actions) {
    if (token === "," && depth === 0) {
      yield Arr.join(action, " ");
      action = [];
      continue;
    }
    if (depth === 0) action.push(token);
    if (token === "(" || token === "[") depth += 1;
    if (token === ")" || token === "]") depth -= 1;
  }
  yield Arr.join(action, " ");
}

const blockedTableActions = [
  [/^DROP (?:COLUMN )?(?!CONSTRAINT\b)\S+/, "DROP COLUMN"],
  [/^DROP CONSTRAINT /, "DROP CONSTRAINT"],
  [/^RENAME (?!CONSTRAINT\b)/, "RENAME TABLE or COLUMN"],
  [/^ALTER (?:COLUMN )?\S+ (?:SET DATA )?TYPE /, "ALTER COLUMN TYPE"],
  [/^ALTER (?:COLUMN )?\S+ SET NOT NULL\b/, "SET NOT NULL"],
] as const;

function unsafeAction(action: string) {
  for (const [pattern, name] of blockedTableActions) {
    if (pattern.test(action)) return name;
  }
  if (!addColumn.test(action)) {
    return;
  }
  const definition = Str.replace(action, columnHeader, " ");
  if (notNull.test(definition) && !nonNullDefault.test(definition)) {
    return "ADD COLUMN NOT NULL without a non-null DEFAULT";
  }
}

function unsafeStatement(tokens: string[]) {
  const [verb, object, modifier] = tokens;
  if (verb === "TRUNCATE") return verb;
  if (verb === "DROP" && (object === "TABLE" || object === "VIEW")) return `DROP ${object}`;
  if (verb === "DROP" && object === "INDEX" && modifier !== "CONCURRENTLY") return "DROP INDEX";
  if (verb === "DROP" && object === "MATERIALIZED" && modifier === "VIEW")
    return "DROP MATERIALIZED VIEW";
  if (verb === "DO") return "DO block containing opaque SQL";
  if (verb === "ALTER" && object === "TABLE") {
    for (const action of tableActions(tokens)) {
      const unsafe = unsafeAction(action);
      if (unsafe !== undefined) return unsafe;
    }
  }
}

export const migrationViolations = Effect.fn("MigrationCompat.violations")(function* <E, R>(
  sql: string,
  verifyContract: (sha: string) => Effect.Effect<boolean, E, R>,
) {
  const violations: string[] = [];
  for (const statement of statements(sql)) {
    const unsafe = unsafeStatement(statement.tokens);
    if (unsafe === undefined) continue;
    const sha = contractAnnotation.exec(statement.annotation ?? "")?.[1];
    if (sha !== undefined && (yield* verifyContract(sha))) continue;
    const line = Str.split(Str.slice(sql, 0, statement.offset), "\n").length;
    const reason =
      sha === undefined
        ? "valid contract annotation required"
        : "contract commit is absent or outside base ancestry";
    violations.push(`${line}: ${unsafe} (${reason})`);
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
  const verifyContract = (sha: string) =>
    values["verify-ancestry"] === false ? Effect.succeed(true) : verifyAncestor(sha, base);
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

const migrationFiles = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const typeOf = (path: string) =>
    fs.lstat(path).pipe(
      Effect.map((info) => info.type),
      Effect.catchIf(
        (error) => error.reason._tag === "NotFound",
        () => Effect.undefined,
      ),
    );

  const candidates: string[] = [];
  const links: string[] = [];
  for (const path of ["packages", "packages/db", migrationRoot]) {
    const type = yield* typeOf(path);
    if (type !== "Directory") {
      if (type === "SymbolicLink") links.push(path);
      return { candidates, links };
    }
  }

  const entries = yield* fs.readDirectory(migrationRoot);
  for (const entry of entries) {
    const directory = `${migrationRoot}/${entry}`;
    const type = yield* typeOf(directory);
    if (type === "SymbolicLink") {
      links.push(directory);
      continue;
    }
    if (type !== "Directory") continue;
    const file = `${directory}/migration.sql`;
    const fileType = yield* typeOf(file);
    if (fileType === "SymbolicLink") links.push(file);
    if (fileType === "File") candidates.push(file);
  }
  return { candidates, links };
});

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

const checkFile = Effect.fn("MigrationCompat.checkFile")(function* (
  path: string,
  all: boolean,
  verifyContract: (sha: string) => ReturnType<typeof verifyAncestor>,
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
