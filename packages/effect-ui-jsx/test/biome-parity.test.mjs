// biome-ignore-all lint/suspicious/noMisplacedAssertion: The test awaits its fixture helper.

import { test } from "bun:test";
import assert from "node:assert/strict";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { biome, checkout, mirrorConfig, runBiome } from "../../../scripts/biome-etsx.mjs";

const gritExtension = /\.grit$/;
const etsxExtension = /\.etsx$/;
const checkDuration = / in \d+(?:\.\d+)?(?:ms|µs|s)\./;
const leakedMirrorPath = /biome-etsx-|\.tsx:\d+/;
const unusedVariable = /lint\/correctness\/noUnusedVariables/;
const oneWarning = /Found 1 warning\./;
const errorCount = /Found \d+ errors?\./;
const unsafeTypeAssertion = /lint\/nursery\/noUnsafeTypeAssertion/;
const organizeImports = /assist\/source\/organizeImports/;
const unresolvedImports = /noUnresolvedImports/;
const formatFile = /round-trip\.etsx format/;
const formattedJsx = /<div id="demo">\s*<span>\{1 \+ 2\}<\/span>\s*<\/div>/;
const malformedFile = /malformed\.etsx:\d+/;
const siblingCollision = /sibling .*round-trip\.tsx already exists/;

