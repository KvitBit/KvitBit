// biome-ignore-all lint/suspicious/noMisplacedAssertion: Tests await the command and diagnostic helpers.
import { expect, test } from "bun:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const bin = (program) => resolve(root, "../../node_modules/.bin", program);
const diagnosticLine = /\b(?:error|warning) TS\d+/;
const diagnosticFields = /^(.+?)\((\d+),(\d+)\): error (TS\d+): (.*)$/;
const diagnosticMarker = /ERR_[A-Z_]+/;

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
  const path = `test/fixtures/${fixture}.tsx`;
  const source = readFileSync(join(root, path), "utf8").split("\n");
  const output = await bun(
    [
      bin("effect-tsgo"),
      "tsc",
      "-p",
      `test/fixtures/tsconfig.${fixture}.json`,
      "--pretty",
      "false",
    ],
    1,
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

test("reports TypeScript and Effect diagnostics on standard .tsx files", async () => {
  const types = await verifyDiagnostics("errors", [
    ["WRONG_MSG", "onClick", ["TS2322"]],
    ["NATIVE_CONTROLLED_PROP", "checked", ["TS2322"]],
    ["UNDECLARED_CONTROLLED_PROP", "value", ["TS2322"]],
    ["NATIVE_CONTROLLED_SPREAD", "div", ["TS2322"]],
    ["UNDECLARED_CONTROLLED_SPREAD", "UiButton", ["TS2322"]],
    ["BAD_PAYLOAD", "notAField", ["TS2339"]],
    ["VOID_CHILDREN", "cannot have children", ["TS2747"]],
    ["CUSTOM_EL_PROP", "disabled", ["TS2322"]],
    ["CUSTOM_EL_MSG", "onAction", ["TS2322"]],
    ["PLAIN_PROP", "title", ["TS2322"]],
    ["PLAIN_MISSING_PROP", "Card", ["TS2741"]],
    ["HANDLE_ONLY_PROP", "title", ["TS2322"]],
    ["PLAIN_MSG", "onClick", ["TS2739"]],
    ["MOUNT_NODE", "onMount", ["TS2322"]],
    ["CUSTOM_MOUNT_NODE", "onMount", ["TS2322"]],
    ["MOUNT_MSG", "onMount", ["TS2322"]],
    ["MOUNT_REQUIRES_R", "onMount", ["TS2322"]],
    ["USE_REQUIRES_R", "use", ["TS2322"]],
    ["REF_NODE", "ref", ["TS2375"]],
    ["CHILD_PROPS_SEPARATED", "LikeButton", ["TS2769"]],
    ["MISSING_SERVICE_R", "HtmlServer", ["TS2379", "TS377004"]],
    ["MISPLACED_READER_R", "HtmlServer", ["TS2379", "TS377004"]],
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

test("renders .tsx from a plain Bun process without a preload", async () => {
  const output = await bun([
    "--eval",
    'import * as Effect from "effect/Effect"; import { renderDemo } from "./test/render.ts"; console.log((await Effect.runPromise(renderDemo())).html);',
  ]);
  expect(output).toContain(
    '<option data-testid="filter-option" value="all">Current filter</option>',
  );
});
