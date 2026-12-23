/**
 * Exhaustive static closure proof for the mobile OTA backend-compatibility gate
 * (`scripts/release/backend-relevant-diff.sh`).
 *
 * Proves five invariants over the real repository import graph and the real shell scripts:
 * 1. Backend import closure: every file transitively reachable from `apps/server/src/**`
 *    (runtime + type imports, barrel re-exports, workspace exports, dynamic imports) is
 *    matched by `backend-relevant-diff.sh`.
 * 2. Database & workspace root closure: every migration/schema file under `packages/db/drizzle/**`
 *    and root build/dependency config is matched by `backend-relevant-diff.sh`.
 * 3. Shared mobile-server surface: every file reachable from both `apps/mobile/{src,app}` and
 *    `apps/server/src` is matched by `backend-relevant-diff.sh`, and `apps/server/src` reaches
 *    zero files under `apps/mobile/**` or `apps/web/**`.
 * 4. No liveness deadlock: every file matched by `backend-relevant-diff.sh` is also matched by
 *    `deploy-relevant-diff.sh`, so a deferred mobile OTA can never wait on a commit that
 *    `deploy.yml` considers non-deploy-relevant.
 * 5. Non-blocking tightness: pure mobile/PWA, web, client `ui-port`, and CLI paths are NOT
 *    matched by `backend-relevant-diff.sh`.
 */
import { describe, expect, test } from "bun:test";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Predicate from "effect/Predicate";
import * as ChildProcess from "effect/process/ChildProcess";
import * as Rec from "effect/Record";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import ts from "typescript";
import { runReleaseProcess } from "./release-process.testkit";

const { dirname, extname, join, relative, resolve, sep } = Path.Path.pipe(
  Effect.provide(Path.layer),
  Effect.runSync,
);

const REPO = resolve(import.meta.dirname, "../../..");

