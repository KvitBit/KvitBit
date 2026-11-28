// biome-ignore-all lint/performance/noAwaitInLoops: Run fixture subprocesses sequentially.
// biome-ignore-all lint/suspicious/noMisplacedAssertion: The test awaits its fixture helper.

import { test } from "bun:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

const parseError = /^broken\.etsx: Unexpected token \(1:\d+\)\n$/;
const checker = resolve(import.meta.dirname, "../../../scripts/check-import-cycles.mjs");
test("checks runtime import cycles involving .etsx and TypeScript", async () => {
  const scratch = mkdtempSync(join(tmpdir(), "etsx-import-cycles-"));

  async function verify(name, files, expectedStatus, expectedStderr = "", paths = ["."]) {
    const cwd = join(scratch, name);
    for (const [file, source] of Object.entries(files)) {
      const destination = join(cwd, file);
      mkdirSync(dirname(destination), { recursive: true });
      if (typeof source === "string") writeFileSync(destination, source);
      else symlinkSync(source.target, destination);
    }
    const proc = Bun.spawn([process.execPath, checker, ...paths], {
      cwd,
      stdout: "pipe",
      stderr: "pipe",
    });
    const [status, stdout, stderr] = await Promise.all([
      proc.exited,
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
    ]);
    assert.equal(status, expectedStatus, `${name}: ${stderr}`);
    assert.equal(stdout, "", name);
    const matches =
      expectedStderr instanceof RegExp
        ? expectedStderr.test(stderr)
        : stderr.trimEnd() === expectedStderr;
    assert.ok(matches, `${name}: expected ${expectedStderr}, got ${stderr}`);
  }

  try {
    await verify(
      "Biome mirror's explicit .etsx cycle",
      {
        "a.etsx": 'import { b } from "./b.etsx";\n\nexport const a = () => b();\n',
        "b.etsx": 'import { a } from "./a.etsx";\n\nexport const b = () => a();\n',
      },
      1,
      "Import cycle: a.etsx -> b.etsx -> a.etsx",
    );
    await verify(
      "mixed .ts and .etsx cycle from a single file",
      {
        "a.ts": 'import "./b.etsx";',
        "b.etsx": 'import "./a.ts"; export const view = <div />;',
      },
      1,
      "Import cycle: a.ts -> b.etsx -> a.ts",
      ["b.etsx"],
    );
    await verify(
      "star and named re-exports",
      {
        "a.etsx": 'export * from "./b.etsx"; export const a = 1;',
        "b.etsx": 'export { a } from "./a.etsx";',
      },
      1,
      "Import cycle: a.etsx -> b.etsx -> a.etsx",
    );
    await verify(
      "nested string-literal dynamic import",
      {
        "a.ts": 'export const load = () => import("./b.etsx");',
        "b.etsx": 'import "./a.ts";',
      },
      1,
      "Import cycle: a.ts -> b.etsx -> a.ts",
    );
    await verify(
      "dynamic import with a template literal and no substitutions",
      {
        "a.etsx": "export const load = () => import(`./b.ts`);",
        "b.ts": 'import "./a.etsx";',
      },
      1,
      "Import cycle: a.etsx -> b.ts -> a.etsx",
    );
    await verify(
      "Bun resolves a .jsx import to a .tsx file",
      {
        "a.etsx": 'import "./b.jsx";',
        "b.tsx": 'import "./a.etsx";',
      },
      1,
      "Import cycle: a.etsx -> b.tsx -> a.etsx",
    );
    for (const [explicit, fallback] of [
      [".js", ".ts"],
      [".jsx", ".tsx"],
      [".mjs", ".mts"],
      [".cjs", ".cts"],
    ]) {
      await verify(
        `an explicit ${explicit} file takes precedence over its ${fallback} sibling`,
        {
          "a.etsx": `import "./b${explicit}";`,
          [`b${explicit}`]: "export const valid = 1;",
          [`b${fallback}`]: 'import "./a.etsx";',
        },
        0,
      );
    }
    await verify(
      "TypeScript import assignments",
      {
        "a.cts": 'import b = require("./b.cjs"); export const a = () => b.b();',
        "b.cts": 'import a = require("./a.cjs"); export const b = () => a.a();',
      },
      1,
      "Import cycle: a.cts -> b.cts -> a.cts",
    );
    await verify(
      "type-only TypeScript import assignment",
      {
        "a.cts": 'import type b = require("./b.cjs"); export type A = b.B;',
        "b.cts":
          'import a = require("./a.cjs"); export type B = number; export const load = () => a;',
      },
      0,
    );

    // A value edge back to a makes each type-only form individually observable.
    for (const [name, declaration] of [
      ["import type", 'import type { T } from "./b.etsx";'],
      ["inline type import", 'import { type T } from "./b.etsx";'],
      ["export type", 'export type { T } from "./b.etsx";'],
      ["inline type re-export", 'export { type T } from "./b.etsx";'],
      ["export type star", 'export type * from "./b.etsx";'],
      ["type query", 'type T = typeof import("./b.etsx");'],
      [
        "nonliteral dynamic import",
        'const path = "./b.etsx"; export const load = () => import(path);',
      ],
      [
        "dynamic import with a template substitution",
        `const name = "b"; export const load = () => import(\`./\${name}.etsx\`);`,
      ],
    ]) {
      await verify(
        name,
        { "a.ts": declaration, "b.etsx": 'import "./a.ts"; export type T = number;' },
        0,
      );
    }
    for (const [name, declaration] of [
      ["mixed type and value import", 'import { type T, b } from "./b.etsx";'],
      ["mixed type and value re-export", 'export { type T, b } from "./b.etsx";'],
      ["empty runtime import", 'import {} from "./b.etsx";'],
    ]) {
      await verify(
        name,
        {
          "a.ts": declaration,
          "b.etsx": 'import "./a.ts"; export type T = number; export const b = 1;',
        },
        1,
        "Import cycle: a.ts -> b.etsx -> a.ts",
      );
    }

    await verify(
      "extensionless, index, and JavaScript substitutions",
      {
        "a.ts": 'import "./dir";',
        "dir/index.etsx": 'import "../b.js";',
        "b.tsx": 'import "./c.mjs";',
        "c.mts": 'import "./d.cjs";',
        "d.cts": 'import "./view.js";',
        "view.etsx": 'import "./a";',
      },
      1,
      "Import cycle: a.ts -> dir/index.etsx -> b.tsx -> c.mts -> d.cts -> view.etsx -> a.ts",
    );
    await verify(
      "JavaScript suffix with a directory index fallback",
      {
        "a.ts": 'import "./components.js";',
        "components.js/index.ts": 'import "../a.ts";',
      },
      1,
      "Import cycle: a.ts -> components.js/index.ts -> a.ts",
    );
    await verify(
      "directory import with a trailing slash and a sibling file",
      {
        "a.ts": 'import "./dir/";',
        "dir.ts": "export const file = 1;",
        "dir/index.etsx": 'import "../a.ts";',
      },
      1,
      "Import cycle: a.ts -> dir/index.etsx -> a.ts",
    );
    await verify(
      "self import and deterministic order across input paths",
      {
        "a.ts": 'import "./a";',
        "b.etsx": 'import "./c.etsx";',
        "c.etsx": 'import "./b.etsx";',
      },
      1,
      "Import cycle: a.ts -> a.ts\nImport cycle: b.etsx -> c.etsx -> b.etsx",
      ["c.etsx", "a.ts", "b.etsx"],
    );
    for (const seed of ["a.ts", "view.ts"]) {
      await verify(
        `linked source file from ${seed}`,
        {
          "a.ts": 'import "./view.ts";',
          "actual.ts": 'import "./a.ts";',
          "view.ts": { target: "actual.ts" },
        },
        1,
        "Import cycle: a.ts -> actual.ts -> a.ts",
        [seed],
      );
    }
    await verify(
      "excluded directories and non-source files",
      {
        "a.ts": 'import "./styles.css"; import "./dist/invalid.etsx"; import "./linked.etsx";',
        "styles.css": "body {}",
        "dist/invalid.etsx": "export const = ;",
        "linked.etsx": { target: "dist/invalid.etsx" },
        "nested/node_modules/invalid.ts": "export const = ;",
        ".git/invalid.mts": "export const = ;",
      },
      0,
    );
    await verify(
      "TypeScript assertions, ambient declarations, and JSX",
      {
        "a.ts": 'import "./b.etsx"; export const a = <number>1;',
        "ambient.d.ts": "export const ambient: string;",
        "b.etsx": 'import "./a.ts"; export const view = <div />;',
      },
      1,
      "Import cycle: a.ts -> b.etsx -> a.ts",
    );
    for (const extension of ["mts", "cts"]) {
      const file = `broken.${extension}`;
      await verify(
        `reserved syntax in .${extension}`,
        { [file]: "export const answer = <number>42;" },
        2,
        new RegExp(`^broken\\.${extension}: This syntax is reserved`),
      );
    }
    await verify(
      "syntax error in an otherwise unreachable source",
      { "a.ts": "export const a = 1;", "broken.etsx": "export const = ;" },
      2,
      parseError,
    );
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}, 30_000);
