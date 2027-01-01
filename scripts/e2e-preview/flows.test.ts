import { describe, expect, test } from "bun:test";
import * as Arr from "effect/Array";
import * as Record from "effect/Record";
import * as Str from "effect/String";
import {
  computeMissingFlows,
  encodeFlowShortCodes,
  formatPassedStatusDescription,
  KVITBIT_E2E_FLOW_IDS,
  KVITBIT_E2E_FLOW_SHORT_CODES,
  KVITBIT_E2E_STATUS_MAX_LENGTH,
  parseFlowsInput,
  parsePassedFlowsFromStatusDescription,
  parsePrBodyE2EFlows,
} from "../../.github/actions/kvitbit-e2e-flows/flows.mjs";
import {
  computeMandatoryFlows,
  KVITBIT_E2E_TABLE_FLOWS,
  type PullRequestFile,
} from "../../.github/actions/kvitbit-e2e-flows/mandatory-flows.mjs";

const LOWERCASE_CODE = /^[a-z]+$/;

describe("kvitbit-e2e-flows PR parser and status encoding", () => {
  test("rejects missing or duplicate ## E2E flows sections", () => {
    expect(parsePrBodyE2EFlows("No section here").ok).toBe(false);
    expect(parsePrBodyE2EFlows("## E2E flows\nnone\n\n## E2E flows\nall").ok).toBe(false);
  });

  test("parses none, all, bullet lists, and comma lists", () => {
    expect(parsePrBodyE2EFlows("## Summary\nhi\n\n## E2E flows\n- none: docs only")).toMatchObject({
      ok: true,
      kind: "none",
      runE2E: false,
      selected: [],
    });
    expect(parsePrBodyE2EFlows("## E2E flows\n`all`")).toMatchObject({
      ok: true,
      kind: "all",
      runE2E: true,
      selected: [...KVITBIT_E2E_FLOW_IDS],
    });
    expect(
      parsePrBodyE2EFlows(
        "## E2E flows\n- `invoicing`: changed VAT calc\n- payments-reminders: due date fix",
      ),
    ).toMatchObject({
      ok: true,
      kind: "subset",
      flows: "invoicing,payments-reminders",
      selected: ["invoicing", "payments-reminders"],
    });
    expect(parsePrBodyE2EFlows("## E2E flows\ninvoicing, expenses")).toMatchObject({
      ok: true,
      kind: "subset",
      flows: "invoicing,expenses",
    });
  });

  test("ignores fenced code blocks and HTML comments", () => {
    const body = Arr.join(
      [
        "<!-- ## E2E flows\nall\n-->",
        "```md",
        "## E2E flows",
        "invoicing",
        "```",
        "## E2E flows",
        "- share-links",
      ],
      "\n",
    );
    expect(parsePrBodyE2EFlows(body)).toMatchObject({
      ok: true,
      flows: "share-links",
    });
  });

  test("stops the section at thematic breaks such as PR footers", () => {
    const body = Arr.join(
      ["## E2E flows", "all", "", "---", '<a href="https://example.com">footer</a>'],
      "\n",
    );
    expect(parsePrBodyE2EFlows(body)).toMatchObject({
      ok: true,
      kind: "all",
      flows: "all",
    });
  });

  test("rejects unknown flows and illegal combinations", () => {
    expect(parsePrBodyE2EFlows("## E2E flows\n- nope").ok).toBe(false);
    expect(parsePrBodyE2EFlows("## E2E flows\n- all\n- invoicing").ok).toBe(false);
    expect(parsePrBodyE2EFlows("## E2E flows\n- none\n- invoicing").ok).toBe(false);
    expect(parseFlowsInput("").ok).toBe(false);
  });

  test("round-trips short codes through commit status descriptions and computes incremental diff", () => {
    const subset = ["invoicing", "payments-reminders", "pwa-ui"] as const;
    const desc = formatPassedStatusDescription(subset);
    expect(desc.length).toBeLessThanOrEqual(140);
    expect(parsePassedFlowsFromStatusDescription(desc)).toEqual(subset);
    expect(computeMissingFlows(["invoicing", "expenses", "pwa-ui"], subset)).toEqual(["expenses"]);
    expect(encodeFlowShortCodes(KVITBIT_E2E_FLOW_IDS)).toBe("all");
    expect(
      parsePassedFlowsFromStatusDescription(formatPassedStatusDescription(KVITBIT_E2E_FLOW_IDS)),
    ).toEqual([...KVITBIT_E2E_FLOW_IDS]);
  });

  test("registers all 14 lanes with unique lowercase short codes", () => {
    expect(KVITBIT_E2E_FLOW_IDS).toHaveLength(14);
    expect(KVITBIT_E2E_FLOW_IDS).toContain("roles-rbac");
    expect(KVITBIT_E2E_FLOW_IDS).toContain("locale-cs");
    expect(KVITBIT_E2E_FLOW_SHORT_CODES["roles-rbac"]).toBe("rr");
    expect(KVITBIT_E2E_FLOW_SHORT_CODES["locale-cs"]).toBe("lc");
    const codes = Arr.map(KVITBIT_E2E_FLOW_IDS, (id) => KVITBIT_E2E_FLOW_SHORT_CODES[id]);
    expect(new Set(codes).size).toBe(KVITBIT_E2E_FLOW_IDS.length);
    for (const code of codes) {
      expect(code).toMatch(LOWERCASE_CODE);
    }
  });

  test("every lane has a Playwright spec, so no lane passes on setup alone", async () => {
    for (const id of KVITBIT_E2E_FLOW_IDS) {
      expect(await Bun.file(`e2e/flows/${id}.pw.ts`).exists()).toBe(true);
    }
  });

  test("the new lanes parse from a PR body and round-trip through status codes", () => {
    expect(parsePrBodyE2EFlows("## E2E flows\n- roles-rbac\n- `locale-cs`")).toMatchObject({
      ok: true,
      kind: "subset",
      flows: "roles-rbac,locale-cs",
    });
    const desc = formatPassedStatusDescription(["locale-cs", "roles-rbac", "pwa-ui"]);
    expect(desc).toBe("Passed E2E flows [pw,rr,lc]");
    expect(parsePassedFlowsFromStatusDescription(desc)).toEqual([
      "pwa-ui",
      "roles-rbac",
      "locale-cs",
    ]);
  });

  test("commit status descriptions stay within the GitHub limit for 13 of 14 and all 14", () => {
    for (const skipped of KVITBIT_E2E_FLOW_IDS) {
      const thirteen = Arr.filter(KVITBIT_E2E_FLOW_IDS, (id) => id !== skipped);
      const desc = formatPassedStatusDescription(thirteen);
      expect(desc.length).toBeLessThanOrEqual(KVITBIT_E2E_STATUS_MAX_LENGTH);
      expect(parsePassedFlowsFromStatusDescription(desc)).toEqual(thirteen);
    }
    const all = formatPassedStatusDescription(KVITBIT_E2E_FLOW_IDS);
    expect(all.length).toBeLessThanOrEqual(KVITBIT_E2E_STATUS_MAX_LENGTH);
    expect(parsePassedFlowsFromStatusDescription(all)).toEqual([...KVITBIT_E2E_FLOW_IDS]);
  });
});

