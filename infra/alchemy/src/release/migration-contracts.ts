import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Str from "effect/String";

export const migrationRoot = "packages/db/drizzle";
const statementBreakpoint = "--> statement-breakpoint";

interface Statement {
  tokens: string[];
  annotation: string | undefined;
  sourceTokens: string[];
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
export const tableHeader = /^ALTER TABLE (?:IF EXISTS )?(?:ONLY )?\S+(?: \. \S+)*(?: \*)? /;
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
  let sourceTokens: string[] = [];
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
      if (tokens.length > 0) yield { tokens, annotation, sourceTokens, offset };
      tokens = [];
      sourceTokens = [];
      annotation = undefined;
      continue;
    }
    if (tokens.length === 0) offset = segmentOffset + match.index;
    tokens.push(token);
    sourceTokens.push(sourceToken(raw, token));
  }
  if (tokens.length > 0) yield { tokens, annotation, sourceTokens, offset };
}

// Keep quoted identifiers opaque to the DDL classifier, but retain them for the reference scan.
function sourceToken(raw: string, token: string) {
  if (Str.startsWith(raw, '"'))
    return `@${encodeURIComponent(Str.replaceAll(Str.slice(raw, 1, -1), '""', '"'))}`;
  return token;
}

export const normalizeSqlTokens = (tokens: string[]) =>
  Str.replace(Arr.join(tokens, " "), unicodeEscapeClause, "?");

export function* tableActions(tokens: string[]) {
  // ALTER TABLE [IF EXISTS] [ONLY] [schema.]name [*]
  const table = normalizeSqlTokens(tokens);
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

export function* contracts(sql: string) {
  for (const statement of statements(sql)) {
    const unsafe = unsafeStatement(statement.tokens);
    if (unsafe === undefined) continue;
    const sha = contractAnnotation.exec(statement.annotation ?? "")?.[1];
    yield { statement, unsafe, sha };
  }
}

export function contractionSourceRefs(sql: string): string[] {
  return Arr.flatMap([...contracts(sql)], ({ sha }) => (sha === undefined ? [] : [sha]));
}

export const discoverMigrationFiles = Effect.fn(function* (prefix: string) {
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
  for (const parent of ["packages", "packages/db", migrationRoot]) {
    const path = prefix + parent;
    const type = yield* typeOf(path);
    if (type !== "Directory") {
      if (type === "SymbolicLink") links.push(path);
      return { candidates, links };
    }
  }

  const entries = yield* fs.readDirectory(prefix + migrationRoot);
  for (const entry of entries) {
    const directory = `${prefix}${migrationRoot}/${entry}`;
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
