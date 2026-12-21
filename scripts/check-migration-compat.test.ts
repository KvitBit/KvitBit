import { expect, test } from "bun:test";
import * as BunServices from "@effect/platform-bun/BunServices";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Str from "effect/String";
import {
  fileReferencesTableColumn,
  migrationViolations,
  runCommand,
} from "./check-migration-compat";

const violations = (sql: string, verify: (sha: string) => boolean) =>
  Effect.runSync(migrationViolations(sql, (sha) => Effect.sync(() => verify(sha))));

const reject = () => false;

test.each([
  "DROP TABLE IF EXISTS customer",
  "DROP VIEW active_customers",
  "DROP MATERIALIZED VIEW stats",
  "TRUNCATE TABLE customer",
  'ALTER TABLE IF EXISTS ONLY "public"."customer" DROP COLUMN IF EXISTS phone',
  "ALTER TABLE customer DROP phone",
  "ALTER TABLE customer RENAME TO clients",
  "ALTER TABLE customer RENAME COLUMN phone TO mobile",
  "ALTER TABLE customer RENAME phone TO mobile",
  "ALTER TABLE customer ALTER COLUMN phone TYPE integer",
  "ALTER TABLE customer ALTER phone SET DATA TYPE varchar(2)",
  'ALTER TABLE customer ADD COLUMN IF NOT EXISTS "phone" text NOT NULL',
  "ALTER TABLE customer ADD phone text DEFAULT NULL NOT NULL",
  "ALTER TABLE customer ALTER COLUMN phone SET NOT NULL",
  "ALTER TABLE customer DROP CONSTRAINT phone_unique",
  "DROP INDEX IF EXISTS phone_unique",
  "ALTER TABLE customer ADD total numeric(10, 2), DROP COLUMN phone",
  "DO $$ BEGIN DROP TABLE customer; END $$",
])("blocks %s", (sql) => {
  expect(violations(sql, reject)).toHaveLength(1);
});

test.each([
  'CREATE TABLE "drop table" ("not null" text NOT NULL)',
  'ALTER TABLE customer ADD COLUMN "not null" text',
  "ALTER TABLE customer ADD COLUMN phone text NOT NULL DEFAULT 'DROP TABLE x;'",
  "ALTER TABLE customer ADD COLUMN phone text DEFAULT coalesce(NULL, '') NOT NULL",
  "ALTER TABLE customer ADD CONSTRAINT ck CHECK (phone IS NOT NULL)",
  "ALTER TABLE customer ALTER phone DROP NOT NULL",
  "CREATE INDEX CONCURRENTLY i ON customer (phone)",
  "DROP INDEX CONCURRENTLY IF EXISTS i",
  "/* outer /* nested */ DROP TABLE x */ -- TRUNCATE x\nSELECT 'DROP VIEW v;';",
  "SELECT $tag$; DROP TABLE x; $tag$; SELECT E'it\\'s; DROP VIEW v;';",
  "ALTER /* DROP TABLE x; */ TABLE customer ADD COLUMN phone text",
])("allows %s", (sql) => {
  expect(violations(sql, reject)).toEqual([]);
});

test("Drizzle breakpoints end statements without a semicolon", () => {
  const sql = "CREATE TABLE expanded (id int)--> statement-breakpoint\nDROP TABLE old";
  expect(violations(sql, reject)).toEqual(["2: DROP TABLE (valid contract annotation required)"]);
});

test("contract annotation applies only to the following statement", () => {
  const sql =
    "-- kvitbit:contract-after=abcd123 reason=readers moved\nDROP TABLE old; DROP TABLE other;";
  expect(violations(sql, (sha) => sha === "abcd123")).toEqual([
    "2: DROP TABLE (valid contract annotation required)",
  ]);
  expect(violations(sql, reject)).toHaveLength(2);
});

test.each([
  "-- kvitbit:contract-after=HEAD reason=readers moved",
  "-- kvitbit:contract-after=abcd123 reason=  ",
  "/* -- kvitbit:contract-after=abcd123 reason=readers moved */",
  "-- kvitbit:contract-after=abcd123 reason=readers moved\nSELECT 1;",
])("rejects misplaced or malformed annotation %s", (annotation) => {
  expect(violations(`${annotation}\nDROP TABLE old;`, () => true)).toHaveLength(1);
});

const script = `${import.meta.dir}/check-migration-compat.ts`;
const run = (cwd: string, ...args: string[]) =>
  runCommand(process.execPath, [script, ...args], cwd);
const migration = (name: string) => `packages/db/drizzle/${name}/migration.sql`;