const rules = {
  "no-app-browser-globals": "export const title = document.title;",
  "no-direct-async-storage":
    'import AsyncStorage from "@react-native-async-storage/async-storage";\nexport const read = () => AsyncStorage.getItem("k");',
  "no-direct-bun-spawn-or-stdio": 'export const run = () => Bun.spawn(["echo", "hi"]);',
  "no-hidden-metadata": 'export const key = Symbol.for("kvitbit.hidden");',
  "no-ip-range-policy":
    'import { BlockList } from "node:net";\nexport const list = new BlockList();',
  "no-manual-provider-http": "export const send = globalThis.fetch;",
  "no-mock-module-outside-testing":
    'export const stub = () => mock.module("expo-router", () => ({}));',
  "no-optional-service-lookup":
    'import * as Effect from "effect/Effect";\nexport const opt = Effect.serviceOption(MyService);',
  "no-passthrough-service-alias":
    "export const AliasLive = Layer.effect(Alias, Effect.service(Canonical));",
  "no-raw-aead": 'export const alg = "AES-GCM";',
  "no-scripts-relative-workspace-imports":
    'import { x } from "../packages/core/src/index";\nexport const y = () => x;',
  "no-sql-in-handlers":
    'import * as SqlClient from "effect/sql/SqlClient";\nexport const client = SqlClient;',
  "no-ui-port-testing-in-prod":
    'import { LocalEngineTesting } from "@kvitbit/ui-port/testing";\nexport const t = LocalEngineTesting;',
  "no-wiring-config-read":
    'import * as Config from "effect/Config";\nexport const val = Config.string("SECRET");',
  "no-leaked-send": "export const capture = () => ({ send });",
  "no-create-send": "const { createSend: make } = runtime; make(owner);",
  "no-non-jsx-effect-ui": 'export const result = Kit?.["Card"]((h), props);',
  "no-bare-promises": "Promise [ 'all' ] ( [a] );",
  "no-chained-type-assertions": 'export const value = ("text" as unknown) as number;',
  "no-conditional-empty-object-spread":
    "export const config = { ...base, ...(flag ? { limit: 1 } : {}) };",
  "no-noop-element-ternary":
    "export const View = ({ show }: { show: boolean }) => <div>{show ? <span /> : null}</div>;",
  "no-direct-effect-runs":
    'import * as Fx from "effect/Effect"; export const result = Fx.runSyncExit(work);',
  "no-direct-process-env": "export const value = process['env'].NODE_ENV;",
  "no-known-value-widening": "export const data: object = { count: 1 };",
  "no-object-parameters": "export const id = (item: object) => item;",
  "no-raw-transport": 'export const load = () => globalThis.fetch("/api");',
  "no-transport-lookup":
    'import * as Effect from "effect/Effect";\nexport const client = Effect.gen(function* () { return yield* Api.KvitbitApi; });',
  "no-repeated-computed-conditional-operand":
    "export const name = items[key] ? items[key].name : null;",
  "no-runtime-typeof": 'export const valid = typeof input === "string";',
  "no-shape-in-symbol-names": "export const itemShape = 1;",
  "no-synchronous-subprocess":
    'import { execFileSync as run } from "node:child_process"; run("git");',
  "no-throw-in-effect-modules": "export const run = () => { throw new Error('invalid'); };",
  "no-try-catch": "try { perform(); } finally { cleanup(); }",
  "no-unknown-parameters": "export const inspect = (input: unknown) => input;",
  "no-unknown-type-aliases": "export type Item = unknown;",
  "no-unsafe-dictionary-type": "export type Dictionary = Record<string, unknown>;",
  "no-useless-alias": "const name = 'Anna'; const alias = name; console.log(alias);",
  "no-widen-then-assert": "const value: unknown = 1; export const number = value as number;",
  "no-wildcard-reexport": 'export * from "./other";',
  "prefer-effect-fn": "export const run = () => Effect.gen(function* () { return yield* work; });",
  "prefer-effect-value": 'export const run = Effect.fn("load")(() => Effect.sync(read));',
  "prefer-effect-when": "export const run = flag ? work : Effect.void;",
  "design-system-classname-passthrough":
    'export const Box = ({ class: cls }: { class?: string }) => <div class="p-2" />;',
  "design-system-closed-variants": "export interface ButtonProps { readonly variant?: string; }",
  "design-system-icon-button-label":
    'export const View = () => <Button><Icon name="close" /></Button>;',
  "design-system-layout-only-classname":
    'import { Card } from "../ui/kit.etsx";\nexport const View = () => <Card class="bg-primary" />;',
  "design-system-no-boolean-variants":
    "export interface ButtonProps { readonly isPrimary?: boolean; }",
  "design-system-no-important": 'export const View = () => <div class="!p-4" />;',
  "design-system-no-inline-style": 'export const View = () => <div style={{ padding: "8px" }} />;',
  "design-system-no-raw-values": 'export const View = () => <div class="p-[13px]" />;',
  "design-system-no-reach-in-selectors":
    'import { Card } from "../ui/kit.etsx";\nexport const View = () => <Card class="[&_span]:text-primary" />;',
  "design-system-no-rebuilt-primitives":
    'export const View = () => <button type="button">Save</button>;',
  "design-system-no-template-classname":
    "export const View = ({ extra }: { extra: string }) => <div class={`p-4 $" + "{extra}`} />;",
  "design-system-one-way-imports":
    'import { x } from "@kvitbit/mobile";\nexport const y = () => x();',
  "design-system-prefer-shorthand": 'export const View = () => <div class="h-6 w-6" />;',
  "design-system-semantic-tokens-only": 'export const View = () => <div class="bg-red-500" />;',
  "design-system-wrapped-libraries":
    'import { createButton } from "@ui-sdk/web";\nexport const x = () => createButton();',
  "mobile-design-system-closed-variants":
    "export interface ButtonProps { readonly variant?: string; }",
  "mobile-design-system-icon-button-label":
    "export const View = () => <Pressable><CloseIcon /></Pressable>;",
  "mobile-design-system-no-boolean-variants":
    "export interface ButtonProps { readonly isPrimary?: boolean; }",
  "mobile-design-system-no-inline-style":
    "export const Box = () => <View style={{ padding: 8 }} />;",
  "mobile-design-system-no-raw-colors": 'export const tint = "#ff0000";',
  "mobile-design-system-no-rebuilt-primitives":
    'import { Switch } from "react-native";\nexport const control = Switch;',
  "mobile-design-system-one-way-imports":
    'import { x } from "../features/home";\nexport const y = () => x();',
  "mobile-design-system-semantic-tokens-only":
    'import { BrandMark } from "@kvitbit/brand";\nexport const mark = BrandMark;',
  "mobile-design-system-wrapped-libraries":
    'import { Svg } from "react-native-svg";\nexport const icon = Svg;',
};

