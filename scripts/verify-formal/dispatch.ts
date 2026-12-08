import * as Arr from "effect/Array";
import * as Fn from "effect/Function";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";

export interface ParsedFormalArgs {
  readonly wide: boolean;
  readonly mode: "all" | "check-digests" | "update-digests" | "selftest";
  readonly only: ReadonlyArray<string>;
  readonly formalArgs: ReadonlyArray<string>;
  readonly turboPassThrough: ReadonlyArray<string>;
}

export type FormalDispatchPlan =
  | { readonly kind: "error"; readonly message: string }
  | { readonly kind: "direct-uncached"; readonly formalArgs: ReadonlyArray<string> }
  | {
      readonly kind: "turbo";
      readonly tasks: ReadonlyArray<string>;
      readonly turboPassThrough: ReadonlyArray<string>;
    };

const PackageJsonSchema = Schema.Struct({
  scripts: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
});

const TurboTaskSchema = Schema.Struct({
  dependsOn: Fn.pipe(Schema.Array(Schema.String), Schema.optionalKey),
});

const TurboConfigSchema = Schema.Struct({
  tasks: Schema.optionalKey(Schema.Record(Schema.String, TurboTaskSchema)),
});

const decodeRootPackageJsonRaw = Schema.decodeUnknownResult(
  Schema.fromJsonString(PackageJsonSchema),
);
const decodeRootTurboConfigRaw = Schema.decodeUnknownResult(
  Schema.fromJsonString(TurboConfigSchema),
);

export const parseRootPackageJson = (text: string) => decodeRootPackageJsonRaw(text);
export const parseRootTurboConfig = (text: string) => decodeRootTurboConfigRaw(text);

const TURBO_PASSTHROUGH_BOOLEAN_FLAGS = new Set([
  "--continue",
  "--force",
  "--no-cache",
  "--dry",
  "--dry-run",
  "--summarize",
  "--remote-only",
]);

const TURBO_PASSTHROUGH_VALUE_FLAGS = new Set([
  "--cache",
  "--cache-dir",
  "--concurrency",
  "--filter",
  "--log-order",
  "--log-prefix",
  "--output-logs",
  "--verbosity",
]);

const TURBO_PASSTHROUGH_PREFIXES = [
  "--continue=",
  "--force=",
  "--cache=",
  "--cache-dir=",
  "--dry=",
  "--dry-run=",
  "--concurrency=",
  "--filter=",
  "--log-order=",
  "--log-prefix=",
  "--output-logs=",
  "--summarize=",
  "--verbosity=",
];

const isTurboPassThroughPrefix = (arg: string): boolean =>
  Arr.some(TURBO_PASSTHROUGH_PREFIXES, (prefix) => Str.startsWith(prefix)(arg));

export const parseFormalCliArgs = (
  argv: ReadonlyArray<string>,
): Result.Result<ParsedFormalArgs, string> => {
  const sepIndex = argv.indexOf("--");
  const rawFormalArgs = sepIndex === -1 ? argv : argv.slice(0, sepIndex);
  const turboPassThrough: Array<string> = sepIndex === -1 ? [] : [...argv.slice(sepIndex + 1)];
  const formalArgs: Array<string> = [];

  let wide = false;
  let mode: ParsedFormalArgs["mode"] = "all";
  const only: Array<string> = [];

  for (let i = 0; i < rawFormalArgs.length; i += 1) {
    const arg = rawFormalArgs[i];
    if (arg === undefined) continue;
    if (arg === "--wide") {
      wide = true;
      formalArgs.push(arg);
    } else if (arg === "--check-digests") {
      mode = "check-digests";
      formalArgs.push(arg);
    } else if (arg === "--update-digests") {
      mode = "update-digests";
      formalArgs.push(arg);
    } else if (arg === "--selftest") {
      mode = "selftest";
      formalArgs.push(arg);
    } else if (arg === "--only") {
      const id = rawFormalArgs[i + 1];
      if (id === undefined || id === "" || Str.startsWith("-")(id)) {
        return Result.fail("--only requires a check id");
      }
      only.push(id);
      formalArgs.push(arg, id);
      i += 1;
    } else if (Str.startsWith("--only=")(arg)) {
      const id = Str.slice("--only=".length)(arg);
      if (id === "") return Result.fail("--only= requires a check id");
      only.push(id);
      formalArgs.push(arg);
    } else if (TURBO_PASSTHROUGH_BOOLEAN_FLAGS.has(arg) || isTurboPassThroughPrefix(arg)) {
      turboPassThrough.push(arg);
    } else if (TURBO_PASSTHROUGH_VALUE_FLAGS.has(arg)) {
      const val = rawFormalArgs[i + 1];
      if (val === undefined) {
        return Result.fail(`${arg} requires a value`);
      }
      turboPassThrough.push(arg, val);
      i += 1;
    } else {
      return Result.fail(`unknown argument ${arg}`);
    }
  }

  return Result.succeed({ wide, mode, only, formalArgs, turboPassThrough });
};