const headSha = Str.repeat("a", 40);
const all = [...KVITBIT_E2E_FLOW_IDS];
const migrationPath = "packages/db/drizzle/20270101000000_change/migration.sql";

const changed = (
  filename: string,
  patch?: string,
  overrides: Partial<PullRequestFile> = {},
): PullRequestFile => {
  const lines = Str.split(patch ?? "", "\n");
  return {
    filename,
    status: "modified",
    additions: Arr.filter(lines, (line) => Str.startsWith(line, "+")).length,
    deletions: Arr.filter(lines, (line) => Str.startsWith(line, "-")).length,
    contents_url: `https://api.github.com/repos/acme/app/contents/file?ref=${headSha}`,
    ...(patch === undefined ? overrides : { patch, ...overrides }),
  };
};
const migration = (sql: string) => {
  const added = Arr.map(Str.split(sql, "\n"), (line) => `+${line}`);
  return changed(migrationPath, Arr.join([`@@ -0,0 +1,${added.length} @@`, ...added], "\n"), {
    status: "added",
  });
};
const mandatory = (...files: ReadonlyArray<PullRequestFile>) =>
  computeMandatoryFlows(files, { changedFiles: files.length, headSha }).flows;

describe("mandatory flows from migrations", () => {
  test("Drizzle executes both indexes even when its breakpoint shares a line", () => {
    const sql =
      'CREATE INDEX "i" ON "documents" ("x");--> statement-breakpoint CREATE INDEX "j" ON "payments" ("y");';
    expect(mandatory(migration(sql))).toEqual(["invoicing", "payments-reminders"]);
  });

  test.each([
    ['ALTER TABLE "auth"."session" ADD COLUMN "x" text;', ["public-auth"]],
    ['ALTER TABLE "memberships" ADD COLUMN "x" text;', ["workspace-team"]],
    ['CREATE INDEX "i" ON "invitations" ("email") WHERE "x" = \'a;b\';', ["workspace-team"]],
    ['ALTER TABLE "public"."documents" ADD COLUMN "x" text;', ["invoicing"]],
    ['CREATE UNIQUE INDEX "i" ON "payments" ("x");', ["payments-reminders"]],
    [
      '-- a; comment\nALTER TABLE "payments" ADD COLUMN "x" text;--> statement-breakpoint\nALTER TABLE "document_lines" ALTER COLUMN "x" SET NOT NULL;',
      ["invoicing", "payments-reminders"],
    ],
    [
      'ALTER TABLE "payments" ADD CONSTRAINT "f" FOREIGN KEY ("u") REFERENCES "auth"."user"("id");',
      ["public-auth", "payments-reminders"],
    ],
  ])("classifies %s", (sql, flows) => {
    expect<ReadonlyArray<string>>(mandatory(migration(sql))).toEqual(flows);
  });

  test.each([
    'ALTER TABLE "contacts" ADD COLUMN "x" text;',
    'ALTER TABLE "other"."documents" ADD COLUMN "x" text;',
    "ALTER TABLE documents ADD COLUMN x text;",
    'ALTER TABLE "documents" RENAME TO "invoices";',
    'ALTER TABLE "payments" ADD CONSTRAINT "f" FOREIGN KEY ("b") REFERENCES "bank_movements"("id");',
    'ALTER TABLE "payments" ADD CONSTRAINT "f" FOREIGN KEY ("b") REFERENCES bank_movements("id");',
    'DROP TABLE "documents";',
    'DROP INDEX "documents_idx";',
    "ALTER TYPE \"document_kind\" ADD VALUE 'x';",
    'UPDATE "documents" SET "x" = 1;',
    "DO $$ BEGIN PERFORM 1; END $$;",
    'ALTER TABLE "documents" ADD COLUMN "x" text; /* ; */',
    'ALTER TABLE "documents" ADD COLUMN "x" text DEFAULT E\'\\\'; DROP TABLE contacts; --\';',
    'ALTER TABLE "documents" ADD COLUMN "x" text DEFAULT \'open;',
    'ALTER TABLE "documents" ADD COLUMN "x" text;\nSELECT 1;',
    "-- nothing",
  ])("requires all flows for %s", (sql) => {
    expect(mandatory(migration(sql))).toEqual(all);
  });

  test("requires all flows unless the migration is newly added with its full patch", () => {
    const file = migration('ALTER TABLE "documents" ADD COLUMN "x" text;');
    for (const status of ["modified", "removed", "renamed"]) {
      expect(mandatory({ ...file, status })).toEqual(all);
    }
    expect(mandatory({ ...file, additions: file.additions + 1 })).toEqual(all);
    const { patch: _patch, ...withoutPatch } = file;
    expect(mandatory(withoutPatch)).toEqual(all);
  });

  test("trusts a generated snapshot only next to its new migration", () => {
    const snapshot = changed(
      Str.replace(migrationPath, "migration.sql", "snapshot.json"),
      undefined,
      {
        status: "added",
        additions: 9000,
      },
    );
    const sql = migration('ALTER TABLE "documents" ADD COLUMN "x" text;');
    expect(mandatory(snapshot, sql)).toEqual(["invoicing"]);
    expect(mandatory(snapshot)).toEqual(all);
  });
});