const fixture = Effect.fn("MigrationCompatTest.fixture")(function* () {
  const fs = yield* FileSystem.FileSystem;
  const cwd = yield* fs.makeTempDirectoryScoped({ prefix: "migration-compat-" });
  const git = Effect.fn("MigrationCompatTest.git")(function* (...args: string[]) {
    const result = yield* runCommand(
      "git",
      [
        "-c",
        "user.name=Tests",
        "-c",
        "user.email=tests@example.com",
        "-c",
        "commit.gpgsign=false",
        "-c",
        "core.hooksPath=/dev/null",
        ...args,
      ],
      cwd,
    );
    if (result.exitCode !== 0) return yield* Effect.die(new Error(result.stderr));
    return Str.trim(result.stdout);
  });
  const write = Effect.fn("MigrationCompatTest.write")(function* (name: string, sql: string) {
    yield* fs.makeDirectory(`${cwd}/packages/db/drizzle/${name}`, { recursive: true });
    yield* fs.writeFileString(`${cwd}/${migration(name)}`, sql);
  });
  yield* git("init", "-q");
  return { cwd, git, write, fs };
});

test("base mode rejects edits and deletions and checks new untracked migrations", () =>
  Effect.gen(function* () {
    const { cwd, git, write, fs } = yield* fixture();
    const first = "20260101000000_first";
    const second = "20260102000000_second";
    yield* write(first, "CREATE TABLE a (id int);");
    yield* write(second, "CREATE TABLE b (id int);");
    yield* git("add", ".");
    yield* git("commit", "-qm", "base");
    const clean = yield* run(cwd, "--base", "HEAD");
    expect(clean.exitCode).toBe(0);
    yield* write(first, "CREATE TABLE a (id bigint);");
    yield* fs.remove(`${cwd}/${migration(second)}`);
    const third = "20260103000000_third";
    yield* write(third, "DROP TABLE a;");
    const result = yield* run(cwd, "--base", "HEAD");
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain(`${migration(first)}: existing migration`);
    expect(result.stderr).toContain(`${migration(second)}: existing migration`);
    expect(result.stderr).toContain(`${migration(third)}:1: DROP TABLE`);
  }).pipe(Effect.scoped, Effect.provide(BunServices.layer), Effect.runPromise));

test("CLI checks contract ancestry against the requested base by default", () =>
  Effect.gen(function* () {
    const { cwd, git, write } = yield* fixture();
    yield* git("commit", "--allow-empty", "-qm", "expand");
    const base = yield* git("rev-parse", "HEAD");
    yield* git("commit", "--allow-empty", "-qm", "later");
    const later = yield* git("rev-parse", "--short", "HEAD");
    const writeContract = (sha: string) =>
      write(
        "20260101000000_contract",
        `-- kvitbit:contract-after=${sha} reason=readers moved\nDROP TABLE a;`,
      );
    yield* writeContract(base);
    const valid = yield* run(cwd, "--base", base);
    expect(valid.exitCode).toBe(0);
    yield* writeContract(later);
    const tooNew = yield* run(cwd, "--base", base);
    const all = yield* run(cwd, "--all");
    const unchecked = yield* run(cwd, "--base", base, "--no-verify-ancestry");
    expect(tooNew.exitCode).toBe(1);
    expect(all.exitCode).toBe(0);
    expect(unchecked.exitCode).toBe(0);
    yield* writeContract("ffffffffffffffffffffffffffffffffffffffff");
    const missing = yield* run(cwd, "--base", base);
    expect(missing.exitCode).toBe(1);
  }).pipe(Effect.scoped, Effect.provide(BunServices.layer), Effect.runPromise));

test("CLI checks real migrations and rejects invalid arguments", () =>
  Effect.gen(function* () {
    const root = `${import.meta.dir}/..`;
    const result = yield* run(root, "--all");
    const noArgs = yield* run(root);
    const both = yield* run(root, "--all", "--base", "HEAD");
    const invalid = yield* run(root, "--base", "no-such-ref");
    expect(result.exitCode, result.stderr).toBe(0);
    expect(noArgs.exitCode).toBe(2);
    expect(both.exitCode).toBe(2);
    expect(invalid.exitCode).toBe(2);
  }).pipe(Effect.provide(BunServices.layer), Effect.runPromise));