const ONLY_ID_PATTERN = /--only(?:=|\s+)([^\s]+)/;

const extractOnlyIdFromScript = (script: string): string | undefined => {
  const match = ONLY_ID_PATTERN.exec(script);
  return match?.[1];
};

const buildCheckIdMap = (params: {
  readonly aggregateTask: string;
  readonly rootScripts: Readonly<Record<string, string>>;
  readonly rootTasks: Readonly<Record<string, { readonly dependsOn?: ReadonlyArray<string> }>>;
}): ReadonlyMap<string, string> => {
  const map = new Map<string, string>();
  const deps = params.rootTasks[params.aggregateTask]?.dependsOn ?? [];
  for (const dep of deps) {
    if (!Str.startsWith("//#")(dep)) continue;
    const scriptName = Str.slice(3)(dep);
    const scriptBody = params.rootScripts[scriptName];
    if (scriptBody === undefined) continue;
    const onlyId = extractOnlyIdFromScript(scriptBody);
    if (onlyId !== undefined) {
      map.set(onlyId, dep);
    }
  }
  return map;
};

export const resolveFormalDispatch = (params: {
  readonly argv: ReadonlyArray<string>;
  readonly rootScripts: Readonly<Record<string, string>>;
  readonly rootTasks: Readonly<Record<string, { readonly dependsOn?: ReadonlyArray<string> }>>;
}): FormalDispatchPlan => {
  const parsed = parseFormalCliArgs(params.argv);
  if (Result.isFailure(parsed)) {
    return { kind: "error", message: parsed.failure };
  }

  const args = parsed.success;
  if (args.mode === "update-digests") {
    return { kind: "direct-uncached", formalArgs: args.formalArgs };
  }
  if (args.mode === "check-digests") {
    return {
      kind: "turbo",
      tasks: ["//#formal:digests"],
      turboPassThrough: args.turboPassThrough,
    };
  }
  if (args.mode === "selftest") {
    return {
      kind: "turbo",
      tasks: ["//#formal:selftest"],
      turboPassThrough: args.turboPassThrough,
    };
  }

  const aggregateTask = args.wide ? "//#formal:wide" : "//#formal:all";
  if (args.only.length === 0) {
    return {
      kind: "turbo",
      tasks: [aggregateTask],
      turboPassThrough: args.turboPassThrough,
    };
  }

  const byId = buildCheckIdMap({
    aggregateTask,
    rootScripts: params.rootScripts,
    rootTasks: params.rootTasks,
  });

  const tasks: Array<string> = [];
  const seen = new Set<string>();
  const unknown: Array<string> = [];

  for (const id of args.only) {
    const task = byId.get(id);
    if (task === undefined) {
      unknown.push(id);
    } else if (!seen.has(task)) {
      seen.add(task);
      tasks.push(task);
    }
  }

  if (unknown.length > 0) {
    return {
      kind: "error",
      message: `--only: no Turbo-wired formal check named ${Arr.join(unknown, ", ")}`,
    };
  }

  return {
    kind: "turbo",
    tasks,
    turboPassThrough: args.turboPassThrough,
  };
};