describe("mandatory flows from schema sources", () => {
  const workspaces = "packages/db/src/schema/workspaces.ts";
  const documents = "packages/db/src/schema/documents.ts";
  const column = '     x: text("x"),\n+    y: text("y"),\n   },';

  test("maps auth files and individual tables in shared files", () => {
    expect(mandatory(changed("packages/db/src/schema/auth.ts", "@@ -1 +1 @@\n+x"))).toEqual([
      "public-auth",
    ]);
    const hunk = (table: string) => `@@ -9,2 +9,3 @@ export const ${table} = pgTable(\n${column}`;
    expect(mandatory(changed(workspaces, hunk("memberships")))).toEqual(["workspace-team"]);
    expect(mandatory(changed(documents, hunk("documentLines")))).toEqual(["invoicing"]);
    expect(mandatory(changed(documents, hunk("payments")))).toEqual(["payments-reminders"]);
    expect(mandatory(changed(workspaces, hunk("bankAccounts")))).toEqual(all);
    expect(mandatory(changed(documents, `@@ -9,2 +9,3 @@\n${column}`))).toEqual(all);
  });

  test("follows declarations that start inside a hunk", () => {
    const patch = Arr.join(
      [
        "@@ -270,8 +270,10 @@ export const documentRelations = pgTable(",
        "   ],",
        " );",
        " ",
        "+/** Received money. */",
        " export const payments = pgTable(",
        '   "payments",',
        "   {",
        '+    y: text("y"),',
      ],
      "\n",
    );
    expect(mandatory(changed(documents, patch))).toEqual(["payments-reminders"]);
  });

  test("ignores added imports but not a rebound import or a shared helper", () => {
    const table = `@@ -285,2 +286,3 @@ export const payments = pgTable(\n${column}`;
    const added = "@@ -2,3 +2,4 @@\n import {\n   check,\n+  date,\n   text,";
    expect(mandatory(changed(documents, `${added}\n${table}`))).toEqual(["payments-reminders"]);
    const rebound =
      '@@ -1,1 +1,1 @@\n-import { text } from "drizzle-orm/pg-core";\n+import { text } from "./columns";';
    expect(mandatory(changed(documents, `${rebound}\n${table}`))).toEqual(all);
    const helper = "@@ -52,1 +52,1 @@\n-const isoDate = 1;\n+const isoDate = 2;";
    expect(mandatory(changed(documents, `${helper}\n${table}`))).toEqual(all);
  });

  test("every mapped table still exists in the schema", async () => {
    const sources = await Promise.all(
      Arr.map([documents, workspaces], (path) => Bun.file(path).text()),
    );
    const source = Arr.join(sources, "\n");
    for (const table of Record.keys(KVITBIT_E2E_TABLE_FLOWS)) {
      const name = Str.snakeToCamel(table);
      expect(source).toMatch(new RegExp(`export const ${name} = pgTable\\(\\s*"${table}"`));
    }
  });
});