const CODE_EXTENSIONS = [".ts", ".tsx", ".etsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"];
const SUBSTITUTIONS: Readonly<Record<string, ReadonlyArray<string>>> = {
  ".js": [".ts", ".tsx", ".etsx"],
  ".jsx": [".tsx"],
  ".mjs": [".mts"],
  ".cjs": [".cts"],
};
const PLATFORMS = [".native", ".ios", ".android", ".web"];
const ASSET_EXTENSIONS = [".css", ".json", ".svg", ".png", ".jpg", ".jpeg", ".gif", ".webp"];
const ASSET_QUERY = /(?:^|&)(?:inline|url|raw)(?:[=&]|$)/;
const WORKSPACE_SCOPE = "@kvitbit/";
const SPECIFIER_PARTS = /^(.[^?#]*)(?:\?([^#]*))?/;
const DIRECTORY_SPECIFIER = /(?:\/|(?:^|\/)\.\.?)$/;
const RELATIVE_SPECIFIER = /^\.\.?(?:\/|$)/;
const TEST_FILE = /\.(?:test|spec)\.[^/]+$/;
const TEST_DIR = /(?:^|\/)(?:test|testing)\//;
const JSX_FILE = /\.[ej]?tsx$|\.jsx$/;
const CODE_GLOB = `*.{${Arr.join(Arr.map(CODE_EXTENSIONS, Str.slice(1)), ",")}}`;

interface WorkspaceGraph {
  readonly files: ReadonlySet<string>;
  readonly packages: ReadonlyMap<
    string,
    { readonly dir: string; readonly exports: ReadonlyMap<string, string> }
  >;
}

const toPosix = (p: string): string => (sep === "/" ? p : Str.replaceAll(sep, "/")(p));

const literalText = (node: ts.Node | undefined): string | undefined =>
  node !== undefined && ts.isStringLiteralLike(node) ? node.text : undefined;

const isLoader = (callee: ts.Expression): boolean =>
  callee.kind === ts.SyntaxKind.ImportKeyword ||
  (ts.isIdentifier(callee) && callee.text === "require");

// Include both runtime AND type-only imports so schema/type changes in shared packages
// are part of the backend closure too.
const importSpecifier = (node: ts.Node): string | undefined => {
  if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
    return literalText(node.moduleSpecifier);
  }
  if (ts.isImportEqualsDeclaration(node)) {
    const reference = node.moduleReference;
    return ts.isExternalModuleReference(reference) ? literalText(reference.expression) : undefined;
  }
  if (ts.isCallExpression(node) && isLoader(node.expression)) {
    return literalText(node.arguments[0]);
  }
  return undefined;
};

const extractSpecifiers = (file: string, code: string): ReadonlyArray<string> => {
  const kind = JSX_FILE.test(file) ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const source = ts.createSourceFile(file, code, ts.ScriptTarget.Latest, false, kind);
  const found: string[] = [];
  const visit = (node: ts.Node): void => {
    const spec = importSpecifier(node);
    if (spec !== undefined) found.push(spec);
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
};

const ExportTarget = Schema.Union([
  Schema.String,
  Schema.Struct({
    bun: Schema.optional(Schema.String),
    import: Schema.optional(Schema.String),
    default: Schema.optional(Schema.String),
  }),
]);

const PackageJsonSchema = Schema.Struct({
  name: Schema.String,
  exports: Schema.optional(Schema.Record(Schema.String, ExportTarget)),
});

type PackageJsonExports = typeof PackageJsonSchema.Type.exports;

const parseExports = (raw: PackageJsonExports): ReadonlyMap<string, string> => {
  const map = new Map<string, string>();
  if (raw === undefined) return map;
  for (const [key, value] of Rec.toEntries(raw)) {
    if (Predicate.isString(value)) {
      map.set(key, value);
    } else {
      const target = value.bun ?? value.import ?? value.default;
      if (target !== undefined) map.set(key, target);
    }
  }
  return map;
};

const loadWorkspace = async (): Promise<WorkspaceGraph> => {
  const files = new Set<string>();
  for (const root of ["apps", "packages"]) {
    const glob = new Bun.Glob(`${root}/**/*`);
    for (const match of glob.scanSync({ cwd: REPO, onlyFiles: true })) {
      const normalized = toPosix(match);
      if (!(Str.includes("node_modules/")(normalized) || Str.includes("/dist/")(normalized))) {
        files.add(normalized);
      }
    }
  }
  const packages = new Map<
    string,
    { readonly dir: string; readonly exports: ReadonlyMap<string, string> }
  >();
  const pkgGlob = new Bun.Glob("packages/*/package.json");
  const pkgMatches = Array.from(pkgGlob.scanSync({ cwd: REPO, onlyFiles: true }));
  const pkgContents = await Promise.all(
    Arr.map(pkgMatches, async (match) => ({
      match,
      raw: await Bun.file(join(REPO, match)).text(),
    })),
  );
  const decodePkg = Schema.decodeUnknownOption(Schema.fromJsonString(PackageJsonSchema));
  for (const { match, raw } of pkgContents) {
    const parsed = decodePkg(raw);
    if (Option.isNone(parsed)) continue;
    packages.set(parsed.value.name, {
      dir: toPosix(dirname(match)),
      exports: parseExports(parsed.value.exports),
    });
  }
  return { files, packages };
};

const fileCandidates = (target: string, spec: string): ReadonlyArray<string> => {
  if (DIRECTORY_SPECIFIER.test(spec)) return [];
  const ext = extname(target);
  if (!CODE_EXTENSIONS.includes(ext)) {
    return Arr.map(CODE_EXTENSIONS, (suffix) => target + suffix);
  }
  const stem = Str.slice(0, target.length - ext.length)(target);
  return [target, ...Arr.map(SUBSTITUTIONS[ext] ?? [], (suffix) => stem + suffix)];
};

const platformVariants = (candidate: string): ReadonlyArray<string> => {
  const ext = extname(candidate);
  const stem = Str.slice(0, candidate.length - ext.length)(candidate);
  return [candidate, ...Arr.map(PLATFORMS, (p) => `${stem}${p}${ext}`)];
};

const resolveRelative = (ws: WorkspaceGraph, from: string, spec: string): ReadonlyArray<string> => {
  const match = SPECIFIER_PARTS.exec(spec);
  if (match === null) return [];
  const rawPath = match[1] ?? "";
  const query = match[2] ?? "";
  if (ASSET_QUERY.test(query)) return [];
  const target = toPosix(relative(REPO, resolve(REPO, dirname(from), rawPath)));
  if (ASSET_EXTENSIONS.includes(extname(target))) return ws.files.has(target) ? [target] : [];
  const direct = Arr.filter(Arr.flatMap(fileCandidates(target, rawPath), platformVariants), (c) =>
    ws.files.has(c),
  );
  if (direct.length > 0) return direct;
  const indexFiles = Arr.filter(
    Arr.flatMap(
      Arr.map(CODE_EXTENSIONS, (ext) => `${target}/index${ext}`),
      platformVariants,
    ),
    (c) => ws.files.has(c),
  );
  if (indexFiles.length > 0) return indexFiles;
  throw new Error(`Unresolved relative import "${spec}" from ${from} (target: ${target})`);
};

const resolveWorkspace = (
  ws: WorkspaceGraph,
  from: string,
  spec: string,
): ReadonlyArray<string> => {
  const parts = Str.split("/")(spec);
  const pkgName = `${parts[0]}/${parts[1]}`;
  const pkg = ws.packages.get(pkgName);
  if (pkg === undefined) {
    throw new Error(`Unresolved workspace package "${pkgName}" imported from ${from}`);
  }
  const subpath = parts.length > 2 ? `./${Arr.join(Arr.drop(parts, 2), "/")}` : ".";
  const mapped = pkg.exports.get(subpath);
  if (mapped !== undefined) {
    const resolved = toPosix(relative(REPO, resolve(REPO, pkg.dir, mapped)));
    if (ws.files.has(resolved)) return [resolved];
    throw new Error(`Broken package export "${spec}" -> "${resolved}" from ${from}`);
  }
  for (const [pattern, targetPattern] of pkg.exports) {
    if (!Str.includes("*")(pattern)) continue;
    const [prefix, suffix] = Str.split("*")(pattern);
    if (
      prefix !== undefined &&
      suffix !== undefined &&
      Str.startsWith(prefix)(subpath) &&
      Str.endsWith(suffix)(subpath)
    ) {
      const middle = Str.slice(prefix.length, subpath.length - suffix.length)(subpath);
      const replaced = Str.replace("*", middle)(targetPattern);
      const resolved = toPosix(relative(REPO, resolve(REPO, pkg.dir, replaced)));
      if (ws.files.has(resolved)) return [resolved];
    }
  }
  throw new Error(`Unresolved workspace export "${spec}" (${subpath}) from ${from}`);
};

const computeClosure = async (
  ws: WorkspaceGraph,
  roots: ReadonlyArray<string>,
): Promise<ReadonlySet<string>> => {
  const visited = new Set<string>();
  let frontier: ReadonlyArray<string> = roots;
  while (frontier.length > 0) {
    const batch = Arr.filter(Arr.dedupe(frontier), (file) => !visited.has(file));
    for (const file of batch) visited.add(file);
    const codeFiles = Arr.filter(batch, (file) => CODE_EXTENSIONS.includes(extname(file)));
    const loaded = await Promise.all(
      Arr.map(codeFiles, async (file) => ({
        file,
        code: await Bun.file(join(REPO, file)).text(),
      })),
    );
    const nextWave: string[] = [];
    for (const { file, code } of loaded) {
      for (const spec of extractSpecifiers(file, code)) {
        let targets: ReadonlyArray<string> = [];
        if (RELATIVE_SPECIFIER.test(spec)) {
          targets = resolveRelative(ws, file, spec);
        } else if (Str.startsWith(WORKSPACE_SCOPE)(spec)) {
          targets = resolveWorkspace(ws, file, spec);
        }
        for (const next of targets) {
          if (!visited.has(next)) nextWave.push(next);
        }
      }
    }
    frontier = nextWave;
  }
  return visited;
};

const scanSourceFiles = (dir: string): ReadonlyArray<string> => {
  const glob = new Bun.Glob(`${dir}/**/${CODE_GLOB}`);
  const out: string[] = [];
  for (const match of glob.scanSync({ cwd: REPO, onlyFiles: true })) {
    const p = toPosix(match);
    if (!(TEST_FILE.test(p) || TEST_DIR.test(p))) out.push(p);
  }
  return out;
};

/**
 * Evaluates real diff-filter scripts (`backend-relevant-diff.sh`, `deploy-relevant-diff.sh`)
 * against a set of candidate repository-relative paths in one isolated temp git repo.
 */
const runDiffScripts = async (
  scriptRelPaths: ReadonlyArray<string>,
  paths: ReadonlyArray<string>,
): Promise<ReadonlyArray<ReadonlySet<string>>> => {
  const uniquePaths = Arr.dedupe(paths);
  const pathList = `${Arr.join(uniquePaths, "\n")}\n`;
  const scriptList = `${Arr.join(
    Arr.map(scriptRelPaths, (rel) => join(REPO, rel)),
    "\n",
  )}\n`;
  const result = await runReleaseProcess(
    ChildProcess.make(
      "bash",
      [
        "-c",
        `
          set -euo pipefail
          dir=$(mktemp -d)
          trap 'rm -rf "$dir"' EXIT
          cd "$dir"
          git init -q
          git config user.name Closure
          git config user.email closure@example.com
          git commit --quiet --allow-empty -m base
          base=$(git rev-parse HEAD)
          bun -e '
            const lines = (process.env.PATH_LIST ?? "").split("\\n").filter(Boolean);
            await Promise.all(lines.map((rel) => Bun.write(rel, "x\\n")));
          '
          git add .
          git commit --quiet -m candidates
          head=$(git rev-parse HEAD)
          while IFS= read -r script; do
            [[ -z "$script" ]] && continue
            bash "$script" "$base" "$head"
            printf '__SEP__\n'
          done <<< "$SCRIPT_LIST"
        `,
      ],
      {
        env: { PATH_LIST: pathList, SCRIPT_LIST: scriptList },
        extendEnv: true,
      },
    ),
  );
  if (result.exitCode !== 0) {
    throw new Error(`Diff script failed (${result.exitCode}): ${result.stderr}`);
  }
  const sections = Str.split("__SEP__")(result.stdout.toString());
  return Arr.map(Arr.take(sections, scriptRelPaths.length), (section) => {
    const lines = Arr.filter(Str.split("\n")(Str.trim(section)), (line) => line !== "");
    return new Set(lines);
  });
};

describe("mobile OTA backend-relevant closure proof", () => {
  test("every file reachable from apps/server/src, migrations, and shared mobile-server code is matched by backend-relevant-diff.sh and deploy-relevant-diff.sh", async () => {
    const ws = await loadWorkspace();
    const serverRoots = scanSourceFiles("apps/server/src");
    expect(serverRoots.length).toBeGreaterThan(0);

    const serverClosure = await computeClosure(ws, serverRoots);
    const productionServerClosure = Arr.filter(
      [...serverClosure],
      (p) => !(TEST_FILE.test(p) || TEST_DIR.test(p)),
    );

    // Every non-test migration/schema file under packages/db/drizzle/**
    const migrationFiles: string[] = [];
    const migrationGlob = new Bun.Glob("packages/db/drizzle/**/*");
    for (const match of migrationGlob.scanSync({ cwd: REPO, onlyFiles: true })) {
      const p = toPosix(match);
      if (!(TEST_FILE.test(p) || TEST_DIR.test(p))) migrationFiles.push(p);
    }
    expect(migrationFiles.length).toBeGreaterThan(0);

    const patchFiles: string[] = [];
    const patchGlob = new Bun.Glob("patches/**/*");
    for (const match of patchGlob.scanSync({ cwd: REPO, onlyFiles: true })) {
      patchFiles.push(toPosix(match));
    }

    const rootBuildFiles = [
      "Dockerfile",
      "docker/entrypoint.sh",
      "scripts/release/record-production-backend.sh",
      "package.json",
      "bun.lock",
      "tsconfig.base.json",
      "tsconfig.effect.json",
      ...patchFiles,
    ];
    const mustMatch = [...productionServerClosure, ...migrationFiles, ...rootBuildFiles];

    const [backendMatched = new Set<string>(), deployMatched = new Set<string>()] =
      await runDiffScripts(
        ["scripts/release/backend-relevant-diff.sh", "scripts/release/deploy-relevant-diff.sh"],
        mustMatch,
      );

    // Theorem 1 & 2: 100% of server closure + migrations + root config are matched by backend-relevant-diff.sh
    const missingFromBackend = Arr.filter(mustMatch, (p) => !backendMatched.has(p));
    expect(missingFromBackend).toEqual([]);

    // Theorem 4: no liveness deadlock — every backend-matched file is also deploy-relevant
    const missingFromDeploy = Arr.filter([...backendMatched], (p) => !deployMatched.has(p));
    expect(missingFromDeploy).toEqual([]);

    // Theorem 3: server closure never reaches apps/mobile/** or apps/web/**, and the entire
    // shared mobile-server surface is covered by backend-relevant-diff.sh.
    const leakedIntoClientApps = Arr.filter(
      [...serverClosure],
      (p) => Str.startsWith("apps/mobile/")(p) || Str.startsWith("apps/web/")(p),
    );
    expect(leakedIntoClientApps).toEqual([]);

    const mobileRoots = [
      ...scanSourceFiles("apps/mobile/src"),
      ...scanSourceFiles("apps/mobile/app"),
    ];
    expect(mobileRoots.length).toBeGreaterThan(0);
    const mobileClosure = await computeClosure(ws, mobileRoots);
    const sharedSurface = Arr.filter(
      [...mobileClosure],
      (p) => serverClosure.has(p) && !TEST_FILE.test(p) && !TEST_DIR.test(p),
    );
    expect(sharedSurface.length).toBeGreaterThan(0);
    const unguardedShared = Arr.filter(sharedSurface, (p) => !backendMatched.has(p));
    expect(unguardedShared).toEqual([]);
  }, 30_000);

  test("non-blocking tightness: pure mobile, web, client ui-port, and CLI paths do not defer mobile OTAs", async () => {
    const clientOnlyPaths = [
      "apps/mobile/src/ui/skeleton.tsx",
      "apps/mobile/src/features/documents/editor-screen.tsx",
      "apps/mobile/app/w/[ws]/_layout.tsx",
      "apps/web/src/page/app/dashboard.etsx",
      "packages/ui-port/src/local/store.ts",
      "packages/ui-port/src/format/money.ts",
      "packages/ui-port/src/theme/tokens.ts",
      "packages/ui-port/src/api/remote.ts",
      "packages/ui-port/src/commands/index.ts",
      "packages/cli/src/index.ts",
      "infra/alchemy/alchemy.run.ts",
    ];
    const [matched = new Set<string>()] = await runDiffScripts(
      ["scripts/release/backend-relevant-diff.sh"],
      clientOnlyPaths,
    );
    expect([...matched]).toEqual([]);

    // Verify backend-only sentinel paths DO trigger the gate
    const backendSentinels = [
      "apps/server/src/main.ts",
      "packages/api-contract/src/index.ts",
      "packages/domain/src/vocabulary.ts",
      "packages/core/src/modules/documents/compose.ts",
      "packages/db/src/schema/documents.ts",
      "packages/adapters/src/auth/better-auth.ts",
      "packages/brand/src/index.ts",
      "packages/ui-port/src/view-models/routes.ts",
      "packages/ui-port/src/i18n/translate.ts",
    ];
    const [sentinelMatched = new Set<string>()] = await runDiffScripts(
      ["scripts/release/backend-relevant-diff.sh"],
      backendSentinels,
    );
    expect(Arr.filter(backendSentinels, (p) => !sentinelMatched.has(p))).toEqual([]);
  });
});
