/**
 * Where the CLI's credentials and defaults come from. Precedence per value: flag, then
 * environment, then the config file, then the built-in default.
 */
import * as os from "node:os";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import { usageError } from "./errors";

export const DEFAULT_BASE_URL = "https://kvitbit.com";

/** The config file stays readable by its owner only: it holds an API key. */
const FILE_MODE = 0o600;
const DIRECTORY_MODE = 0o700;

export const StoredConfig = Schema.Struct({
  apiKey: Schema.optionalKey(Schema.String),
  workspaceId: Schema.optionalKey(Schema.String),
  baseUrl: Schema.optionalKey(Schema.String),
});
export type StoredConfig = typeof StoredConfig.Type;
const StoredConfigJson = Schema.fromJsonString(StoredConfig);
const StoredConfigText = Schema.fromJsonString(StoredConfig, { space: 2 });

export type Source = "flag" | "env" | "config" | "default";

export interface Resolved<A> {
  readonly value: Option.Option<A>;
  readonly source: Option.Option<Source>;
}

export interface GlobalFlags {
  readonly apiKey: Option.Option<string>;
  readonly workspace: Option.Option<string>;
  readonly baseUrl: Option.Option<string>;
}

export interface Settings {
  readonly path: string;
  readonly apiKey: Resolved<string>;
  readonly workspaceId: Resolved<string>;
  readonly baseUrl: Resolved<string>;
}

const nonEmpty = (value: Option.Option<string>) =>
  Option.filter(Option.map(value, Str.trim), (text) => text !== "");

const envValue = (name: string) => Config.String(name).pipe(Config.option, Config.map(nonEmpty));

const pick = (
  candidates: ReadonlyArray<readonly [Option.Option<string>, Source]>,
): Resolved<string> => {
  for (const [value, source] of candidates) {
    if (Option.isSome(value)) return { value, source: Option.some(source) };
  }
  return { value: Option.none(), source: Option.none() };
};

/** `${XDG_CONFIG_HOME:-~/.config}/kvitbit/config.json` */
export const configPath = Effect.fn("cli.configPath")(function* () {
  const path = yield* Path.Path;
  const xdg = yield* envValue("XDG_CONFIG_HOME");
  const home = yield* Effect.sync(() => os.homedir());
  const base = Option.getOrElse(xdg, () => path.join(home, ".config"));
  return path.join(base, "kvitbit", "config.json");
});

export const readStored = Effect.fn("cli.readStored")(function* (file: string) {
  const fs = yield* FileSystem.FileSystem;
  if (!(yield* fs.exists(file))) return {};
  const text = yield* fs.readFileString(file);
  return yield* Schema.decodeEffect(StoredConfigJson)(text).pipe(
    Effect.mapError(() =>
      usageError(`The config file ${file} is not valid. Fix it or run \`kvitbit config clear\`.`),
    ),
  );
});

export interface StoredWrite {
  readonly file: string;
  readonly stored: StoredConfig;
}

export const writeStored = Effect.fn("cli.writeStored")(function* ({ file, stored }: StoredWrite) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  yield* fs.makeDirectory(path.dirname(file), { recursive: true, mode: DIRECTORY_MODE });
  const text = yield* Schema.encodeEffect(StoredConfigText)(stored);
  yield* fs.writeFileString(file, `${text}\n`, { mode: FILE_MODE });
  // `mode` applies only when the file is created; tighten a file written before.
  yield* fs.chmod(file, FILE_MODE);
});

export const removeStored = Effect.fn("cli.removeStored")(function* (file: string) {
  const fs = yield* FileSystem.FileSystem;
  const existed = yield* fs.exists(file);
  if (existed) yield* fs.remove(file);
  return existed;
});

export const resolveSettings = Effect.fn("cli.resolveSettings")(function* (flags: GlobalFlags) {
  const path = yield* configPath();
  const stored = yield* readStored(path);
  const env = {
    apiKey: yield* envValue("KVITBIT_API_KEY"),
    workspaceId: yield* envValue("KVITBIT_WORKSPACE_ID"),
    baseUrl: yield* envValue("KVITBIT_BASE_URL"),
  };
  const fromFile = (value: string | undefined) => nonEmpty(Option.fromUndefinedOr(value));
  return {
    path,
    apiKey: pick([
      [nonEmpty(flags.apiKey), "flag"],
      [env.apiKey, "env"],
      [fromFile(stored.apiKey), "config"],
    ]),
    workspaceId: pick([
      [nonEmpty(flags.workspace), "flag"],
      [env.workspaceId, "env"],
      [fromFile(stored.workspaceId), "config"],
    ]),
    baseUrl: pick([
      [nonEmpty(flags.baseUrl), "flag"],
      [env.baseUrl, "env"],
      [fromFile(stored.baseUrl), "config"],
      [Option.some(DEFAULT_BASE_URL), "default"],
    ]),
  } satisfies Settings;
});

/** Shows the key's `kvb_` prefix and last four characters, never the secret. */
export const redactApiKey = (key: string) =>
  key.length <= 12 ? "kvb_****" : `${Str.slice(0, 4)(key)}****${Str.slice(-4)(key)}`;
