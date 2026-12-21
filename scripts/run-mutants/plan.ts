import * as Arr from "effect/Array";
import * as Order from "effect/Order";
import * as Str from "effect/String";

const MUTANTS_TARGETS = {
  domain: {
    key: "domain",
    workspace: "@kvitbit/domain",
    packageDir: "packages/domain",
  },
  core: {
    key: "core",
    workspace: "@kvitbit/core",
    packageDir: "packages/core",
  },
} as const;

type MutantsTargetKey = keyof typeof MUTANTS_TARGETS;
export type MutantsTarget = (typeof MUTANTS_TARGETS)[MutantsTargetKey];

type MutantsFormat = "text" | "github";

export interface CachedMutantsPlan {
  readonly _tag: "TurboCached";
  readonly target: MutantsTarget;
  readonly range: string | undefined;
  readonly excludes: ReadonlyArray<string>;
  readonly maxMutants: number | undefined;
  readonly advisory: boolean;
  readonly format: MutantsFormat;
  readonly jobs: number | undefined;
  readonly exportedOnly: boolean;
  readonly rawArgs: ReadonlyArray<string>;
}

export type MutantsPlan =
  | CachedMutantsPlan
  | {
      readonly _tag: "DirectUncached";
      readonly target: MutantsTarget;
      readonly args: ReadonlyArray<string>;
    }
  | {
      readonly _tag: "Error";
      readonly message: string;
    };

export const SUMMARY_REL_PATH = ".mutants-cache/summary.md";

const NON_NEG_INT = /^\d+$/;
const POS_INT = /^[1-9]\d*$/;
const DIFF_RANGE = /^[^\s.][^\s]*\.{2,3}[^\s.][^\s]*$/;

const resolveTarget = (raw: string | undefined): MutantsTarget | undefined => {
  if (raw === "domain") return MUTANTS_TARGETS.domain;
  if (raw === "core") return MUTANTS_TARGETS.core;
  return undefined;
};

interface ParsedFlag {
  readonly name: string;
  readonly value: string | undefined;
  readonly nextIndex: number;
}

const VALUE_FLAGS = new Set([
  "--in-diff-range",
  "--exclude",
  "--max-mutants",
  "--format",
  "--jobs",
]);

const readFlag = (args: ReadonlyArray<string>, index: number): ParsedFlag => {
  const token = args[index] ?? "";
  const eq = Str.indexOf("=")(token);
  if (eq._tag === "Some") {
    return {
      name: Str.slice(0, eq.value)(token),
      value: Str.slice(eq.value + 1)(token),
      nextIndex: index + 1,
    };
  }
  if (VALUE_FLAGS.has(token)) {
    return { name: token, value: args[index + 1], nextIndex: index + 2 };
  }
  return { name: token, value: undefined, nextIndex: index + 1 };
};

interface MutableParseState {
  range: string | undefined;
  excludes: Array<string>;
  maxMutants: number | undefined;
  advisory: boolean;
  format: MutantsFormat;
  jobs: number | undefined;
  exportedOnly: boolean;
}

const isValidRange = (value: string): boolean =>
  DIFF_RANGE.test(value) && !Str.startsWith("-")(value) && !Str.includes("....")(value);

const applyFlag = (state: MutableParseState, flag: ParsedFlag): boolean => {
  switch (flag.name) {
    case "--advisory":
      state.advisory = true;
      return flag.value === undefined;
    case "--exported-only":
      state.exportedOnly = true;
      return flag.value === undefined;
    case "--in-diff-range":
      if (flag.value === undefined || !isValidRange(flag.value)) return false;
      state.range = flag.value;
      return true;
    case "--exclude":
      if (flag.value === undefined || flag.value === "" || Str.includes("\n")(flag.value)) {
        return false;
      }
      state.excludes.push(flag.value);
      return true;
    case "--max-mutants": {
      if (flag.value === undefined || !NON_NEG_INT.test(flag.value)) return false;
      const parsed = Number(flag.value);
      if (!Number.isSafeInteger(parsed)) return false;
      state.maxMutants = parsed;
      return true;
    }
    case "--jobs": {
      if (flag.value === undefined || !POS_INT.test(flag.value)) return false;
      const parsed = Number(flag.value);
      if (!Number.isSafeInteger(parsed)) return false;
      state.jobs = parsed;
      return true;
    }
    case "--format":
      if (flag.value !== "text" && flag.value !== "github") return false;
      state.format = flag.value;
      return true;
    default:
      return false;
  }
};

