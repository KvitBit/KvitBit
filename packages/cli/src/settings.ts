/**
 * Where the CLI's credentials and defaults come from. Precedence per value: flag, then
 * environment, then the config file (the API key from the keyring account it names), then the
 * built-in default.
 */
import { CLI_CONFIG_FILE, CLI_DEFAULT_BASE_URL, CLI_ENV } from "@kvitbit/api-contract";
import * as Config from "effect/Config";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import { usageError, usageFailure } from "./errors";
import { CliHost } from "./host";
import { Keyring, storeInKeyring } from "./keyring";

/** The config file stays readable by its owner only: it holds an API key. */
const FILE_MODE = CLI_CONFIG_FILE.mode;
const DIRECTORY_MODE = 0o700;

export const StoredConfig = Schema.Struct({
  apiKey: Schema.optionalKey(Schema.String),
  workspaceId: Schema.optionalKey(Schema.String),
  baseUrl: Schema.optionalKey(Schema.String),
  /** Present when the API key lives in the platform keyring under this account. */
  keyringAccount: Schema.optionalKey(Schema.String),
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
  value.pipe(
    Option.map(Str.trim),
    Option.filter((text) => text !== ""),
  );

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
  if (Option.isSome(xdg))
    return path.join(xdg.value, CLI_CONFIG_FILE.directory, CLI_CONFIG_FILE.file);
  const host = yield* CliHost;
  const home = yield* host.homedir;
  if (Option.isNone(home)) {
    return yield* usageError("Cannot find the home directory. Set XDG_CONFIG_HOME.");
  }
  return path.join(home.value, ".config", CLI_CONFIG_FILE.directory, CLI_CONFIG_FILE.file);
});

export const readStored = Effect.fn("cli.readStored")(function* (file: string) {
  const fs = yield* FileSystem.FileSystem;
  const text = yield* fs.readFileString(file).pipe(
    Effect.asSome,
    Effect.catchReason("PlatformError", "NotFound", () => Effect.succeedNone),
  );
  if (Option.isNone(text)) return {};
  return yield* Schema.decodeEffect(StoredConfigJson)(text.value).pipe(
    Effect.mapError(() =>
      usageError(`The config file ${file} is not valid. Fix it or run \`kvitbit config clear\`.`),
    ),
  );
});

interface StoredWrite {
  readonly file: string;
  readonly stored: StoredConfig;
}

/**
 * Writes a new file at mode 0600 next to the config and renames it over the old one, so the key
 * is never in a file with wider permissions and a crash leaves the previous config intact.
 */
