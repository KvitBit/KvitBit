/**
 * ADR-0014 guarding layer 4: no runtime import path from page, UI, WebMCP or LocalStore port code
 * reaches the transport subpath or the IndexedDB adapter, including paths through barrel
 * re-exports, workspace package exports and dynamic `import("...")`.
 */
import { describe, expect, test } from "bun:test";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Order from "effect/Order";
import * as Path from "effect/Path";
import * as Predicate from "effect/Predicate";
import * as Rec from "effect/Record";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import ts from "typescript";

const { dirname, extname, join, relative, resolve, sep } = Path.Path.pipe(
  Effect.provide(Path.layer),
  Effect.runSync,
);

const CHECKOUT = resolve(import.meta.dirname, "../../../..");
const FIXTURE = resolve(import.meta.dirname, "fixtures/reachability");

const SOURCES = [
  "apps/web/src/page",
  "apps/web/src/ui",
  "apps/web/src/webmcp",
  "packages/ui-port/src/local",
];
const SINKS = ["packages/ui-port/src/api/transport", "apps/web/src/local/idb"];
// ADR-0014 lists mobile features as a source, but mobile has not moved to LocalStore yet.
// Remove this exemption and add the path to SOURCES when it does; the last test fails once
// mobile features stop reaching a sink, so the exemption cannot outlive the migration.
const PENDING_MOBILE_MIGRATION = ["apps/mobile/src/features"];

const typeScriptExtensions = [".ts", ".tsx", ".etsx", ".mts", ".cts"];
const codeExtensions = [...typeScriptExtensions, ".js", ".jsx", ".mjs", ".cjs"];
const substitutions: Readonly<Record<string, ReadonlyArray<string>>> = {
  ".js": [".ts", ".tsx", ".etsx"],
  ".jsx": [".tsx"],
  ".mjs": [".mts"],
  ".cjs": [".cts"],
};
// Metro picks one platform file per build, so every variant that exists counts as imported.
const platforms = [".native", ".ios", ".android", ".web"];
const directorySpecifier = /(?:\/|(?:^|\/)\.\.?)$/;
const relativeSpecifier = /^\.\.?(?:\/|$)/;
const testFile = /\.(?:test|spec)\.[^/]+$/;
const jsxFile = /\.[ej]?tsx$|\.jsx$/;
const codeGlob = `*.{${Arr.join(Arr.map(codeExtensions, Str.slice(1)), ",")}}`;

interface Workspace {
  readonly files: ReadonlySet<string>;
  readonly packages: ReadonlyMap<string, { readonly dir: string; readonly exports: Exports }>;
}
type Exports = ReadonlyMap<string, string>;

// --- Module specifiers ---------------------------------------------------------------------------

const literalText = (node: ts.Node | undefined): string | undefined =>
  node !== undefined && ts.isStringLiteralLike(node) ? node.text : undefined;

const isLoader = (callee: ts.Expression): boolean =>
  callee.kind === ts.SyntaxKind.ImportKeyword ||
  (ts.isIdentifier(callee) && callee.text === "require");

// `import type` and `export type` are erased. With verbatimModuleSyntax an import whose
// specifiers are all inline `type` still loads the module, so it keeps its edge.
const runtimeSpecifier = (node: ts.Node): string | undefined => {
  if (ts.isImportDeclaration(node)) {
    const typeOnly = node.importClause?.phaseModifier === ts.SyntaxKind.TypeKeyword;
    return typeOnly ? undefined : literalText(node.moduleSpecifier);
  }
  if (ts.isExportDeclaration(node)) {
    return node.isTypeOnly ? undefined : literalText(node.moduleSpecifier);
  }
  if (ts.isImportEqualsDeclaration(node) && !node.isTypeOnly) {
    const reference = node.moduleReference;
    return ts.isExternalModuleReference(reference) ? literalText(reference.expression) : undefined;
  }
  if (ts.isCallExpression(node) && isLoader(node.expression)) {
    return literalText(node.arguments[0]);
  }
  return undefined;
};

