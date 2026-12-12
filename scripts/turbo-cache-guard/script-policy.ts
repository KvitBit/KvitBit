import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as EffectRecord from "effect/Record";
import * as Str from "effect/String";

export interface ScriptPolicyIssue {
  readonly scope: "script-cache-policy";
  readonly message: string;
}

const CHECK_SCRIPT_NAME_PATTERN =
  /^(test|lint|typecheck|build|coverage|verify|check|crapload|knip|e2e|format:check)(:|$)/;

const TURBO_COMMAND_PATTERN = /^\s*(bunx\s+)?turbo\s+run\b/;
const TURBO_RUNNER_PATTERN = /^\s*bun\s+scripts\/turbo-run\.ts\b/;
const BUN_SCRIPT_TARGET_PATTERN = /^\s*bun\s+(scripts\/[^\s]+\.ts)\b/;
const BUN_RUN_SUBSCRIPT_PATTERN = /\bbun\s+run\s+(?:--[^\s]+\s+)*([a-zA-Z0-9:_-]+)/g;

const SEGMENT = /\s*(?:&&|\|\||[;|&\n])\s*/;
const LEAF = /^bun\s+run\s+([\w:-]+)(?:\s|$)/;
const RUNNER_IMPORT = /from\s+["'](?:\.\.?\/)+turbo-run\/runner["']/;
const RUNNER_CALL = /\brunTurbo\s*\(/;

const isTurboBackedCommand = Effect.fn("CacheGuard.isTurboBackedCommand")(function* (
  packageDirAbs: string,
  command: string,
) {
  if (TURBO_COMMAND_PATTERN.test(command) || TURBO_RUNNER_PATTERN.test(command)) {
    return true;
  }
  const scriptMatch = BUN_SCRIPT_TARGET_PATTERN.exec(command);
  if (scriptMatch?.[1] === undefined) return false;

  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const scriptPath = path.join(packageDirAbs, scriptMatch[1]);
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

export const checkPackageScriptCachePolicy = Effect.fn("CacheGuard.checkPackageScriptCachePolicy")(
  function* (params: {
    readonly packageDirAbs: string;
    readonly location: string;
    readonly isRoot: boolean;
    readonly scripts: Readonly<Record<string, string>>;
    readonly rootTaskNames: ReadonlySet<string>;
    readonly workspaceName?: string | undefined;
    readonly workspaceTaskNames?: ReadonlySet<string> | undefined;
  }) {
    const issues: Array<ScriptPolicyIssue> = [];
    const turboWiredNames = new Set<string>();

    for (const name of EffectRecord.keys(params.scripts)) {
      const isWired = params.isRoot
        ? params.rootTaskNames.has(`//#${name}`)
        : (params.workspaceTaskNames?.has(name) ?? false) ||
          params.rootTaskNames.has(name) ||
          params.rootTaskNames.has(`${params.workspaceName}#${name}`);
      if (isWired) {
        turboWiredNames.add(name);
      }
    }

    const helperSubScripts = collectHelperSubScripts(params.scripts, turboWiredNames);

    for (const [name, command] of EffectRecord.toEntries(params.scripts)) {
      if (Str.endsWith(":cached")(name)) {
        issues.push({
          scope: "script-cache-policy",
          message: `${params.location} script "${name}": ":cached" suffix is disallowed; make the default script Turbo-backed and use ":uncached" for explicit opt-out`,
        });
        continue;
      }

      if (!CHECK_SCRIPT_NAME_PATTERN.test(name)) continue;
      if (Str.endsWith(":uncached")(name)) continue;
      if (turboWiredNames.has(name)) continue;
      if (helperSubScripts.has(name)) continue;

      const turboBacked = yield* Effect.forEach(
        Str.split(SEGMENT)(command),
        (segment, index) => {
          const target = LEAF.exec(segment)?.[1];
          if (
            index > 0 &&
            target !== undefined &&
            (turboWiredNames.has(target) || Str.endsWith(":uncached")(target))
          )
            return Effect.succeed(true);
          return isTurboBackedCommand(params.packageDirAbs, segment);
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
