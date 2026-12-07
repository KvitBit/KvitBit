/**
 * Where the CLI's credentials and defaults come from. Precedence per value: flag, then
 * environment, then the config file, then the built-in default.
 */
import * as os from "node:os";
import * as Config from "effect/Config";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import { usageError, usageFailure } from "./errors";
import { Keyring } from "./keyring";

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

export type Source = "flag" | "env" | "keychain" | "config" | "default";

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
  if (Option.isSome(xdg)) return path.join(xdg.value, "kvitbit", "config.json");
  // os.homedir() throws when neither HOME nor the user database names one.
  const home = yield* Effect.try({
    try: () => os.homedir(),
    catch: () => usageError("Cannot find the home directory. Set XDG_CONFIG_HOME."),
  });
  return path.join(home, ".config", "kvitbit", "config.json");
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

/**
 * Writes a new file at mode 0600 next to the config and renames it over the old one, so the key
 * is never in a file with wider permissions and a crash leaves the previous config intact.
 */
export const writeStored = Effect.fn("cli.writeStored")(function* ({ file, stored }: StoredWrite) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  yield* fs.makeDirectory(path.dirname(file), { recursive: true, mode: DIRECTORY_MODE });
  const text = yield* Schema.encodeEffect(StoredConfigText)(stored);
  const suffix = yield* Effect.sync(() => SecureRandom.uuidV4Unsafe());
  const staged = `${file}.${suffix}.tmp`;
  yield* Effect.gen(function* () {
    yield* fs.writeFileString(staged, `${text}\n`, { mode: FILE_MODE, flag: "wx" });
    yield* fs.chmod(staged, FILE_MODE);
    yield* fs.rename(staged, file);
  }).pipe(Effect.onError(() => Effect.ignore(fs.remove(staged))));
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
  const keyring = yield* Keyring;
  const keyringValue = yield* keyring.get;
  const fromKeyring = nonEmpty(keyringValue);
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
      [fromKeyring, "keychain"],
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

const invalidBaseUrl = usageFailure("invalid_base_url");

const isLoopback = (hostname: string) =>
  hostname === "localhost" ||
  hostname === "127.0.0.1" ||
  hostname === "[::1]" ||
  Str.endsWith(".localhost")(hostname);

/** The API key travels in every request, so plain http is allowed only to this machine. */
export const checkBaseUrl = (url: string) => {
  if (!URL.canParse(url))
    return Effect.fail(invalidBaseUrl(`The base URL "${url}" is not a valid URL.`));
  const { protocol, hostname } = new URL(url);
  return protocol === "https:" || (protocol === "http:" && isLoopback(hostname))
    ? Effect.succeed(url)
    : Effect.fail(
        invalidBaseUrl(`The base URL "${url}" must use https:// (http:// only for localhost).`),
      );
};

/** Shows the key's `kvb_` prefix and last four characters, never the secret. */
export const redactApiKey = (key: string) =>
  key.length <= 12 ? "kvb_****" : `${Str.slice(0, 4)(key)}****${Str.slice(-4)(key)}`;
