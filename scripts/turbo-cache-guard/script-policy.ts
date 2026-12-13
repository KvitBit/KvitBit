import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as EffectRecord from "effect/Record";
import * as Str from "effect/String";
import { hasBypassFlag } from "../turbo-run/config";

export interface ScriptPolicyIssue {
  readonly scope: "script-cache-policy";
  readonly message: string;
}

const CHECK_SCRIPT_NAME_PATTERN =
  /^(test|lint|typecheck|build|coverage|verify|check|crapload|knip|e2e|mutants|format:check)(:|$)/;

const TOOL_PREFIX = /^\s*(?:\w+=\S+\s+)*(?:bunx?\s+(?:(?:--bun|--cwd(?:=|\s+)\S+|run|x)\s+)*)?/;
const CHECK_TOOL =
  /^(?:mutant-cafe|biome\s+(?:check|ci)|(?:effect-tsgo\s+)?tsc|turbo\s+run|(?:\.\.?\/)*scripts\/turbo-run\.ts)(?=\s|$)/;
const BUN_TEST = /^\s*(?:\w+=\S+\s+)*bun\s+test(?:\s|$)/;
const WORDS = /\s+/;
const BUN_SCRIPT_TARGET_PATTERN = /^\s*bun\s+((?:\.\.?\/)*scripts\/[^\s]+\.ts)(?=\s|$)/;
const BUN_RUN_SUBSCRIPT_PATTERN = /\bbun\s+run\s+(?:--[^\s]+\s+)*([a-zA-Z0-9:_-]+)/g;

const SEGMENT = /\s*(?:&&|\|\||[;|&\n])\s*/;
const LEAF = /^bun\s+run\s+([\w:-]+)(?:\s|$)/;
const RUNNER_IMPORT = /from\s+["'](?:\.\.?\/)+turbo-run\/runner["']/;
const RUNNER_CALL = /\brunTurbo\s*\(/;

const isTurboBackedCommand = Effect.fn("CacheGuard.isTurboBackedCommand")(function* (
  rootAbs: string,
  packageDirAbs: string,
  command: string,
) {
  if (hasBypassFlag(Str.split(WORDS)(command))) return false;
  const scriptMatch = BUN_SCRIPT_TARGET_PATTERN.exec(command);
  if (scriptMatch?.[1] === undefined) return false;

  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const scriptPath = path.resolve(packageDirAbs, scriptMatch[1]);
  if (scriptPath === path.resolve(rootAbs, "scripts/turbo-run.ts")) return true;
  if (Str.startsWith("..")(path.relative(rootAbs, scriptPath))) return false;
  const exists = yield* fs.exists(scriptPath);
  if (!exists) return false;
  const source = yield* fs.readFileString(scriptPath).pipe(Effect.orElseSucceed(() => ""));
  return RUNNER_IMPORT.test(source) && RUNNER_CALL.test(source);
});

const collectHelperSubScripts = (
  scripts: Readonly<Record<string, string>>,
  turboWiredNames: ReadonlySet<string>,
): ReadonlySet<string> => {
  const helpers = new Set<string>();
  for (const [name, command] of EffectRecord.toEntries(scripts)) {
    if (!turboWiredNames.has(name)) continue;
    for (const match of Str.matchAll(BUN_RUN_SUBSCRIPT_PATTERN)(command)) {
      const target = match[1];
      if (target !== undefined && target !== name && scripts[target] !== undefined) {
        helpers.add(target);
      }
    }
  }
  return helpers;
};

interface TaskConfig {
  readonly cache?: boolean;
}
type Tasks = Readonly<Record<string, TaskConfig>>;

interface PackageTasks {
  readonly isRoot: boolean;
  readonly rootTasks: Tasks;
  readonly workspaceName?: string | undefined;
  readonly workspaceTasks?: Tasks;
}

const taskFor = (pkg: PackageTasks, name: string): TaskConfig | undefined => {
  if (pkg.isRoot) return pkg.rootTasks[`//#${name}`];
  const local = pkg.workspaceTasks?.[name];
  const root = pkg.rootTasks[`${pkg.workspaceName}#${name}`] ?? pkg.rootTasks[name];
  return local === undefined ? root : { ...root, ...local };
};

const collectWiredTasks = (params: PackageTasks, scripts: Readonly<Record<string, string>>) => {
  const turboWiredNames = new Set<string>();

  const uncached = new Set<string>();
  for (const name of EffectRecord.keys(scripts)) {
    const task = taskFor(params, name);
    if (task === undefined) continue;
    turboWiredNames.add(name);
    if (task.cache === false) uncached.add(name);
  }

  return { turboWiredNames, uncached };
};

const isCheck = (name: string, segments: readonly string[]) =>
  CHECK_SCRIPT_NAME_PATTERN.test(name) ||
  Arr.some(
    segments,
    (part) => BUN_TEST.test(part) || CHECK_TOOL.test(Str.replace(TOOL_PREFIX, "")(part)),
  );

export const checkPackageScriptCachePolicy = Effect.fn("CacheGuard.checkPackageScriptCachePolicy")(
  function* (
    params: PackageTasks & {
      readonly rootAbs: string;
      readonly packageDirAbs: string;
      readonly location: string;
      readonly scripts: Readonly<Record<string, string>>;
    },
  ) {
    const issues: Array<ScriptPolicyIssue> = [];
    const { turboWiredNames, uncached } = collectWiredTasks(params, params.scripts);
    const helperSubScripts = collectHelperSubScripts(params.scripts, turboWiredNames);

    for (const [name, command] of EffectRecord.toEntries(params.scripts)) {
      if (Str.endsWith(":cached")(name)) {
        issues.push({
          scope: "script-cache-policy",
          message: `${params.location} script "${name}": ":cached" suffix is disallowed; make the default script Turbo-backed and use ":uncached" for explicit opt-out`,
        });
        continue;
      }

      const segments = Str.split(SEGMENT)(command);
      if (!isCheck(name, segments)) continue;
      if (Str.endsWith(":uncached")(name)) continue;
      if (turboWiredNames.has(name)) continue;
      if (helperSubScripts.has(name)) continue;

      const turboBacked = yield* Effect.forEach(
        segments,
        (segment, index) => {
          const target = LEAF.exec(segment)?.[1];
          if (
            index > 0 &&
            target !== undefined &&
            (uncached.has(target) || Str.endsWith(":uncached")(target))
          )
            return Effect.succeed(true);
          return isTurboBackedCommand(params.rootAbs, params.packageDirAbs, segment);
        },
        { concurrency: 1 },
      );
      if (Arr.every(turboBacked, (value) => value)) continue;

      issues.push({
        scope: "script-cache-policy",
        message: `${params.location} script "${name}" bypasses Turbo; wire it into turbo.json, route it through Turbo, or suffix it with ":uncached"`,
      });
    }

    return issues;
  },
);