const ruleDirs = {
  "no-app-browser-globals": "apps/web/src/app/parity",
  "no-direct-async-storage": "apps/mobile/src/features/parity",
  "no-direct-bun-spawn-or-stdio": "infra/alchemy/src/release/parity",
  "no-hidden-metadata": "apps/server/src/parity",
  "no-manual-provider-http": "packages/adapters/src/fx",
  "no-mock-module-outside-testing": "apps/mobile/src/features/parity",
  "no-optional-service-lookup": "apps/server/src/parity",
  "no-passthrough-service-alias": "packages/core/src/parity",
  "no-scripts-relative-workspace-imports": "scripts/parity",
  "no-sql-in-handlers": "apps/server/src/http/groups/parity",
  "no-wiring-config-read": "apps/server/src/wiring/parity",
  "design-system-classname-passthrough": "apps/web/src/ui",
  "design-system-closed-variants": "apps/web/src/ui",
  "design-system-no-boolean-variants": "apps/web/src/ui",
  "mobile-design-system-closed-variants": "apps/mobile/src/ui",
  "mobile-design-system-icon-button-label": "apps/mobile/src/parity",
  "mobile-design-system-no-boolean-variants": "apps/mobile/src/ui",
  "mobile-design-system-no-inline-style": "apps/mobile/src/parity",
  "mobile-design-system-no-raw-colors": "apps/mobile/src/parity",
  "mobile-design-system-no-rebuilt-primitives": "apps/mobile/src/parity",
  "mobile-design-system-one-way-imports": "apps/mobile/src/ui",
  "mobile-design-system-semantic-tokens-only": "apps/mobile/src/parity",
  "mobile-design-system-wrapped-libraries": "apps/mobile/src/parity",
};

