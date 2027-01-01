/**
 * Derives the E2E flows a PR must run from the database files it changes. Authors can add
 * flows in `## E2E flows` but cannot remove these. Anything not recognised requires all flows.
 *
 * Input is the GitHub "list pull request files" payload. It is PR-controlled text: it is only
 * matched against patterns here, never executed.
 */
import { KVITBIT_E2E_FLOW_IDS, sortUniqueFlowIds } from "./flows.mjs";

/** Public-schema tables with a dedicated flow. Every other table requires all flows. */
export const KVITBIT_E2E_TABLE_FLOWS = Object.freeze({
  documents: "invoicing",
  document_lines: "invoicing",
  payments: "payments-reminders",
  memberships: "workspace-team",
  invitations: "workspace-team",
});
const AUTH_FLOW = "public-auth";
const ALL = Object.freeze([...KVITBIT_E2E_FLOW_IDS]);

const tableFlows = new Map(Object.entries(KVITBIT_E2E_TABLE_FLOWS));

const authSchemaPattern = /^packages\/db\/src\/schema\/auth(?:-user)?\.ts$/;
const schemaPattern = /^packages\/db\/src\/schema\/[^/]+\.ts$/;
const migrationPattern = /^packages\/db\/drizzle\/[^/]+\/migration\.sql$/;
const snapshotPattern = /^(packages\/db\/drizzle\/[^/]+\/)snapshot\.json$/;
// Tests and lint, type-check and task settings never reach a deployed database.
const databaseToolingPattern = /^packages\/db\/(?:test\/|(?:biome|tsconfig|turbo)\.json$)/;
const allFlowsPattern = /^packages\/db\/|^e2e\/fixtures\/|^apps\/server\/src\/migrate\.ts$|\.sql$/;

const flowsForTable = (schema, table) => {
  if (schema === "auth") return [AUTH_FLOW];
  const flow = schema === undefined || schema === "public" ? tableFlows.get(table) : undefined;
  return flow === undefined ? ALL : [flow];
};

const sqlTokenPattern = /--[^\n]*|'(?:[^']|'')*'|"[^"]*"|[^-'";]+|[\s\S]/g;
const stringPrefixPattern = /[\w&]$/;
const opaqueSqlPattern = /\$|\/\*/;
const whitespacePattern = /\s+/g;
const referencesKeywordPattern = /\bREFERENCES\b/gi;

/** Splits SQL on top-level semicolons and blanks string contents. Null when it cannot be sure. */
const splitStatements = (sql) => {
  const tokens = sql.match(sqlTokenPattern) ?? [];
  const statements = [""];
  for (const token of tokens) {
    if (token === "'" || token === '"') return null;
    if (token.startsWith("--")) statements.push(`${statements.pop()} `);
    else if (token === ";") statements.push("");
    else if (token.startsWith("'")) {
      // Prefixed strings (E'', U&'') have their own escapes, which change how quotes pair up.
      if (stringPrefixPattern.test(statements.at(-1))) return null;
      statements.push(`${statements.pop()}''`);
    } else if (!token.startsWith('"') && opaqueSqlPattern.test(token)) return null;
    else statements.push(statements.pop() + token);
  }
  return statements
    .map((statement) => statement.replace(whitespacePattern, " ").trim())
    .filter((statement) => statement !== "");
};

const TABLE = String.raw`(?:"(\w+)"\.)?"(\w+)"(?![\w".])`;
const createTablePattern = new RegExp(String.raw`^CREATE TABLE ${TABLE} ?\(`, "i");
const alterTablePattern = new RegExp(
  String.raw`^ALTER TABLE ${TABLE} (?:ADD (?:COLUMN|CONSTRAINT)|DROP (?:COLUMN|CONSTRAINT)|ALTER COLUMN|RENAME (?:COLUMN|CONSTRAINT)|VALIDATE CONSTRAINT) `,
  "i",
);
const createIndexPattern = new RegExp(
  String.raw`^CREATE (?:UNIQUE )?INDEX (?:CONCURRENTLY )?"\w+" ON ${TABLE} ?(?:\(|USING )`,
  "i",
);
const referencesPattern = new RegExp(String.raw`\bREFERENCES ${TABLE}`, "gi");

const flowsForStatement = (statement) => {
  const target =
    createTablePattern.exec(statement) ??
    alterTablePattern.exec(statement) ??
    createIndexPattern.exec(statement);
  if (target === null) return ALL;
  // A foreign key also constrains writes to the table it points at.
  const references = [...statement.matchAll(referencesPattern)];
  if (references.length !== (statement.match(referencesKeywordPattern) ?? []).length) return ALL;
  return [target, ...references].flatMap(([, schema, table]) => flowsForTable(schema, table));
};

const flowsForMigration = (sql) => {
  // Drizzle splits on this literal before Postgres can interpret it as a line comment.
  const chunks = sql.split("--> statement-breakpoint").map(splitStatements);
  const statements = chunks.flat();
  if (statements.includes(null) || statements.length === 0) return ALL;
  return statements.flatMap(flowsForStatement);
};

/** Patch lines, or null when GitHub omitted or truncated the patch. */
const readPatch = (file) => {
  if (typeof file.patch !== "string" || file.patch === "") return null;
  const lines = file.patch.split("\n");
  const count = (sign) => lines.filter((line) => line.startsWith(sign)).length;
  return count("+") === file.additions && count("-") === file.deletions ? lines : null;
};

