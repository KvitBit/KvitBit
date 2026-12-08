import * as os from "node:os";
import * as Arr from "effect/Array";
import * as Str from "effect/String";

export interface TurboRunEnv {
  readonly CI?: string | undefined;
  readonly TURBO_CACHE_DIR?: string | undefined;
  readonly KVITBIT_TURBO_CACHE_DIR?: string | undefined;
  readonly KVITBIT_TURBO_SINGLEFLIGHT?: string | undefined;
  readonly KVITBIT_TURBO_SINGLEFLIGHT_DIR?: string | undefined;
  readonly XDG_CACHE_HOME?: string | undefined;
  readonly HOME?: string | undefined;
}

export interface TurboRunConfig {
  readonly cacheDir: string | undefined;
  readonly singleflightDir: string;
  readonly singleflightEnabled: boolean;
}

const BYPASS_EXACT_FLAGS = new Set([
  "--force",
  "--no-cache",
  "--dry",
  "--dry-run",
  "--graph",
  "--help",
  "-h",
  "--version",
  "-v",
]);

const BYPASS_PREFIX_FLAGS = ["--dry=", "--dry-run=", "--graph="];

const TRAILING_SLASH_PATTERN = /\/+$/;
const EDGE_SLASH_PATTERN = /^\/+|\/+$/g;

const joinPosix = (...parts: ReadonlyArray<string>): string =>
  Arr.join(
    Arr.map(parts, (p, i) =>
      i === 0 ? Str.replace(TRAILING_SLASH_PATTERN, "")(p) : Str.replace(EDGE_SLASH_PATTERN, "")(p),
    ),
    "/",
  );

const isTruthyEnv = (value: string | undefined): boolean =>
  value !== undefined && value !== "" && value !== "0" && Str.toLowerCase(value) !== "false";

export const hasCacheDirFlag = (args: ReadonlyArray<string>): boolean => {
  for (const arg of args) {
    if (arg === "--") break;
    if (arg === "--cache-dir" || Str.startsWith("--cache-dir=")(arg)) return true;
  }
  return false;
};

export const hasBypassFlag = (args: ReadonlyArray<string>): boolean => {
  for (const arg of args) {
    if (arg === "--") break;
    if (BYPASS_EXACT_FLAGS.has(arg)) return true;
    if (Arr.some(BYPASS_PREFIX_FLAGS, (prefix) => Str.startsWith(prefix)(arg))) return true;
  }
  return false;
};

export const resolveBaseCacheHome = (env: TurboRunEnv): string => {
  if (env.XDG_CACHE_HOME !== undefined && env.XDG_CACHE_HOME !== "") {
    return env.XDG_CACHE_HOME;
  }
  const home = env.HOME !== undefined && env.HOME !== "" ? env.HOME : os.homedir();
  return joinPosix(home, ".cache");
};

export const resolveTurboRunConfig = (params: {
  readonly args: ReadonlyArray<string>;
  readonly env: TurboRunEnv;
}): TurboRunConfig => {
  const baseCacheHome = resolveBaseCacheHome(params.env);
  const inCi = isTruthyEnv(params.env.CI);
  const explicitCacheDir =
    params.env.TURBO_CACHE_DIR !== undefined && params.env.TURBO_CACHE_DIR !== ""
      ? params.env.TURBO_CACHE_DIR
      : params.env.KVITBIT_TURBO_CACHE_DIR;

  const cacheDir =
    inCi || hasCacheDirFlag(params.args)
      ? undefined
      : explicitCacheDir !== undefined && explicitCacheDir !== ""
        ? explicitCacheDir
        : joinPosix(baseCacheHome, "kvitbit", "turbo-cache");

  const singleflightDir =
    params.env.KVITBIT_TURBO_SINGLEFLIGHT_DIR !== undefined &&
    params.env.KVITBIT_TURBO_SINGLEFLIGHT_DIR !== ""
      ? params.env.KVITBIT_TURBO_SINGLEFLIGHT_DIR
      : joinPosix(baseCacheHome, "kvitbit", "turbo-singleflight");

  const singleflightEnabled =
    params.env.KVITBIT_TURBO_SINGLEFLIGHT !== "0" && !hasBypassFlag(params.args);

  return { cacheDir, singleflightDir, singleflightEnabled };
};

export const withCacheDir = (params: {
  readonly args: ReadonlyArray<string>;
  readonly cacheDir: string | undefined;
}): ReadonlyArray<string> => {
  if (params.cacheDir === undefined) return params.args;
  const separatorIndex = params.args.indexOf("--");
  if (separatorIndex === -1) {
    return [...params.args, `--cache-dir=${params.cacheDir}`];
  }
  return [
    ...params.args.slice(0, separatorIndex),
    `--cache-dir=${params.cacheDir}`,
    ...params.args.slice(separatorIndex),
  ];
};
