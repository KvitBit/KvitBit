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

// The local-adapters package and web/mobile adapter directories are sinks: IndexedDB/AsyncStorage, locks, KeyValue, coordination and remote.
const SINKS = [
  "packages/ui-port/src/api/transport",
  "packages/local-adapters/src",
  "apps/web/src/local",
  "apps/mobile/src/local",
];
// Shell commands require the session; pages, UI, mobile features and WebMCP reach data through LocalStore.
const CHECKS = [
  {
    sources: ["apps/web/src/page", "apps/web/src/ui", "apps/web/src/webmcp"],
    sinks: [...SINKS, "apps/web/src/app/shell-commands"],
  },
  { sources: ["apps/mobile/src/features"], sinks: SINKS },
  { sources: ["packages/ui-port/src/local"], sinks: SINKS },
];

const codeExtensions = [".ts", ".tsx", ".etsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"];
const substitutions: Readonly<Record<string, ReadonlyArray<string>>> = {
  ".js": [".ts", ".tsx", ".etsx"],
  ".jsx": [".tsx"],
  ".mjs": [".mts"],
  ".cjs": [".cts"],
};
// Metro picks one platform file per build, so every variant that exists counts as imported.
const platforms = [".native", ".ios", ".android", ".web"];
// Vite loads these as data (a string, URL or parsed value); none of them runs module code.
const assetExtensions = [".css", ".json", ".svg", ".png", ".jpg", ".jpeg", ".gif", ".webp"];
const assetQuery = /(?:^|&)(?:inline|url|raw)(?:[=&]|$)/;
const WORKSPACE_SCOPE = "@kvitbit/";
// The first character is kept so a `#subpath` import is not read as an empty path.
const specifierParts = /^(.[^?#]*)(?:\?([^#]*))?/;
const directorySpecifier = /(?:\/|(?:^|\/)\.\.?)$/;
const relativeSpecifier = /^\.\.?(?:\/|$)/;
const testFile = /\.(?:test|spec)\.[^/]+$/;
const jsxFile = /\.[ej]?tsx$|\.jsx$/;
const codeGlob = `*.{${Arr.join(Arr.map(codeExtensions, Str.slice(1)), ",")}}`;

class Unresolved extends Schema.TaggedError<Unresolved, { readonly brand: unique symbol }>()(
  "Unresolved",
  {
    message: Schema.String,
  },
) {}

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
    return Arr.map(codeExtensions, (suffix) => target + suffix);
  }
  // An explicit file wins over its TypeScript substitute, as in Bun and Vite.
  const stem = Str.slice(0, -extension.length)(target);
  return [target, ...Arr.map(substitutions[extension] ?? [], (suffix) => stem + suffix)];
};