/** Parse `bun scripts/run-mutants.ts <domain|core> [...mutant-cafe flags]`. */
export const parseMutantsInvocation = (argv: ReadonlyArray<string>): MutantsPlan => {
  const [rawTarget, ...rest] = argv;
  const target = resolveTarget(rawTarget);
  if (target === undefined) {
    return {
      _tag: "Error",
      message: `Expected target "domain" or "core", received "${rawTarget ?? ""}"`,
    };
  }
  const args = rest[0] === "--" ? Arr.drop(rest, 1) : rest;
  const state: MutableParseState = {
    range: undefined,
    excludes: [],
    maxMutants: undefined,
    advisory: false,
    format: "text",
    jobs: undefined,
    exportedOnly: false,
  };
  let index = 0;
  while (index < args.length) {
    const flag = readFlag(args, index);
    if (!applyFlag(state, flag)) {
      return { _tag: "DirectUncached", target, args };
    }
    index = flag.nextIndex;
  }
  return {
    _tag: "TurboCached",
    target,
    range: state.range,
    excludes: Arr.dedupe(Arr.sort(state.excludes, Order.String)),
    maxMutants: state.maxMutants,
    advisory: state.advisory,
    format: state.format,
    jobs: state.jobs,
    exportedOnly: state.exportedOnly,
    rawArgs: args,
  };
};

export const HASHED_LEAF_ENV_KEYS = [
  "KVITBIT_MUTANTS_DIFF_SHA",
  "KVITBIT_MUTANTS_MAX",
  "KVITBIT_MUTANTS_ADVISORY",
  "KVITBIT_MUTANTS_FORMAT",
  "KVITBIT_MUTANTS_EXCLUDES",
  "KVITBIT_MUTANTS_EXPORTED_ONLY",
] as const;

export const PASSTHROUGH_LEAF_ENV_KEYS = ["KVITBIT_MUTANTS_RANGE", "KVITBIT_MUTANTS_JOBS"] as const;

type MutantsLeafEnvKey =
  | (typeof HASHED_LEAF_ENV_KEYS)[number]
  | (typeof PASSTHROUGH_LEAF_ENV_KEYS)[number];

export const ALL_LEAF_ENV_KEYS: ReadonlyArray<MutantsLeafEnvKey> = [
  ...HASHED_LEAF_ENV_KEYS,
  ...PASSTHROUGH_LEAF_ENV_KEYS,
];

export interface MutantsLeafEnv extends Record<MutantsLeafEnvKey, string> {
  readonly KVITBIT_MUTANTS_DIFF_SHA: string;
  readonly KVITBIT_MUTANTS_RANGE: string;
  readonly KVITBIT_MUTANTS_MAX: string;
  readonly KVITBIT_MUTANTS_ADVISORY: "0" | "1";
  readonly KVITBIT_MUTANTS_FORMAT: MutantsFormat;
  readonly KVITBIT_MUTANTS_EXCLUDES: string;
  readonly KVITBIT_MUTANTS_EXPORTED_ONLY: "0" | "1";
  readonly KVITBIT_MUTANTS_JOBS: string;
}

export const buildLeafEnv = (params: {
  readonly plan: CachedMutantsPlan;
  readonly diffSha: string;
}): MutantsLeafEnv => ({
  KVITBIT_MUTANTS_DIFF_SHA: params.diffSha,
  KVITBIT_MUTANTS_RANGE: params.plan.range ?? "",
  KVITBIT_MUTANTS_MAX: params.plan.maxMutants === undefined ? "" : String(params.plan.maxMutants),
  KVITBIT_MUTANTS_ADVISORY: params.plan.advisory ? "1" : "0",
  KVITBIT_MUTANTS_FORMAT: params.plan.format,
  KVITBIT_MUTANTS_EXCLUDES: Arr.join(params.plan.excludes, "\n"),
  KVITBIT_MUTANTS_EXPORTED_ONLY: params.plan.exportedOnly ? "1" : "0",
  KVITBIT_MUTANTS_JOBS: params.plan.jobs === undefined ? "" : String(params.plan.jobs),
});

export const decodeExcludes = (raw: string | undefined): ReadonlyArray<string> => {
  if (raw === undefined || raw === "") return [];
  return Arr.filter(Str.split("\n")(raw), (entry) => entry !== "");
};

export const buildLeafArgs = (
  env: Readonly<Partial<Record<keyof MutantsLeafEnv, string | undefined>>>,
): ReadonlyArray<string> => {
  const args: Array<string> = ["--tsconfig", "tsconfig.mutants.json"];
  const format = env.KVITBIT_MUTANTS_FORMAT ?? "text";
  if (format === "github") {
    args.push("--summary-md", SUMMARY_REL_PATH);
  }
  const range = env.KVITBIT_MUTANTS_RANGE ?? "";
  if (range !== "") args.push("--in-diff-range", range);
  for (const glob of decodeExcludes(env.KVITBIT_MUTANTS_EXCLUDES)) {
    args.push("--exclude", glob);
  }
  const max = env.KVITBIT_MUTANTS_MAX ?? "";
  if (max !== "") args.push("--max-mutants", max);
  if (env.KVITBIT_MUTANTS_ADVISORY === "1") args.push("--advisory");
  if (format !== "text") args.push("--format", format);
  if (env.KVITBIT_MUTANTS_EXPORTED_ONLY === "1") args.push("--exported-only");
  const jobs = env.KVITBIT_MUTANTS_JOBS ?? "";
  if (jobs !== "") args.push("--jobs", jobs);
  return args;
};