test("CLI distinguishes foreign-key actions from defaults and recognizes Unicode quoting", () =>
  Effect.gen(function* () {
    const { cwd, write } = yield* fixture();
    const name = "20260101000000_unicode";
    yield* write(
      name,
      Arr.join(
        [
          "SELECT $café$; DROP TABLE harmless; $café$;",
          "ALTER TABLE U&\"child\" UESCAPE '!' DROP COLUMN old;",
          "ALTER TABLE child ADD COLUMN required int REFERENCES parent(id) ON DELETE SET DEFAULT NOT NULL;",
          "ALTER TABLE child ADD COLUMN safe int DEFAULT 1 REFERENCES parent(id) ON DELETE SET DEFAULT NOT NULL;",
          "ALTER TABLE child ADD COLUMN domain_set set DEFAULT 1 NOT NULL;",
          "ALTER TABLE child ADD COLUMN required_again int REFERENCES parent(id) ON UPDATE SET DEFAULT NOT NULL;",
        ],
        "\n",
      ),
    );
    const result = yield* run(cwd, "--all");
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toBe(
      `${migration(name)}:2: DROP COLUMN (valid contract annotation required)\n` +
        `${migration(name)}:3: ADD COLUMN NOT NULL without a non-null DEFAULT (valid contract annotation required)\n` +
        `${migration(name)}:6: ADD COLUMN NOT NULL without a non-null DEFAULT (valid contract annotation required)\n`,
    );
  }).pipe(Effect.scoped, Effect.provide(BunServices.layer), Effect.runPromise));

test("CLI rejects a symlink already present at base even when only its contents change", () =>
  Effect.gen(function* () {
    const { cwd, git, fs } = yield* fixture();
    const name = "20260101000000_linked";
    const source = `${cwd}/source.sql`;
    yield* fs.makeDirectory(`${cwd}/packages/db/drizzle/${name}`, { recursive: true });
    yield* fs.writeFileString(source, "CREATE TABLE a (id int);");
    yield* fs.symlink("../../../../source.sql", `${cwd}/${migration(name)}`);
    yield* git("add", ".");
    yield* git("commit", "-qm", "base");
    yield* fs.writeFileString(source, "DROP TABLE a;");
    const base = yield* run(cwd, "--base", "HEAD");
    const all = yield* run(cwd, "--all");
    expect(base.exitCode).toBe(1);
    expect(all.exitCode).toBe(1);
    expect(base.stderr).toContain(
      `${migration(name)}: migration paths must not use symbolic links`,
    );
  }).pipe(Effect.scoped, Effect.provide(BunServices.layer), Effect.runPromise));

test("both CLI modes reject dangling links and linked migration ancestors", () =>
  Effect.gen(function* () {
    const { cwd, git, fs } = yield* fixture();
    yield* git("commit", "--allow-empty", "-qm", "base");
    const name = "20260101000000_linked";
    yield* fs.makeDirectory(`${cwd}/packages/db/drizzle/${name}`, { recursive: true });
    yield* fs.symlink("missing.sql", `${cwd}/${migration(name)}`);
    for (const args of [["--all"], ["--base", "HEAD"]]) {
      const result = yield* run(cwd, ...args);
      expect(result.exitCode).toBe(1);
      expect(result.stderr).toContain(
        `${migration(name)}: migration paths must not use symbolic links`,
      );
    }
    yield* fs.rename(`${cwd}/packages/db`, `${cwd}/linked-db`);
    yield* fs.symlink("../linked-db", `${cwd}/packages/db`);
    for (const args of [["--all"], ["--base", "HEAD"]]) {
      const result = yield* run(cwd, ...args);
      expect(result.exitCode).toBe(1);
      expect(result.stderr).toContain("packages/db: migration paths must not use symbolic links");
    }
  }).pipe(Effect.scoped, Effect.provide(BunServices.layer), Effect.runPromise));

test("historical exception requires the original bytes at the original path", () =>
  Effect.gen(function* () {
    const { cwd, write, fs } = yield* fixture();
    const historical = "20261201142002_push_devices";
    const sql = yield* fs.readFileString(`${import.meta.dir}/../${migration(historical)}`);
    yield* write(historical, `\uFEFF${sql}`);
    const changed = yield* run(cwd, "--all");
    expect(changed.exitCode).toBe(1);
    expect(changed.stderr).toContain(`${migration(historical)}:`);
    const copy = "20261202142002_copy";
    yield* write(historical, sql);
    yield* write(copy, sql);
    const relocated = yield* run(cwd, "--all");
    expect(relocated.exitCode).toBe(1);
    expect(relocated.stderr).toContain(`${migration(copy)}:`);
    expect(relocated.stderr).not.toContain(`${migration(historical)}:`);
  }).pipe(Effect.scoped, Effect.provide(BunServices.layer), Effect.runPromise));