const writeStored = Effect.fn("cli.writeStored")(function* ({ file, stored }: StoredWrite) {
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

const removeStored = Effect.fn("cli.removeStored")(function* (file: string) {
  const fs = yield* FileSystem.FileSystem;
  const existed = yield* fs.exists(file);
  if (existed) yield* fs.remove(file);
  return existed;
});

/**
 * The keyring is consulted only when flag and environment miss and the config file names an
 * account, so most commands spawn no keyring tool and a stale entry never shadows the file.
 */
const resolveApiKey = Effect.fn("cli.resolveApiKey")(function* (
  flag: Option.Option<string>,
  env: Option.Option<string>,
  stored: StoredConfig,
) {
  const direct = pick([
    [flag, "flag"],
    [env, "env"],
  ]);
  if (Option.isSome(direct.value)) return direct;
  if (stored.keyringAccount === undefined) {
    return pick([[nonEmpty(Option.fromUndefinedOr(stored.apiKey)), "config"]]);
  }
  const keyring = yield* Keyring;
  const fromKeyring = yield* keyring.get(stored.keyringAccount);
  return pick([[nonEmpty(fromKeyring), "keychain"]]);
});

/** FNV-1a: a short, stable tag for the config path; collisions only share a keyring slot. */
const pathTag = (text: string): string => {
  let hash = 0x811c9dc5;
  for (const char of text) {
    hash = Math.imul(hash ^ Option.getOrElse(Str.codePointAt(0)(char), () => 0), 0x01000193) >>> 0;
  }
  return Str.padStart(8, "0")(hash.toString(16));
};

/**
 * One keyring entry per login, named for its origin and config file. Concurrent logins never
 * share an entry, so one login's failed write cannot remove the entry another login's pointer names.
 */
const keyringAccountFor = (baseUrl: string, file: string) =>
  Effect.sync(() => {
    const origin = URL.canParse(baseUrl) ? new URL(baseUrl).origin : baseUrl;
    return `api-key@${origin}#${pathTag(file)}#${SecureRandom.uuidV4Unsafe()}`;
  });

/**
 * Saves the key in the keyring (verified by reading it back) or, failing that, in the file, and
 * records which one in `keyringAccount`. Call `dropPreviousEntry` once the new config is written.
 */
const persistApiKey = Effect.fn("cli.persistApiKey")(function* (
  file: string,
  previous: StoredConfig,
  apiKey: string,
  baseUrl: string,
) {
  const { apiKey: _key, keyringAccount: _account, ...rest } = previous;
  const account = yield* keyringAccountFor(baseUrl, file);
  const inKeyring = yield* storeInKeyring(account, apiKey);
  return inKeyring
    ? { stored: { ...rest, keyringAccount: account }, storage: "keychain" as const }
    : { stored: { ...rest, apiKey }, storage: "config" as const };
});

/**
 * Removes the previous login's keyring entry after the config that replaced it is written, so a
 * failed or interrupted save never leaves the old config pointing at a removed entry.
 */
const dropPreviousEntry = Effect.fn("cli.dropPreviousEntry")(function* (
  previous: StoredConfig,
  stored: StoredConfig,
) {
  if (previous.keyringAccount === undefined) return;
  if (previous.keyringAccount === stored.keyringAccount) return;
  const keyring = yield* Keyring;
  yield* keyring.remove(previous.keyringAccount);
});

export type KeyStorage = "keychain" | "config";

export interface SaveStoredConfig {
  readonly file: string;
  readonly apiKey?: Option.Option<string>;
  /** Base URL for the keyring slot when saving a key; defaults to `previous.baseUrl ?? CLI_DEFAULT_BASE_URL`. */
  readonly baseUrl?: Option.Option<string>;
  /** Pure transform producing the config to write from the state after persisting any API key. */
  readonly build: (current: StoredConfig) => StoredConfig;
}

/**
 * Coordinates the config save sequence (`readStored` -> `persistApiKey` when a key is given ->
 * `build` -> `writeStored` -> `dropPreviousEntry`). Overlapping saves can still race on the
 * config file (last rename wins), while each login's unique keyring slot keeps pointers valid.
 */
export const saveStoredConfig = Effect.fn("cli.saveStoredConfig")(function* (
  params: SaveStoredConfig,
) {
  const previous = yield* readStored(params.file);
  const apiKey = params.apiKey ?? Option.none();
  const baseUrl = params.baseUrl ?? Option.none();
  const persisted = yield* Option.match(apiKey, {
    onNone: () => Effect.succeed({ stored: previous, storage: Option.none<KeyStorage>() }),
    onSome: (key) =>
      persistApiKey(
        params.file,
        previous,
        key,
        Option.getOrElse(baseUrl, () => previous.baseUrl ?? CLI_DEFAULT_BASE_URL),
      ).pipe(
        Effect.map((saved) => ({ stored: saved.stored, storage: Option.some(saved.storage) })),
      ),
  });
  const stored = params.build(persisted.stored);
  yield* writeStored({ file: params.file, stored });
  yield* dropPreviousEntry(previous, stored);
  return { stored, storage: persisted.storage };
});

const forgetKeyringEntry = Effect.fn("cli.forgetKeyringEntry")(function* (stored: StoredConfig) {
  if (stored.keyringAccount === undefined) return false;
  const keyring = yield* Keyring;
  return yield* keyring.remove(stored.keyringAccount);
});

/** `logout`: drops the key and workspace but keeps settings such as a custom base URL. */
export const signOut = Effect.fn("cli.signOut")(function* (file: string) {
  const stored = yield* readStored(file);
  const removedKeyring = yield* forgetKeyringEntry(stored);
  const { apiKey, workspaceId, keyringAccount, ...kept } = stored;
  const hadCredentials =
    apiKey !== undefined || workspaceId !== undefined || keyringAccount !== undefined;
  // `baseUrl` is the only non-credential setting today.
  if (kept.baseUrl === undefined) {
    yield* removeStored(file);
  } else if (hadCredentials) {
    yield* writeStored({ file, stored: kept });
  }
  return removedKeyring || hadCredentials;
});

/** `config clear`: deletes the keyring entry the file names, then the file, even if unreadable. */
export const clearStored = Effect.fn("cli.clearStored")(function* (file: string) {
  const stored = yield* readStored(file).pipe(Effect.orElseSucceed((): StoredConfig => ({})));
  const removedKeyring = yield* forgetKeyringEntry(stored);
  const removedFile = yield* removeStored(file);
  return removedKeyring || removedFile;
});

export const resolveSettings = Effect.fn("cli.resolveSettings")(function* (flags: GlobalFlags) {
  const path = yield* configPath();
  const stored = yield* readStored(path);
  const env = {
    apiKey: yield* envValue(CLI_ENV.apiKey),
    workspaceId: yield* envValue(CLI_ENV.workspaceId),
    baseUrl: yield* envValue(CLI_ENV.baseUrl),
  };
  const fromFile = (value: string | undefined) => nonEmpty(Option.fromUndefinedOr(value));
  return {
    path,
    apiKey: yield* resolveApiKey(nonEmpty(flags.apiKey), env.apiKey, stored),
    workspaceId: pick([
      [nonEmpty(flags.workspace), "flag"],
      [env.workspaceId, "env"],
      [fromFile(stored.workspaceId), "config"],
    ]),
    baseUrl: pick([
      [nonEmpty(flags.baseUrl), "flag"],
      [env.baseUrl, "env"],
      [fromFile(stored.baseUrl), "config"],
      [Option.some(CLI_DEFAULT_BASE_URL), "default"],
    ]),
  } satisfies Settings;
});

const invalidBaseUrl = usageFailure("invalid_base_url");

export const isLoopback = (hostname: string) =>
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