describe("mandatory flows from other files", () => {
  test.each([
    "packages/db/src/schema/enums.ts",
    "packages/db/src/schema/contacts.ts",
    "packages/db/drizzle.config.ts",
    "apps/server/src/migrate.ts",
    "infra/bootstrap.sql",
    "e2e/fixtures/synthetic-business.ts",
  ])("requires all flows for %s", (path) => {
    expect(mandatory(changed(path, "@@ -1 +1 @@\n+x"))).toEqual(all);
  });

  test("requires nothing for unrelated files, database tests and tooling", () => {
    const patch = "@@ -1 +1 @@\n+x";
    expect(
      mandatory(
        changed("README.md", patch),
        changed("packages/db/test/migration.test.ts", patch),
        changed("packages/db/biome.json", patch),
      ),
    ).toEqual([]);
  });

  test("a rename out of the database directory still counts", () => {
    const file = changed("docs/old.ts", undefined, {
      status: "renamed",
      previous_filename: "packages/db/src/schema/auth.ts",
    });
    expect(mandatory(file)).toEqual(all);
  });

  test("requires all flows for an incomplete or stale file list", () => {
    const readme = changed("README.md", "@@ -1 +1 @@\n+x");
    const flows = (files: ReadonlyArray<PullRequestFile>, changedFiles: number) =>
      computeMandatoryFlows(files, { changedFiles, headSha }).flows;
    expect(flows([readme], 1)).toEqual([]);
    expect(flows([readme], 2)).toEqual(all);
    expect(flows([readme, readme], 2)).toEqual(all);
    expect(flows([{ ...readme, contents_url: "https://x/f?ref=other" }], 1)).toEqual(all);
    // GitHub links removed files at the merge base.
    const removed = { ...readme, status: "removed", contents_url: "https://x/f?ref=base" };
    expect(flows([removed], 1)).toEqual([]);
  });
});