test("annotated table drops and column renames require zero source references", () =>
  Effect.gen(function* () {
    const { cwd, git, write, fs } = yield* fixture();
    yield* git("commit", "--allow-empty", "-qm", "rollback floor");
    const floor = yield* git("rev-parse", "HEAD");
    const root = `${cwd}/packages`;
    yield* fs.makeDirectory(`${root}/db/src`, { recursive: true });
    yield* fs.makeDirectory(`${root}/core/src/modules/contacts`, { recursive: true });
    yield* fs.writeFileString(`${root}/db/src/obsolete.ts`, 'const table = "legacy_contacts";');
    yield* fs.writeFileString(
      `${root}/core/src/modules/contacts/obsolete.ts`,
      "const legacyPhone = null;",
    );
    const note = `-- kvitbit:contract-after=${floor} reason=rollout complete`;
    yield* write(
      "20260101000000_contract",
      Arr.join(
        [
          note,
          'DROP TABLE IF EXISTS public."legacy_contacts", public.other CASCADE;',
          note,
          'ALTER TABLE ONLY public.contacts RENAME COLUMN "legacy_phone" TO phone;',
          note,
          'ALTER TABLE public.contacts DROP COLUMN IF EXISTS "legacy_phone", DROP COLUMN other;',
          note,
          'ALTER TABLE IF EXISTS ONLY public."legacy_contacts" RENAME TO new_contacts;',
        ],
        "\n",
      ),
    );
    const rejected = yield* run(cwd, "--base", floor);
    expect(rejected.exitCode, rejected.stderr).toBe(1);
    expect(Arr.filter(Str.split(rejected.stderr, "\n"), Boolean)).toHaveLength(4);
    expect(rejected.stderr).toContain(
      "legacy_contacts still referenced in packages/db/src/obsolete.ts",
    );
    expect(rejected.stderr).toContain(
      "contacts.legacy_phone still referenced in packages/core/src/modules/contacts/obsolete.ts",
    );

    yield* fs.writeFileString(`${root}/db/src/obsolete.ts`, "const otherLegacyContacts = null;");
    yield* fs.remove(`${root}/core/src/modules/contacts/obsolete.ts`);
    const accepted = yield* run(cwd, "--base", floor);
    expect(accepted.exitCode, accepted.stderr).toBe(0);
  }).pipe(Effect.scoped, Effect.provide(BunServices.layer), Effect.runPromise));

test("column drops are table-scoped and ignore unrelated tables sharing the column name", () =>
  Effect.gen(function* () {
    const { cwd, git, write, fs } = yield* fixture();
    yield* git("commit", "--allow-empty", "-qm", "rollback floor");
    const floor = yield* git("rev-parse", "HEAD");
    const root = `${cwd}/packages`;
    yield* fs.makeDirectory(`${root}/db/src/schema`, { recursive: true });
    yield* fs.makeDirectory(`${root}/core/src/modules/documents`, { recursive: true });
    yield* fs.makeDirectory(`${root}/core/src/modules/expenses`, { recursive: true });
    yield* fs.writeFileString(
      `${root}/db/src/schema/expenses.ts`,
      'export const expenses = pgTable("expenses", { id: text("id") });\n' +
        'export const contactSyncState = pgTable("contact_sync_state", { remoteEtag: text("remote_etag") });\n' +
        'export const contacts = pgTable("contacts", { id: text("id") });',
    );
    // Imports `expenses` for a foreign key while keeping `fx_rate` on `documents`.
    yield* fs.writeFileString(
      `${root}/db/src/schema/documents.ts`,
      'import { expenses } from "./expenses";\n' +
        'export const documents = pgTable("documents", { fxRate: text("fx_rate"), expenseId: text("expense_id") });',
    );
    yield* fs.writeFileString(
      `${root}/core/src/modules/documents/live.ts`,
      "export const readFx = (d: { fxRate: string }) => d.fxRate;",
    );
    const note = `-- kvitbit:contract-after=${floor} reason=wave 4 contraction`;
    yield* write(
      "20260101000000_contract_columns",
      Arr.join(
        [
          note,
          'ALTER TABLE public."expenses" DROP COLUMN "fx_rate";',
          note,
          'ALTER TABLE public."contacts" DROP COLUMN "remote_etag";',
        ],
        "\n",
      ),
    );
    const clean = yield* run(cwd, "--base", floor);
    expect(clean.exitCode, clean.stderr).toBe(0);

    // Adding a real reference on the target table or in its core module is rejected.
    yield* fs.writeFileString(
      `${root}/core/src/modules/expenses/live.ts`,
      "export const stale = { fxRate: '1' };",
    );
    const coreHit = yield* run(cwd, "--base", floor);
    expect(coreHit.exitCode).toBe(1);
    expect(coreHit.stderr).toContain(
      "expenses.fx_rate still referenced in packages/core/src/modules/expenses/live.ts",
    );

    yield* fs.remove(`${root}/core/src/modules/expenses/live.ts`);
    yield* fs.writeFileString(
      `${root}/db/src/schema/expenses.ts`,
      'export const expenses = pgTable("expenses", { fxRate: text("fx_rate") });',
    );
    const schemaHit = yield* run(cwd, "--base", floor);
    expect(schemaHit.exitCode).toBe(1);
    expect(schemaHit.stderr).toContain(
      "expenses.fx_rate still referenced in packages/db/src/schema/expenses.ts",
    );
  }).pipe(Effect.scoped, Effect.provide(BunServices.layer), Effect.runPromise));

