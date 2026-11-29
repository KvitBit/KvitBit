// biome-ignore-all lint/suspicious/noMisplacedAssertion: Tests await the command and diagnostic helpers.
import { expect, test } from "bun:test";
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { SourceMap } from "node:module";
import { join, resolve } from "node:path";
import * as Effect from "effect/Effect";

const root = resolve(import.meta.dirname, "..");
const bin = (program) => resolve(root, "../../node_modules/.bin", program);
const emeraldClass = /\.bg-emerald-700\{background-color:var\(--color-emerald-700\)/;
const gapClass = /\.gap-3\\\.5\{gap:calc\(var\(--spacing\)\s*\*\s*3\.5\)/;
const diagnosticLine = /\b(?:error|warning) TS\d+/;
const diagnosticFields = /^(.+?)\((\d+),(\d+)\): error (TS\d+): (.*)$/;
const diagnosticMarker = /ERR_[A-Z_]+/;

function positionOf(source, token) {
  const offset = source.indexOf(token);
  assert.notEqual(offset, -1, `Missing ${token}`);
  const preceding = source.slice(0, offset).split("\n");
  return [preceding.length - 1, preceding.at(-1).length];
}

async function bun(args, expectedStatus = 0) {
  const proc = Bun.spawn([process.execPath, ...args], {
    cwd: root,
    stdout: "pipe",
    stderr: "pipe",
  });
  const [status, stdout, stderr] = await Promise.all([
    proc.exited,
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
  ]);
  const output = stdout + stderr;
  assert.equal(status, expectedStatus, `bun ${args.join(" ")}\n${output}`);
  return output.trim();
}

async function verifyDiagnostics(fixture, expected) {
  const path = `test/fixtures/${fixture}.etsx`;
  const source = readFileSync(join(root, path), "utf8").split("\n");
  const output = await bun(
    [
      bin("effect-tsgo"),
      "tsc@7.1.0-beta",
      "-p",
      `test/fixtures/tsconfig.${fixture}.json`,
      "--runExternalCode",
      "--pretty",
      "false",
    ],
    2,
  );
  const actual = output
    .split("\n")
    .filter((line) => diagnosticLine.test(line))
    .map((line) => {
      const match = diagnosticFields.exec(line);
      assert.ok(match, `Unexpected diagnostic: ${line}`);
      const [, file, row, column, code] = match;
      return { file, row: Number(row), column: Number(column), code };
    });

  const locations = expected.flatMap(([marker, token, codes]) => {
    const index = source.findIndex((line) => diagnosticMarker.exec(line)?.[0] === `ERR_${marker}`);
    assert.ok(index >= 0, `Missing ${marker} marker`);
    const column = source[index + 1].indexOf(token) + 1;
    assert.ok(column > 0, `Missing ${token} after ${marker}`);
    return codes.map((code) => ({ file: path, row: index + 2, column, code }));
  });
  return { actual, locations };
}

test("maps TypeScript and Effect diagnostics to their original .etsx tokens", async () => {
  const types = await verifyDiagnostics("errors", [
    ["WRONG_MSG", "onClick", ["TS2769"]],
    ["NATIVE_CONTROLLED_PROP", "checked", ["TS2769"]],
    ["UNDECLARED_CONTROLLED_PROP", "UiButton", ["TS2769"]],
    ["NATIVE_CONTROLLED_SPREAD", " {...", ["TS2769"]],
    ["UNDECLARED_CONTROLLED_SPREAD", "UiButton", ["TS2769"]],
    ["BAD_PAYLOAD", "notAField", ["TS2339"]],
    ["VOID_CHILDREN", "input", ["TS2345"]],
    ["MISSING_PROP", "LikeButton", ["TS2769"]],
    ["MISSING_HANDLE", "LikeButton", ["TS2769"]],
    ["CHILD_ONEMIT", "LikeButton", ["TS2769"]],
    ["CUSTOM_EL_PROP", "UiButton", ["TS2769"]],
    ["CUSTOM_EL_MSG", "UiButton", ["TS2769"]],
    ["PLAIN_PROP", "title", ["TS2769"]],
    ["PLAIN_MISSING_PROP", "Card", ["TS2769"]],
    ["HANDLE_ONLY_PROP", "title", ["TS2769"]],
    ["PLAIN_MSG", "onClick", ["TS2769"]],
    ["MOUNT_NODE", "onMount", ["TS2769"]],
    ["CUSTOM_MOUNT_NODE", "UiButton", ["TS2769"]],
    ["MOUNT_MSG", "input", ["TS2769"]],
    ["REF_NODE", "ref", ["TS2769"]],
    ["MISSING_SERVICE_R", "HtmlServer", ["TS2379", "TS377004"]],
    ["MISPLACED_READER_R", "HtmlServer", ["TS2379", "TS377004"]],
    ["MISSING_MOUNT_R", "HtmlServer", ["TS2379", "TS377004"]],
    ["UNRESOLVED_ETSX_IMPORT", '"./missing.etsx"', ["TS2307"]],
    ["MISSING_USE_R", "HtmlServer", ["TS2379", "TS377004"]],
    ["UNDECLARED_REFLECTION", "missing", ["TS2353"]],
    ["LEAF_CHILDREN", "children", ["TS2769"]],
  ]);
  const effectRules = await verifyDiagnostics("effect-errors", [
    ["FLOATING_EFFECT", "Effect.succeed", ["TS377001"]],
    ["GLOBAL_CONSOLE", "console.log", ["TS377064"]],
  ]);
  expect(types.actual).toEqual(types.locations);
  expect(effectRules.actual).toEqual(effectRules.locations);
}, 30_000);

test("Knip follows .etsx imports and finds unused exports in them", async () => {
  const output = await bun(
    [
      bin("knip"),
      "--include",
      "files,exports",
      "--no-progress",
      "--reporter",
      "json",
      "--config",
      "test/fixtures/knip.fixture.ts",
      "--no-config-hints",
    ],
    1,
  );
  const { issues } = JSON.parse(output);
  expect(
    issues.map(({ file, exports, files }) => ({
      file,
      exports: exports?.map(({ name }) => name),
      files,
    })),
  ).toEqual([{ file: "test/fixtures/knip/view.etsx", exports: ["unusedEtsxExport"], files: [] }]);
}, 30_000);

test("renders .etsx from a plain Bun process with the preload", async () => {
  const output = await bun([
    "--preload",
    "@kvitbit/effect-ui-jsx/preload",
    "--eval",
    'import * as Effect from "effect/Effect"; import { renderDemo } from "./test/render.ts"; console.log((await Effect.runPromise(renderDemo())).html);',
  ]);
  expect(output).toContain(
    '<option data-testid="filter-option" value="all">Current filter</option>',
  );
});

test("renders and drives the Vite SSR bundle with Tailwind classes from .etsx", async () => {
  // Keep the output under the workspace so its external imports resolve.
  const outDir = mkdtempSync(join(root, "node_modules/.etsx-vite-"));
  try {
    await bun(["--bun", "vite", "build", "--config", "test/vite.config.ts", "--outDir", outDir]);
    const asset = readdirSync(join(outDir, "assets")).find((file) => file.endsWith(".css"));
    assert.ok(asset);
    const css = readFileSync(join(outDir, "assets", asset), "utf8");
    expect(css).toMatch(emeraldClass);
    expect(css).toMatch(gapClass);

    const code = readFileSync(join(outDir, "vite-entry.js"), "utf8");
    const sourceMap = new SourceMap(
      JSON.parse(readFileSync(join(outDir, "vite-entry.js.map"), "utf8")),
    );
    const origin = sourceMap.findEntry(...positionOf(code, '"Clear filter"'));
    const source = readFileSync(join(root, "test/app.etsx"), "utf8");
    expect(origin.originalSource).toEndWith("/test/app.etsx");
    expect([origin.originalLine, origin.originalColumn]).toEqual(
      positionOf(source, '"Clear filter"'),
    );

    const { renderDemo } = await import(join(outDir, "vite-entry.js"));
    const { html, tracked } = await Effect.runPromise(renderDemo());
    expect(html).toContain('<ui-separator orientation="vertical" decorative aria-hidden="true">');
    expect(html).toContain('<ui-separator orientation="horizontal" aria-hidden="false">');
    expect(html).toContain("Filter= Likes=0");
    expect(tracked).toEqual(["like:Star"]);
  } finally {
    rmSync(outDir, { recursive: true, force: true });
  }
}, 30_000);