const specifiers = (file: string, code: string): ReadonlyArray<string> => {
  const kind = jsxFile.test(file) ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const source = ts.createSourceFile(file, code, ts.ScriptTarget.Latest, false, kind);
  const found: string[] = [];
  const visit = (node: ts.Node): void => {
    const specifier = runtimeSpecifier(node);
    if (specifier !== undefined) found.push(specifier);
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
};

// --- Resolution ----------------------------------------------------------------------------------

const fileCandidates = (target: string, specifier: string): ReadonlyArray<string> => {
  if (directorySpecifier.test(specifier)) return [];
  const extension = extname(target);
  if (!codeExtensions.includes(extension)) {
    return Arr.map(typeScriptExtensions, (suffix) => target + suffix);
  }
  // An explicit file wins over its TypeScript substitute, as in Bun and Vite.
  const stem = Str.slice(0, -extension.length)(target);
  return [target, ...Arr.map(substitutions[extension] ?? [], (suffix) => stem + suffix)];
};

const resolvePath = (files: ReadonlySet<string>, from: string, specifier: string) => {
  const target = resolve(dirname(from), specifier);
  const indexes = Arr.map(typeScriptExtensions, (suffix) => join(target, `index${suffix}`));
  const primary = Arr.findFirst([...fileCandidates(target, specifier), ...indexes], (path) =>
    files.has(path),
  );
  const variants =
    extname(target) === ""
      ? Arr.flatMap(platforms, (platform) =>
          Arr.map(typeScriptExtensions, (suffix) => target + platform + suffix),
        )
      : [];
  return [...Option.toArray(primary), ...Arr.filter(variants, (path) => files.has(path))];
};

const packageName = (specifier: string): string => {
  const parts = Str.split("/")(specifier);
  return Arr.join(Arr.take(parts, Str.startsWith("@")(specifier) ? 2 : 1), "/");
};

const exportTarget = (exports: Exports, subpath: string): string | undefined => {
  const exact = exports.get(subpath);
  if (exact !== undefined) return exact;
  for (const [key, target] of exports) {
    const [prefix = "", suffix = ""] = Str.split("*")(key);
    const matches =
      Str.includes("*")(key) &&
      Str.startsWith(prefix)(subpath) &&
      Str.endsWith(suffix)(subpath) &&
      subpath.length >= prefix.length + suffix.length;
    if (matches) {
      const middle = Str.slice(prefix.length, subpath.length - suffix.length)(subpath);
      return Str.replace("*", middle)(target);
    }
  }
  return undefined;
};

// Packages outside the workspace (and `node:` builtins) are leaves.
const resolveSpecifier = (
  workspace: Workspace,
  from: string,
  specifier: string,
): ReadonlyArray<string> => {
  if (relativeSpecifier.test(specifier)) return resolvePath(workspace.files, from, specifier);
  const name = packageName(specifier);
  const entry = workspace.packages.get(name);
  const target = entry && exportTarget(entry.exports, `.${Str.slice(name.length)(specifier)}`);
  return entry === undefined || target === undefined
    ? []
    : resolvePath(workspace.files, join(entry.dir, "package.json"), target);
};

// --- Workspace -----------------------------------------------------------------------------------

// Every workspace manifest uses strings or one level of conditions.
const Target = Schema.Union([Schema.String, Schema.Record(Schema.String, Schema.String)]);
const Manifest = Schema.fromJsonString(
  Schema.Struct({
    name: Schema.optional(Schema.String),
    exports: Schema.optional(Schema.Union([Schema.String, Schema.Record(Schema.String, Target)])),
    main: Schema.optional(Schema.String),
  }),
);
type ExportTarget = string | { readonly [condition: string]: ExportTarget };

const conditionTarget = (target: ExportTarget): string | undefined => {
  if (Predicate.isString(target)) return target;
  for (const condition of ["bun", "import", "default"]) {
    const value = target[condition];
    if (value !== undefined) return conditionTarget(value);
  }
  return undefined;
};

const exportsMap = (exports: ExportTarget | undefined, main: string | undefined): Exports => {
  const subpaths =
    exports === undefined || Predicate.isString(exports)
      ? []
      : Arr.filter(Rec.toEntries(exports), ([key]) => Str.startsWith(".")(key));
  const root = exports === undefined ? main : conditionTarget(exports);
  const entries = Arr.flatMap(subpaths, ([key, value]) =>
    Option.toArray(
      Option.map(Option.fromUndefinedOr(conditionTarget(value)), (to) => [key, to] as const),
    ),
  );
  return new Map(root === undefined || subpaths.length > 0 ? entries : [[".", root]]);
};

const scan = (root: string, patterns: ReadonlyArray<string>): ReadonlyArray<string> =>
  Arr.flatMap(patterns, (pattern) => [
    ...new Bun.Glob(pattern).scanSync({ cwd: root, absolute: true, dot: true }),
  ]);

const loadWorkspace = (root: string, manifests: ReadonlyArray<string>, codeDirs: string) =>
  Effect.forEach(
    manifests,
    (manifest) =>
      Effect.promise(() => Bun.file(manifest).text()).pipe(
        Effect.flatMap(Schema.decodeUnknownEffect(Manifest)),
        Effect.orDie,
        Effect.map(({ name, exports, main }) => {
          const value = { dir: dirname(manifest), exports: exportsMap(exports, main) };
          return Option.map(Option.fromUndefinedOr(name), (key) => [key, value] as const);
        }),
      ),
    { concurrency: "unbounded" },
  ).pipe(
    Effect.map(
      (entries): Workspace => ({
        files: new Set(scan(root, [`${codeDirs}/**/${codeGlob}`, `{apps,packages}/*/${codeGlob}`])),
        packages: new Map(Arr.getSomes(entries)),
      }),
    ),
  );

// --- Reachability --------------------------------------------------------------------------------

interface Reachability {
  readonly workspace: Workspace;
  readonly sources: ReadonlyArray<string>;
  readonly isSink: (file: string) => boolean;
}

const importsOf = (workspace: Workspace, file: string, code: string): ReadonlyArray<string> =>
  Arr.sort(
    Arr.dedupe(Arr.flatMap(specifiers(file, code), (s) => resolveSpecifier(workspace, file, s))),
    Order.String,
  );

const discover = ({ workspace, sources, isSink }: Reachability) =>
  Effect.gen(function* () {
    const edges = new Map<string, ReadonlyArray<string>>();
    const pending = [...sources];
    for (const file of pending) {
      if (edges.has(file) || isSink(file)) continue;
      const code = yield* Effect.promise(() => Bun.file(file).text());
      const imports = importsOf(workspace, file, code);
      edges.set(file, imports);
      pending.push(...imports);
    }
    return edges;
  });

// Breadth-first from the sinks over reversed edges: each module's next hop on a shortest path.
const nextHops = (
  edges: ReadonlyMap<string, ReadonlyArray<string>>,
  isSink: (f: string) => boolean,
) => {
  const importers = new Map<string, string[]>();
  for (const [from, imports] of edges) {
    for (const to of imports) importers.set(to, [...(importers.get(to) ?? []), from]);
  }
  const next = new Map<string, string>();
  const frontier = Arr.sort(Arr.filter([...importers.keys()], isSink), Order.String);
  for (const module of frontier) {
    for (const importer of importers.get(module) ?? []) {
      if (next.has(importer) || isSink(importer)) continue;
      next.set(importer, module);
      frontier.push(importer);
    }
  }
  return next;
};

const chainFrom = (next: ReadonlyMap<string, string>, source: string): ReadonlyArray<string> => {
  const chain = [source];
  for (let at = next.get(source); at !== undefined; at = next.get(at)) chain.push(at);
  return chain;
};

/** Every source with a runtime import path to a sink, with one shortest chain each. */
const violations = (reachability: Reachability) =>
  discover(reachability).pipe(
    Effect.map((edges) => {
      const next = nextHops(edges, reachability.isSink);
      return Arr.map(
        Arr.filter(reachability.sources, (source) => next.has(source)),
        (source) => chainFrom(next, source),
      );
    }),
  );

const under = (root: string, dirs: ReadonlyArray<string>) => (file: string) =>
  Arr.some(dirs, (dir) => Str.startsWith(join(root, dir) + sep)(file));

const sourcesIn = (workspace: Workspace, root: string, dirs: ReadonlyArray<string>) =>
  Arr.sort(
    Arr.filter([...workspace.files], (file) => under(root, dirs)(file) && !testFile.test(file)),
    Order.String,
  );

const render = (root: string, chains: ReadonlyArray<ReadonlyArray<string>>) =>
  Arr.map(chains, (chain) =>
    Arr.join(
      Arr.map(chain, (file) => relative(root, file)),
      " -> ",
    ),
  );

const check = (
  root: string,
  workspace: Workspace,
  dirs: ReadonlyArray<string>,
  sinks: ReadonlyArray<string>,
) =>
  violations({
    workspace,
    sources: sourcesIn(workspace, root, dirs),
    isSink: under(root, sinks),
  }).pipe(
    Effect.map((chains) => render(root, chains)),
    Effect.runPromise,
  );

// --- Tests ---------------------------------------------------------------------------------------

const realWorkspace = () =>
  Effect.runPromise(
    loadWorkspace(
      CHECKOUT,
      scan(CHECKOUT, ["{apps,packages}/*/package.json"]),
      "{apps,packages}/*/{src,release}",
    ),
  );

describe("import reachability walker (fixtures)", () => {
  test("reports barrel re-exports, relative paths, dynamic and inline-type imports; skips type-only", async () => {
    const workspace = await Effect.runPromise(loadWorkspace(FIXTURE, [], "."));
    expect(await check(FIXTURE, workspace, ["page"], ["transport"])).toEqual([
      "page/barrel.ts -> feature/index.ts -> feature/client.ts -> transport/index.ts",
      "page/dynamic.ts -> feature/client.ts -> transport/index.ts",
      "page/inline-type.ts -> transport/index.ts",
      "page/relative.ts -> transport/index.ts",
    ]);
  });
});

describe("import reachability (ADR-0014 layer 4)", () => {
  test("workspace specifiers resolve through package exports; third-party packages are leaves", async () => {
    const workspace = await realWorkspace();
    const from = join(CHECKOUT, "apps/web/src/entry.ts");
    const resolved = (specifier: string) =>
      Arr.map(resolveSpecifier(workspace, from, specifier), (file) => relative(CHECKOUT, file));
    expect(resolved("@kvitbit/ui-port/api/transport")).toEqual([
      "packages/ui-port/src/api/transport/index.ts",
    ]);
    expect(resolved("@kvitbit/ui-port/api")).toEqual(["packages/ui-port/src/api/index.ts"]);
    expect(resolved("@kvitbit/ui-port")).toEqual(["packages/ui-port/src/index.ts"]);
    expect(resolved("effect/Schema")).toEqual([]);
  });

  test("page, UI, WebMCP and LocalStore port code reach neither the transport nor IndexedDB", async () => {
    const workspace = await realWorkspace();
    expect(sourcesIn(workspace, CHECKOUT, SOURCES).length).toBeGreaterThan(0);
    expect(await check(CHECKOUT, workspace, SOURCES, SINKS)).toEqual([]);
  });

  test("the pending mobile migration exemption is still needed", async () => {
    const workspace = await realWorkspace();
    expect(await check(CHECKOUT, workspace, PENDING_MOBILE_MIGRATION, SINKS)).not.toEqual([]);
  });
});