const resolvePath = (files: ReadonlySet<string>, from: string, specifier: string) => {
  const target = resolve(dirname(from), specifier);
  const indexes = Arr.map(codeExtensions, (suffix) => join(target, `index${suffix}`));
  const primary = Arr.findFirst([...fileCandidates(target, specifier), ...indexes], (path) =>
    files.has(path),
  );
  const variants =
    extname(target) === ""
      ? Arr.flatMap(platforms, (platform) =>
          Arr.map(codeExtensions, (suffix) => target + platform + suffix),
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

const isAsset = (path: string, query: string): boolean =>
  assetQuery.test(query) || assetExtensions.includes(extname(path));

const leaf = Option.some<ReadonlyArray<string>>([]);
const found = (files: ReadonlyArray<string>) =>
  files.length > 0 ? Option.some(files) : Option.none();

// Assets, third-party packages and `node:` builtins are leaves (`Some([])`). A relative or workspace
// specifier that resolves to no file is `None`, so the walk fails closed instead of skipping it.
const resolveSpecifier = (
  workspace: Workspace,
  from: string,
  raw: string,
): Option.Option<ReadonlyArray<string>> => {
  const [, specifier = raw, query = ""] = specifierParts.exec(raw) ?? [];
  if (isAsset(specifier, query)) return leaf;
  if (relativeSpecifier.test(specifier))
    return found(resolvePath(workspace.files, from, specifier));
  const name = packageName(specifier);
  const entry = workspace.packages.get(name);
  if (entry === undefined) return Str.startsWith(WORKSPACE_SCOPE)(name) ? Option.none() : leaf;
  const target = exportTarget(entry.exports, `.${Str.slice(name.length)(specifier)}`);
  if (target === undefined) return Option.none();
  if (isAsset(target, "")) return leaf;
  return found(resolvePath(workspace.files, join(entry.dir, "package.json"), target));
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
    Option.fromUndefinedOr(conditionTarget(value)).pipe(
      Option.map((to) => [key, to] as const),
      Option.toArray,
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
  readonly root: string;
  readonly workspace: Workspace;
  readonly sources: ReadonlyArray<string>;
  readonly isSink: (file: string) => boolean;
}

const importsOf = (workspace: Workspace, file: string, code: string) => {
  const resolved = Arr.map(specifiers(file, code), (s) => ({
    specifier: s,
    files: resolveSpecifier(workspace, file, s),
  }));
  const imports = Arr.flatMap(resolved, ({ files }) => Option.getOrElse(files, () => []));
  return {
    imports: Arr.sort(Arr.dedupe(imports), Order.String),
    missing: Arr.map(
      Arr.filter(resolved, ({ files }) => Option.isNone(files)),
      (r) => r.specifier,
    ),
  };
};

const discover = ({ root, workspace, sources, isSink }: Reachability) =>
  Effect.gen(function* () {
    const edges = new Map<string, ReadonlyArray<string>>();
    const unresolved: string[] = [];
    const pending = [...sources];
    for (const file of pending) {
      if (edges.has(file) || isSink(file)) continue;
      const code = yield* Effect.promise(() => Bun.file(file).text());
      const { imports, missing } = importsOf(workspace, file, code);
      edges.set(file, imports);
      unresolved.push(...Arr.map(missing, (specifier) => `${relative(root, file)}: ${specifier}`));
      pending.push(...imports);
    }
    if (unresolved.length > 0) {
      return yield* Unresolved.make({
        message: `unresolved imports:\n${Arr.join(unresolved, "\n")}`,
      });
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

// Each path names a directory or one module: `app/shell-commands` matches `app/shell-commands.etsx`.
const within = (root: string, paths: ReadonlyArray<string>) => (file: string) => {
  const stem = Str.slice(0, file.length - extname(file).length)(file);
  return Arr.some(paths, (path) => {
    const at = join(root, path);
    return file === at || stem === at || Str.startsWith(at + sep)(file);
  });
};

const sourcesIn = (workspace: Workspace, root: string, paths: ReadonlyArray<string>) =>
  Arr.sort(
    Arr.filter([...workspace.files], (file) => within(root, paths)(file) && !testFile.test(file)),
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
    root,
    workspace,
    sources: sourcesIn(workspace, root, dirs),
    isSink: within(root, sinks),
  }).pipe(
    Effect.map((chains) => render(root, chains)),
    Effect.runPromise,
  );

const nativeFile = /\.(?:native|android|ios)\.[^.]+$/;
const sqliteAdapter = "apps/mobile/src/local/sqlite.native.ts";
const sqliteDrivers = ["@effect/sql-sqlite-react-native", "@op-engineering/op-sqlite"];

const forbiddenDrivers = (file: string, code: string) =>
  file === sqliteAdapter
    ? []
    : Arr.filter(specifiers(file, code), (raw) => {
        const [, path = raw] = specifierParts.exec(raw) ?? [];
        return sqliteDrivers.includes(packageName(path));
      });

// During the driver spike even the shared runtime used by public and test sessions must
// stay independent of SQLite. Include tests and follow barrels and Metro platform variants.
const sqlitePaths = (root: string, workspace: Workspace) =>
  violations({
    root,
    workspace,
    sources: Arr.sort(
      Arr.filter(
        [...workspace.files],
        (file) =>
          within(root, ["apps/mobile/src", "apps/mobile/app"])(file) &&
          (!nativeFile.test(file) ||
            within(root, [
              "apps/mobile/src/features",
              "apps/mobile/src/runtime",
              "apps/mobile/src/testing",
            ])(file) ||
            testFile.test(file)),
      ),
      Order.String,
    ),
    isSink: (file) => file === join(root, sqliteAdapter),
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
      "{apps,packages}/*/{src,release,app,scripts,test}",
    ),
  );

const fixtureWorkspace = () => Effect.runPromise(loadWorkspace(FIXTURE, [], "."));

describe("import reachability walker (fixtures)", () => {
  test("only the native SQLite adapter may load either driver or its subpaths", () => {
    const code = `export * from "@effect/sql-sqlite-react-native/SqliteClient";
      void import("@op-engineering/op-sqlite");`;
    expect(forbiddenDrivers(sqliteAdapter, code)).toEqual([]);
    for (const file of [
      "local/sqlite.web.ts",
      "features/list.ts",
      "runtime/public.ts",
      "local/db.test.ts",
    ]) {
      expect(forbiddenDrivers(`apps/mobile/src/${file}`, code)).toEqual([
        "@effect/sql-sqlite-react-native/SqliteClient",
        "@op-engineering/op-sqlite",
      ]);
    }
  });

  test("a public PWA runner cannot load native SQLite through a barrel", async () => {
    expect(await sqlitePaths(FIXTURE, await fixtureWorkspace())).toEqual([
      "apps/mobile/src/local/index.ts -> apps/mobile/src/local/sqlite.native.ts",
      "apps/mobile/src/runtime/public.web.ts -> apps/mobile/src/local/index.ts -> apps/mobile/src/local/sqlite.native.ts",
    ]);
  });

  test("reports barrel re-exports, relative paths, dynamic and inline-type imports; skips type-only", async () => {
    const workspace = await fixtureWorkspace();
    expect(await check(FIXTURE, workspace, ["page"], ["transport"])).toEqual([
      "page/barrel.ts -> feature/index.ts -> feature/client.ts -> transport/index.ts",
      "page/dynamic.ts -> feature/client.ts -> transport/index.ts",
      "page/inline-type.ts -> transport/index.ts",
      "page/relative.ts -> transport/index.ts",
    ]);
  });

  test("fails closed on a relative import that resolves to no file", async () => {
    const workspace = await fixtureWorkspace();
    await expect(check(FIXTURE, workspace, ["unresolved"], ["transport"])).rejects.toThrow(
      "unresolved imports:\nunresolved/missing.js: ../feature/missing",
    );
  });

  test("asset imports are leaves, even the `?raw` source of a module that reaches the sink", async () => {
    const workspace = await fixtureWorkspace();
    expect(await check(FIXTURE, workspace, ["assets"], ["transport"])).toEqual([]);
    const from = join(FIXTURE, "assets/styles.ts");
    const resolved = (specifier: string) => resolveSpecifier(workspace, from, specifier);
    expect(resolved("../feature/view.css?inline").pipe(Option.getOrUndefined)).toEqual([]);
    expect(resolved("../feature/client.ts?raw").pipe(Option.getOrUndefined)).toEqual([]);
    expect(resolved("../transport?v=1#top").pipe(Option.getOrUndefined)).toEqual([
      join(FIXTURE, "transport/index.ts"),
    ]);
  });

  test("a sink can be one module; a module sharing its name prefix is not the sink", async () => {
    const workspace = await fixtureWorkspace();
    expect(await check(FIXTURE, workspace, ["sink-file"], ["sink-file/commands"])).toEqual([
      "sink-file/page.ts -> sink-file/commands.ts",
    ]);
  });
});

describe("import reachability (ADR-0014 layer 4)", () => {
  test("SQLite drivers are confined to the native adapter", async () => {
    const workspace = await realWorkspace();
    const driverImports = await Effect.runPromise(
      Effect.forEach(
        [...workspace.files],
        (file) =>
          Effect.promise(() => Bun.file(file).text()).pipe(
            Effect.map((code) => {
              if (!Str.includes("sqlite")(code)) return [];
              const path = relative(CHECKOUT, file);
              return Arr.map(forbiddenDrivers(path, code), (driver) => `${path}: ${driver}`);
            }),
          ),
        { concurrency: 32 },
      ),
    );
    expect(Arr.flatten(driverImports)).toEqual([]);
  });

  test("PWA, features and public/test runners cannot reach native SQLite", async () => {
    expect(await sqlitePaths(CHECKOUT, await realWorkspace())).toEqual([]);
  }, 30_000);

  test("workspace specifiers resolve through package exports; third-party packages are leaves", async () => {
    const workspace = await realWorkspace();
    const from = join(CHECKOUT, "apps/web/src/entry.ts");
    const resolved = (specifier: string) =>
      resolveSpecifier(workspace, from, specifier).pipe(
        Option.map(Arr.map((file) => relative(CHECKOUT, file))),
        Option.getOrUndefined,
      );
    expect(resolved("@kvitbit/ui-port/api/transport")).toEqual([
      "packages/ui-port/src/api/transport/index.ts",
    ]);
    expect(resolved("@kvitbit/ui-port/api")).toEqual(["packages/ui-port/src/api/index.ts"]);
    expect(resolved("@kvitbit/ui-port")).toEqual(["packages/ui-port/src/index.ts"]);
    expect(resolved("effect/Schema")).toEqual([]);
    expect(resolved("node:path")).toEqual([]);
    expect(resolved("./runtime/feedback/feedback-overlay.css?inline")).toEqual([]);
    expect(resolved("@kvitbit/ui-port/no-such-subpath")).toBeUndefined();
    expect(resolved("@kvitbit/no-such-package")).toBeUndefined();
    expect(resolved("./no-such-module")).toBeUndefined();
  });

  for (const { sources, sinks } of CHECKS) {
    test(`${Arr.join(sources, ", ")} reach none of ${Arr.join(sinks, ", ")}`, async () => {
      const workspace = await realWorkspace();
      expect(sourcesIn(workspace, CHECKOUT, sources).length).toBeGreaterThan(0);
      expect(await check(CHECKOUT, workspace, sources, sinks)).toEqual([]);
    });
  }
});