test("mirrors Biome rules, formatting and diagnostics for .etsx", async () => {
  const config = Bun.JSONC.parse(readFileSync(join(checkout, "biome.jsonc"), "utf8"));
  const configured = config.plugins.map(({ path }) =>
    path.split("/").at(-1).replace(gritExtension, ""),
  );
  const checkedIn = readdirSync(join(checkout, "lint"))
    .filter((name) => name.endsWith(".grit"))
    .map((name) => name.replace(gritExtension, ""));
  assert.deepEqual(
    Object.keys(rules).sort((left, right) => left.localeCompare(right)),
    configured.sort((left, right) => left.localeCompare(right)),
  );
  assert.deepEqual(
    checkedIn.sort((left, right) => left.localeCompare(right)),
    configured,
  );
  const excludesTests = config.plugins
    .filter(({ includes }) => includes.some((glob) => glob.includes("{test,spec,test-utils}")))
    .map(({ path }) => path.split("/").at(-1).replace(gritExtension, ""));

  const scratch = realpathSync(mkdtempSync(join(tmpdir(), "etsx-biome-test-")));
  const repoRoot = join(scratch, "repo");
  const tmp = join(scratch, "mirrors");
  mkdirSync(repoRoot);
  mkdirSync(tmp);

  function write(path, contents) {
    const dest = join(repoRoot, path);
    mkdirSync(dirname(dest), { recursive: true });
    writeFileSync(dest, contents);
  }

  async function run(mode, paths, shouldWrite = false) {
    const result = await runBiome({
      repoRoot,
      cwd: repoRoot,
      tempRoot: tmp,
      mode,
      paths,
      write: shouldWrite,
    });
    assert.deepEqual(readdirSync(tmp), [], "Biome mirror must be removed after the command");
    return { status: result.status, output: result.stdout + result.stderr };
  }

  function diagnostics(output, path) {
    const lines = output.split("\n");
    return lines.flatMap((line, index) => {
      if (!line.startsWith(`${path}:`)) return [];
      const end = lines.findIndex((next, i) => i > index && next.startsWith("  >"));
      return [lines.slice(index, end < 0 ? index + 1 : end).join("\n")];
    });
  }

  try {
    mirrorConfig(checkout, repoRoot);
    write("package.json", '{"dependencies":{"effect":"4.1.4"}}');
    symlinkSync(join(checkout, "node_modules"), join(repoRoot, "node_modules"), "junction");
    const dir = "apps/web/src/parity";
    const validJsx = `${dir}/effect-ui-valid.etsx`;
    write(
      validJsx,
      "export const view = (h) => <UiButton>{String(h[`queries`].label)}</UiButton>;\n",
    );
    const templateKeyJsx = `${dir}/effect-ui-template-key.etsx`;
    write(templateKeyJsx, "export const result = Kit[`Card`](h, <div />);\n");
    const fixtures = [validJsx, templateKeyJsx];
    for (const [rule, invalid] of Object.entries(rules)) {
      const ruleDir = ruleDirs[rule] ?? dir;
      const regular = `${ruleDir}/${rule}.etsx`;
      const excluded = `${ruleDir}/${rule}.test.etsx`;
      const source = `${invalid}\nexport const view = <div />;\n`;
      write(regular, source);
      write(excluded, source);
      fixtures.push(regular, excluded);
    }
    const grit = await run("check", fixtures);
    assert.equal(grit.status, 1, grit.output);
    for (const rule of configured) {
      const ruleDir = ruleDirs[rule] ?? dir;
      const path = `${ruleDir}/${rule}.etsx`;
      const testPath = `${ruleDir}/${rule}.test.etsx`;
      assert.ok(
        diagnostics(grit.output, path).some((item) => item.includes(`${rule}]`)),
        grit.output,
      );
      assert.equal(
        diagnostics(grit.output, testPath).some((item) => item.includes(`${rule}]`)),
        !excludesTests.includes(rule),
        `${rule} test-file scope differs from root config\n${grit.output}`,
      );
    }
    assert.ok(
      diagnostics(grit.output, validJsx).every((item) => !item.includes("no-non-jsx-effect-ui]")),
      grit.output,
    );
    assert.ok(
      diagnostics(grit.output, templateKeyJsx).some((item) =>
        item.includes("no-non-jsx-effect-ui]"),
      ),
      grit.output,
    );
    assert.doesNotMatch(grit.output, leakedMirrorPath);

    const warning = `${dir}/warning.etsx`;
    write(warning, "const unused = 0;\nexport const view = <div />;\n");
    const strictWarning = await run("check", [warning]);
    assert.equal(strictWarning.status, 1, strictWarning.output);
    assert.match(strictWarning.output, unusedVariable);
    assert.match(strictWarning.output, oneWarning);
    assert.doesNotMatch(strictWarning.output, errorCount);

    const sources = `${dir}/override.etsx`;
    const tests = "apps/web/test/parity/override.etsx";
    const common =
      'import { join } from "node:path";\nexport const view = <div>{join("a", "b")}</div>;\n';
    write(sources, common);
    write(tests, common);
    const overrides = await run("check", [sources, tests]);
    assert.equal(overrides.status, 1, overrides.output);
    assert.ok(
      diagnostics(overrides.output, sources).some((item) => item.includes("noNodejsModules")),
      overrides.output,
    );
    assert.deepEqual(diagnostics(overrides.output, tests), [], overrides.output);

    const builtins = "apps/web/test/parity/builtins.etsx";
    write(
      builtins,
      'import { join } from "node:path";\nimport { basename } from "node:path";\nconst value = (): string | number => 1;\nexport const view = <div>{join(value() as string, basename("example"))}</div>;\n',
    );
    const check = await run("check", [builtins]);
    assert.equal(check.status, 1, check.output);
    assert.match(check.output, unsafeTypeAssertion);
    assert.match(check.output, organizeImports);

    const context = `${dir}/context.etsx`;
    const imported = `${dir}/local.etsx`;
    write(imported, 'export const label = "from .etsx";\n');
    write(
      context,
      'import { label } from "./local.etsx";\n\nexport const view = <div>{label}</div>;\n',
    );
    assert.equal((await run("check", [context, imported])).status, 0);
    write(
      context,
      'import { label } from "./missing.ts";\n\nexport const view = <div>{label}</div>;\n',
    );
    const unresolved = await run("check", [context]);
    assert.equal(unresolved.status, 1, unresolved.output);
    assert.match(unresolved.output, unresolvedImports);

    const format = `${dir}/round-trip.etsx`;
    const unformatted = 'export const view=<div id="demo"><span>{1 + 2}</span></div>\n';
    write(format, unformatted);
    const realPath = join(repoRoot, format);
    const checkFormat = await run("check", [format]);
    assert.equal(checkFormat.status, 1, checkFormat.output);
    assert.equal(readFileSync(realPath, "utf8"), unformatted);
    const formatOnly = await run("format", [format]);
    assert.equal(formatOnly.status, 1, formatOnly.output);
    assert.match(formatOnly.output, formatFile);
    assert.equal(readFileSync(realPath, "utf8"), unformatted);
    const formatWrite = await run("format", [format], true);
    assert.equal(formatWrite.status, 0, formatWrite.output);
    const formatted = readFileSync(realPath, "utf8");
    assert.match(formatted, formattedJsx);
    assert.equal((await run("format", [format], true)).status, 0);
    assert.equal(readFileSync(realPath, "utf8"), formatted);
    assert.equal((await run("check", [format])).status, 0);
    assert.equal((await run("format", [format])).status, 0);

    const malformed = `${dir}/malformed.etsx`;
    write(malformed, "export const view = <div>;");
    write(format, unformatted);
    const partial = await run("format", [format, malformed], true);
    assert.equal(partial.status, 1, partial.output);
    assert.match(partial.output, malformedFile);
    assert.equal(readFileSync(realPath, "utf8"), formatted);
    assert.equal(readFileSync(join(repoRoot, malformed), "utf8"), "export const view = <div>;");

    write(format.replace(etsxExtension, ".tsx"), formatted);
    await assert.rejects(run("check", [format]), siblingCollision);
    assert.deepEqual(readdirSync(tmp), []);

    const cli = async (args) => {
      const proc = Bun.spawn([process.execPath, biome, ...args], {
        cwd: repoRoot,
        stdout: "pipe",
        stderr: "pipe",
      });
      const [status, stdout, stderr] = await Promise.all([
        proc.exited,
        new Response(proc.stdout).text(),
        new Response(proc.stderr).text(),
      ]);
      return { status, stdout, stderr };
    };
    for (const [etsx, expected] of [
      [warning, strictWarning],
      [builtins, check],
    ]) {
      const tsx = etsx.replace(etsxExtension, ".tsx");
      write(tsx, readFileSync(join(repoRoot, etsx), "utf8"));
      // biome-ignore lint/performance/noAwaitInLoops: Each run uses the fixture files written above.
      const compare = await cli([
        "check",
        "--colors=off",
        "--error-on-warnings",
        "--max-diagnostics=none",
        tsx,
      ]);
      assert.equal(compare.status, expected.status);
      const normalize = (output) => output.replaceAll(tsx, etsx).replace(checkDuration, ".");
      assert.equal(normalize(compare.stdout + compare.stderr), normalize(expected.output));
    }

    const graph = (extension) => {
      const modules = {
        a: `import { b } from "./b.${extension}";\n\nexport const a = () => b();\n`,
        b: `import { a } from "./a.${extension}";\n\nexport const b = () => a();\n`,
        big: "export const count: bigint = 1n;\n",
        sum: `import { count } from "./big.${extension}";\n\nexport const total = count + 1;\n`,
      };
      return Object.entries(modules).map(([name, source]) => {
        const path = `${dir}/graph-${extension}/${name}.${extension}`;
        write(path, source);
        return path;
      });
    };
    const nativeGraph = await cli([
      "check",
      "--colors=off",
      "--error-on-warnings",
      ...graph("tsx"),
    ]);
    const mirroredGraph = await run("check", graph("etsx"));
    const graphRules = ["noImportCycles", "noUnsafePlusOperands"];
    assert.equal(nativeGraph.status, 1, nativeGraph.stdout + nativeGraph.stderr);
    assert.equal(mirroredGraph.status, 0, mirroredGraph.output);
    for (const rule of graphRules) {
      assert.ok((nativeGraph.stdout + nativeGraph.stderr).includes(rule), rule);
      assert.ok(!mirroredGraph.output.includes(rule), rule);
    }
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}, 30_000);