test("fileReferencesTableColumn detects qualified references and ignores sibling pgTables", () => {
  const schema =
    'export const contacts = pgTable("contacts", { id: uuid("id") });\n' +
    'export const contactSyncState = pgTable("contact_sync_state", { remoteEtag: text("remote_etag") });';
  expect(
    fileReferencesTableColumn({
      filePath: "packages/db/src/schema/contacts.ts",
      content: schema,
      table: "contacts",
      column: "remote_etag",
    }),
  ).toBe(false);
  expect(
    fileReferencesTableColumn({
      filePath: "packages/db/src/schema/contacts.ts",
      content: schema,
      table: "contact_sync_state",
      column: "remote_etag",
    }),
  ).toBe(true);
  expect(
    fileReferencesTableColumn({
      filePath: "packages/core/src/shared/report.ts",
      content: "const x = expenses.fxRate;",
      table: "expenses",
      column: "fx_rate",
    }),
  ).toBe(true);
  expect(
    fileReferencesTableColumn({
      filePath: "packages/core/src/shared/report.ts",
      content: "const x = documents.fxRate;",
      table: "expenses",
      column: "fx_rate",
    }),
  ).toBe(false);
});

test("schema backcompat runs the base revision's tests against current migrations", () =>
  Effect.gen(function* () {
    const { cwd, git, write, fs } = yield* fixture();
    const migrationName = "20260101000000_first";
    const nextMigration = "20260102000000_second";
    const path = yield* Path.Path;
    yield* write(migrationName, "CREATE TABLE a (id int);");
    yield* fs.writeFileString(`${cwd}/package.json`, '{"name":"schema-backcompat-fixture"}');
    const lock = yield* runCommand(process.execPath, ["install", "--lockfile-only"], cwd);
    expect(lock.exitCode, lock.stderr).toBe(0);
    const tests = [
      "packages/adapters/test/sql/primitives.test.ts",
      "packages/db/test/server-persistence-alignment.test.ts",
    ];
    for (const testFile of tests) {
      yield* fs.makeDirectory(path.join(cwd, path.dirname(testFile)), { recursive: true });
      yield* fs.writeFileString(
        path.join(cwd, testFile),
        `import { expect, test } from "bun:test";
test("sees a current migration", async () => {
  expect(await Bun.file("${migration(nextMigration)}").text()).toContain("CREATE TABLE b");
});`,
      );
    }
    yield* git("add", ".");
    yield* git("commit", "-qm", "base schema and regression tests");
    const backcompat = () =>
      runCommand(
        process.execPath,
        [`${import.meta.dir}/check-schema-backcompat.ts`, "--base", "HEAD"],
        cwd,
      );
    const skipped = yield* backcompat();
    expect(skipped.exitCode, skipped.stderr).toBe(0);
    expect(skipped.stdout).toContain("No new migrations");

    yield* fs.remove(`${cwd}/${tests[0]}`);
    yield* write(nextMigration, "CREATE TABLE b (id int);");
    const compatible = yield* backcompat();
    expect(compatible.exitCode, compatible.stderr).toBe(0);
    expect(compatible.stdout).toContain("PGlite compatibility passed");

    yield* write(nextMigration, "DROP TABLE a;");
    const incompatible = yield* backcompat();
    expect(incompatible.exitCode).toBe(1);
    expect(incompatible.stdout + incompatible.stderr).toContain("sees a current migration");
  }).pipe(Effect.scoped, Effect.provide(BunServices.layer), Effect.runPromise));