const indentedPattern = /^\s/;
const importOpenPattern = /^import (?:type )?\{$/;
const capitalPattern = /[A-Z]/g;
const hunkPattern = /^@@ -\d+(?:,\d+)? \+\d+(?:,\d+)? @@ ?(.*)$/;
const tableDeclarationPattern = /^export const (\w+) = pgTable\(/;
const singleImportPattern = /^import (?:type )?\{ ([^}]*) \} from "([^"]+)";$/;
const importedNamePattern = /^ {2}((?:type )?\w+),$/;
const closingPattern = /^(?:\)|\}\)|\} from "[^"]+");$/;
const neutralPattern = /^\s*$|^\/\/|^\/\*\*| \*\/$|^ \*(?: |$)/;

/** The top-level declaration a source line belongs to: a table, "import", "" (none) or "?". */
const nextSection = (line, section) => {
  if (indentedPattern.test(line) || line === "") return section;
  const table = tableDeclarationPattern.exec(line)?.[1];
  if (table !== undefined) return line.endsWith(");") ? "" : table;
  if (importOpenPattern.test(line)) return "import";
  const ends = closingPattern.test(line) || singleImportPattern.test(line);
  return ends || neutralPattern.test(line) ? "" : "?";
};

const importedNames = (line, section) => {
  const single = singleImportPattern.exec(line);
  if (single !== null) return single[1].split(", ").map((binding) => [binding, single[2]]);
  const name = section === "import" ? importedNamePattern.exec(line)?.[1] : undefined;
  return name === undefined ? null : [[name, "(block)"]];
};

const flowsForChangedLine = (line, section, imports) => {
  if (section === "" && neutralPattern.test(line)) return [];
  const names = importedNames(line, section);
  if (names !== null) {
    for (const [name, source] of names) imports.set(name, source);
    return [];
  }
  const table = tableDeclarationPattern.exec(line)?.[1] ?? section;
  return flowsForTable(
    undefined,
    table.replace(capitalPattern, (char) => `_${char.toLowerCase()}`),
  );
};

/** Attributes each changed line to its table, using the declaration git prints on every hunk. */
const flowsForSchemaPatch = (lines) => {
  const sections = { "-": "", "+": "" };
  const imports = { "-": new Map(), "+": new Map() };
  const flows = [];
  for (const raw of lines) {
    const hunk = hunkPattern.exec(raw);
    if (hunk !== null) {
      const section = hunk[1] === "" ? "" : nextSection(hunk[1], "");
      sections["-"] = section;
      sections["+"] = section;
      continue;
    }
    const sign = raw[0];
    const line = raw.slice(1);
    if (sign === " ") {
      sections["-"] = nextSection(line, sections["-"]);
      sections["+"] = nextSection(line, sections["+"]);
    } else if (sign === "+" || sign === "-") {
      const before = sections[sign];
      sections[sign] = nextSection(line, before);
      // A closing line still belongs to the declaration it closes.
      const section = closingPattern.test(line) ? before : sections[sign];
      flows.push(...flowsForChangedLine(line, section, imports[sign]));
    }
  }
  // Re-importing a name from elsewhere can redefine any table in the file.
  for (const [name, source] of imports["-"]) {
    const replacement = imports["+"].get(name);
    if (replacement !== undefined && (replacement !== source || source === "(block)")) return ALL;
  }
  return flows;
};

const flowsForDatabaseFile = (file, added) => {
  const path = file.filename;
  const snapshot = snapshotPattern.exec(path);
  if (snapshot !== null && file.status === "added" && added.has(`${snapshot[1]}migration.sql`)) {
    return []; // Generated next to a migration that is classified on its own.
  }
  if (file.status === "modified" && authSchemaPattern.test(path)) return [AUTH_FLOW];
  const lines = readPatch(file);
  if (lines === null) return ALL;
  if (file.status === "added" && migrationPattern.test(path)) {
    const sql = lines.filter((line) => line.startsWith("+")).map((line) => line.slice(1));
    return flowsForMigration(sql.join("\n"));
  }
  if (file.status === "modified" && schemaPattern.test(path)) return flowsForSchemaPatch(lines);
  return ALL;
};

const isDatabasePath = (path) => allFlowsPattern.test(path) && !databaseToolingPattern.test(path);

const fileFlows = (file, added) => {
  const paths = [file.filename, file.previous_filename].filter((path) => path !== undefined);
  return paths.some(isDatabasePath) ? flowsForDatabaseFile(file, added) : [];
};

/** True when `files` is the whole change list of `headSha`. GitHub stops listing at 3000 files. */
const isCompleteFileList = (files, { changedFiles, headSha }) =>
  Array.isArray(files) &&
  Number.isInteger(changedFiles) &&
  files.length === changedFiles &&
  new Set(files.map((file) => file?.filename)).size === changedFiles &&
  files.every(
    (file) =>
      typeof file?.filename === "string" &&
      // GitHub links removed files at the merge base, all others at the head they were read from.
      (file.status === "removed" || String(file.contents_url).endsWith(`?ref=${headSha}`)),
  );

export const computeMandatoryFlows = (files, expected) => {
  if (!isCompleteFileList(files, expected)) {
    return { flows: [...ALL], reasons: [{ path: "(incomplete file list)", flows: "all" }] };
  }
  const added = new Set(
    files.filter((file) => file.status === "added").map((file) => file.filename),
  );
  const required = [];
  const reasons = [];
  for (const file of files) {
    const flows = sortUniqueFlowIds(fileFlows(file, added));
    if (flows.length === 0) continue;
    required.push(...flows);
    reasons.push({
      path: file.filename,
      flows: flows.length === ALL.length ? "all" : flows.join(","),
    });
  }
  return { flows: sortUniqueFlowIds(required), reasons };
};
