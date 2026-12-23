/**
 * Browser-safety and zero-Node-API guard for `@kvitbit/domain/engines`:
 * walks transitive relative imports from `src/engines/index.ts` and verifies that:
 * - only pure domain contract / engine modules are reached (never `ports.ts`),
 * - only `effect` / `effect/*` packages are imported (never `node:*`, `bun:*`, or server packages),
 * - no Node/Bun runtime globals appear in any engine source file.
 */

import { describe, expect, test } from "bun:test";
import * as EffectArray from "effect/Array";
import * as EffectString from "effect/String";

const SRC = new URL("../src/", import.meta.url);
const relativeToSource = (file: URL) => EffectString.replace(SRC.pathname, "")(file.pathname);

const ALLOWED_PACKAGES = [/^effect(\/.*)?$/];
const FORBIDDEN_FILES = [/^ports\.ts$/, /^index\.ts$/];
const FORBIDDEN_GLOBALS = [
  /\bprocess\./,
  /\bBuffer\./,
  /\bBun\./,
  /\brequire\s*\(/,
  /\b__dirname\b/,
  /\b__filename\b/,
  /["']node:/,
  /["']bun:/,
];

/** Runtime imports only: `import type` / `export type` are erased and never reach a bundle. */
const SPECIFIER =
  /(?:import|export)\s(?!type\s)[^"']*?from\s+["']([^"']+)["']|import\s*\(\s*["']([^"']+)["']\s*\)|import\s+["']([^"']+)["']/g;

const resolveFile = async (from: URL, specifier: string) => {
  const base = new URL(specifier, from);
  if (EffectString.endsWith(".ts")(base.pathname) && (await Bun.file(base).exists())) return base;
  const extension = new URL(`${base.href}.ts`);
  if (await Bun.file(extension).exists()) return extension;
  const index = new URL(`${base.href}/index.ts`);
  if (await Bun.file(index).exists()) return index;
  throw new Error(`cannot resolve ${specifier} from ${relativeToSource(from)}`);
};

const stripComments = (source: string) =>
  EffectString.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, "")(source);

const walkGraph = async (entry: string) => {
  const files = new Map<string, string>();
  const packages = new Map<string, string>();
  const visit = async (file: URL): Promise<void> => {
    if (files.has(file.href)) return;
    const stripped = stripComments(await Bun.file(file).text());
    files.set(file.href, stripped);
    await EffectArray.reduce(
      EffectString.matchAll(SPECIFIER)(stripped),
      Promise.resolve(),
      (previous, match) =>
        previous.then(async () => {
          const specifier = match[1] ?? match[2] ?? match[3];
          if (specifier === undefined) return;
          if (EffectString.startsWith(".")(specifier)) {
            await visit(await resolveFile(file, specifier));
          } else {
            packages.set(specifier, relativeToSource(file));
          }
        }),
    );
  };
  await visit(new URL(entry, SRC));
  return {
    files: EffectArray.map([...files.entries()], ([href, source]) => ({
      path: relativeToSource(new URL(href)),
      source,
    })),
    packages,
  };
};

describe("@kvitbit/domain/engines browser safety", () => {
  const result = walkGraph("engines/index.ts");

  test("never reaches ports.ts or root index.ts", async () => {
    const { files } = await result;
    const paths = EffectArray.map(files, (f) => f.path);
    expect(paths).toContain("engines/index.ts");
    expect(paths).toContain("engines/vat.ts");
    expect(paths).toContain("engines/fx.ts");
    expect(paths).toContain("engines/transitions.ts");
    expect(paths).toContain("engines/overrides.ts");
    expect(paths).toContain("engines/expenses.ts");
    expect(paths).toContain("engines/ico.ts");
    expect(
      EffectArray.filter(paths, (p) => EffectArray.some(FORBIDDEN_FILES, (re) => re.test(p))),
    ).toEqual([]);
  });

  test("imports only effect packages (zero Node/Bun/server packages)", async () => {
    const { packages } = await result;
    const offending = EffectArray.filter(
      [...packages],
      ([pkg]) => !EffectArray.some(ALLOWED_PACKAGES, (re) => re.test(pkg)),
    );
    expect(offending).toEqual([]);
  });

  test("contains no Node or Bun runtime globals", async () => {
    const { files } = await result;
    const violations = EffectArray.flatMap(files, ({ path, source }) =>
      EffectArray.flatMap(FORBIDDEN_GLOBALS, (pattern) =>
        pattern.test(source) ? [`${path}: ${pattern}`] : [],
      ),
    );
    expect(violations).toEqual([]);
  });
});
