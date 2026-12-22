/**
 * Where the CLI's credentials and defaults come from. Precedence per value: flag, then
 * environment, then the config file (the API key from the keyring account it names, coupled
 * atomically to its Workspace id), then the built-in default.
 */
import { CLI_CONFIG_FILE, CLI_DEFAULT_BASE_URL, CLI_ENV } from "@kvitbit/api-contract";
import { WorkspaceId } from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import * as Config from "effect/Config";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import * as SchemaIssue from "effect/SchemaIssue";
import * as Str from "effect/String";
import { usageError, usageFailure } from "./errors";
import { CliHost } from "./host";
import { Keyring, storeInKeyring } from "./keyring";

/** The config file stays readable by its owner only: it holds an API key. */
const FILE_MODE = CLI_CONFIG_FILE.mode;
const DIRECTORY_MODE = 0o700;

/**
 * Stored credentials always couple the API key (or its keyring pointer) with the Workspace it
 * belongs to, making an unlinked key or orphan Workspace unrepresentable on disk.
 */
const StoredCredential = Schema.Union([
  Schema.TaggedStruct("Keychain", {
    account: Schema.NonEmptyString,
    workspaceId: WorkspaceId,
  }),
  Schema.TaggedStruct("Config", {
    apiKey: Schema.NonEmptyString,
    workspaceId: WorkspaceId,
  }),
]);
type StoredCredential = typeof StoredCredential.Type;

export const StoredConfig = Schema.Struct({
  credential: Schema.optionalKey(StoredCredential),
  baseUrl: Schema.optionalKey(Schema.String),
});
export type StoredConfig = typeof StoredConfig.Type;

const LegacyKeychainConfig = Schema.Struct({
  keyringAccount: Schema.NonEmptyString,
  workspaceId: WorkspaceId,
  apiKey: Schema.optionalKey(Schema.String),
  baseUrl: Schema.optionalKey(Schema.String),
});

const LegacyPlainConfig = Schema.Struct({
  apiKey: Schema.NonEmptyString,
  workspaceId: WorkspaceId,
  baseUrl: Schema.optionalKey(Schema.String),
});

const StoredConfigDisk = Schema.Union([LegacyKeychainConfig, LegacyPlainConfig, StoredConfig]);
const StoredConfigDiskJson = Schema.fromJsonString(StoredConfigDisk);
const StoredConfigText = Schema.fromJsonString(StoredConfig, { space: 2 });

const normalizeStored = (disk: typeof StoredConfigDisk.Type): StoredConfig => {
  const base = disk.baseUrl === undefined ? {} : { baseUrl: disk.baseUrl };
  if ("keyringAccount" in disk) {
    return {
      ...base,
      credential: { _tag: "Keychain", account: disk.keyringAccount, workspaceId: disk.workspaceId },
    };
  }
  if ("apiKey" in disk) {
    return {
      ...base,
      credential: { _tag: "Config", apiKey: disk.apiKey, workspaceId: disk.workspaceId },
    };
  }
  return disk;
};

export const keyringAccountOf = (stored: StoredConfig): string | undefined =>
  stored.credential?._tag === "Keychain" ? stored.credential.account : undefined;

type Source = "flag" | "env" | "keychain" | "config" | "default";

export interface Resolved<A> {
  readonly value: Option.Option<A>;
  readonly source: Option.Option<Source>;
}

interface BoundStoredCredential {
  readonly apiKey: string;
  readonly workspaceId: WorkspaceId;
  readonly source: "keychain" | "config";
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
  /** Present when the active API key comes from the stored workspace-bound credential. */
  readonly boundCredential: Option.Option<BoundStoredCredential>;
}

export interface RevokeCredentialTarget {
  readonly baseUrl: string;
  readonly apiKey: string;
  readonly workspaceId: WorkspaceId;
}

export type RevokeOutcome = "revoked" | "skipped" | "failed";

export interface CredentialRevokerService {
  /**
   * Best-effort server-side self-revocation of the stored CLI API key during `logout`.
   * Wired by a live layer once the self-revoke endpoint is available.
   */
  readonly revoke: (target: RevokeCredentialTarget) => Effect.Effect<RevokeOutcome>;
}

export class CredentialRevoker extends Context.Service<
  CredentialRevoker,
  CredentialRevokerService
>()("@kvitbit/cli/settings/CredentialRevoker") {}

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

const formatIssues = SchemaIssue.makeFormatterStandardSchemaV1();
const pathSegment = (segment: PropertyKey | { readonly key: PropertyKey }): string =>
  String(Predicate.isObjectOrArray(segment) ? segment.key : segment);
const issuePaths = (error: Schema.SchemaError): ReadonlyArray<string> =>
  Arr.map(formatIssues(error.issue).issues, (issue) =>
    Arr.join(Arr.map(issue.path ?? [], pathSegment), "."),
  );

export const readStored = Effect.fn("cli.readStored")(function* (file: string) {
  const fs = yield* FileSystem.FileSystem;
  const text = yield* fs.readFileString(file).pipe(
    Effect.asSome,
    Effect.catchReason("PlatformError", "NotFound", () => Effect.succeedNone),
  );
  if (Option.isNone(text)) return {} satisfies StoredConfig;
  return yield* Schema.decodeEffect(StoredConfigDiskJson, { onExcessProperty: "error" })(
    text.value,
  ).pipe(
    Effect.map(normalizeStored),
    // The file can hold a plaintext API key, so log the failing paths and never the issue text.
    Effect.catch((error) =>
      Effect.logDebug("Config file failed to decode", { paths: issuePaths(error) }).pipe(
        Effect.andThen(
          Effect.fail(
            usageError(
              `The config file ${file} is not valid. Fix it or run \`kvitbit config clear\`.`,
            ),
          ),
        ),
      ),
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
  }).pipe(
    Effect.onError((cause) =>
      Effect.logDebug("Config write failed; removing the staged file", cause).pipe(
        Effect.andThen(Effect.ignore(fs.remove(staged))),
      ),
    ),
  );
});

const removeStored = Effect.fn("cli.removeStored")(function* (file: string) {
  const fs = yield* FileSystem.FileSystem;
  const existed = yield* fs.exists(file);
  if (existed) yield* fs.remove(file);
  return existed;
});

const resolveStoredApiKey = Effect.fn("cli.resolveStoredApiKey")(function* (
  credential: StoredCredential,
) {
  if (credential._tag === "Config") return nonEmpty(Option.some(credential.apiKey));
  const keyring = yield* Keyring;
  const secret = yield* keyring.get(credential.account);
  return nonEmpty(secret);
});

/**
 * The keyring is consulted only when flag and environment miss and the config file names a
 * Keychain credential, so most commands spawn no keyring tool and a stale entry never shadows.
 */
const resolveCredential = Effect.fn("cli.resolveCredential")(function* (
  flag: Option.Option<string>,
  env: Option.Option<string>,
  stored: StoredConfig,
) {
  const direct = pick([
    [flag, "flag"],
    [env, "env"],
  ]);
  if (Option.isSome(direct.value)) {
    return {
      apiKey: direct,
      boundCredential: Option.none<BoundStoredCredential>(),
      useStoredWorkspace: false,
    };
  }
  if (stored.credential === undefined) {
    return {
      apiKey: direct,
      boundCredential: Option.none<BoundStoredCredential>(),
      useStoredWorkspace: false,
    };
  }
  const source: "keychain" | "config" =
    stored.credential._tag === "Keychain" ? "keychain" : "config";
  const key = yield* resolveStoredApiKey(stored.credential);
  const workspaceId = stored.credential.workspaceId;
  return {
    apiKey: pick([[key, source]]),
    boundCredential: Option.map(
      key,
      (apiKey): BoundStoredCredential => ({ apiKey, workspaceId, source }),
    ),
    useStoredWorkspace: true,
  };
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

interface PersistCredentialInput {
  readonly file: string;
  readonly previous: StoredConfig;
  readonly apiKey: string;
  readonly workspaceId: WorkspaceId;
  readonly baseUrl: string;
}

/**
 * Saves the key in the keyring (verified by reading it back) or, failing that, in the file,
 * coupled with its Workspace id. Call `dropPreviousEntry` once the new config is written.
 */
const persistApiKey = Effect.fn("cli.persistApiKey")(function* ({
  file,
  previous,
  apiKey,
  workspaceId,
  baseUrl,
}: PersistCredentialInput) {
  const { credential: _previousCredential, ...rest } = previous;
  const account = yield* keyringAccountFor(baseUrl, file);
  const inKeyring = yield* storeInKeyring(account, apiKey);
  const credential: StoredCredential = inKeyring
    ? { _tag: "Keychain", account, workspaceId }
    : { _tag: "Config", apiKey, workspaceId };
  const stored: StoredConfig = { ...rest, credential };
  return {
    stored,
    storage: inKeyring ? ("keychain" as const) : ("config" as const),
  };
});

/**
 * Removes the previous login's keyring entry after the config that replaced it is written, so a
 * failed or interrupted save never leaves the old config pointing at a removed entry.
 */
const dropPreviousEntry = Effect.fn("cli.dropPreviousEntry")(function* (
  previous: StoredConfig,
  stored: StoredConfig,
) {
  const previousAccount = keyringAccountOf(previous);
  if (previousAccount === undefined) return;
  if (previousAccount === keyringAccountOf(stored)) return;
  const keyring = yield* Keyring;
  yield* keyring.remove(previousAccount);
});

export type KeyStorage = "keychain" | "config";

export interface CredentialToSave {
  readonly apiKey: string;
  readonly workspaceId: WorkspaceId;
}

export interface SaveStoredConfig<E = never> {
  readonly file: string;
  /** Credential to persist, or a check over `previous` returning the credential to persist (or none). */
  readonly credential?:
    | Option.Option<CredentialToSave>
    | ((previous: StoredConfig) => Effect.Effect<Option.Option<CredentialToSave>, E>);
  /** Base URL for the keyring slot when saving a key; defaults to `previous.baseUrl ?? CLI_DEFAULT_BASE_URL`. */
  readonly baseUrl?: Option.Option<string>;
  /** Pure transform producing the config to write from the state after persisting any credential. */
  readonly build: (current: StoredConfig) => StoredConfig;
}

/**
 * Coordinates the config save sequence (`readStored` -> `persistApiKey` when a credential is given ->
 * `build` -> `writeStored` -> `dropPreviousEntry`). Overlapping saves can still race on the
 * config file (last rename wins), while each login's unique keyring slot keeps pointers valid.
 */
export const saveStoredConfig = Effect.fn("cli.saveStoredConfig")(function* <E = never>(
  params: SaveStoredConfig<E>,
) {
  const previous = yield* readStored(params.file);
  const credential = Predicate.isFunction(params.credential)
    ? yield* params.credential(previous)
    : (params.credential ?? Option.none<CredentialToSave>());
  const baseUrl = params.baseUrl ?? Option.none();
  const persisted = yield* Option.match(credential, {
    onNone: () => Effect.succeed({ stored: previous, storage: Option.none<KeyStorage>() }),
    onSome: ({ apiKey, workspaceId }) =>
      persistApiKey({
        file: params.file,
        previous,
        apiKey,
        workspaceId,
        baseUrl: Option.getOrElse(baseUrl, () => previous.baseUrl ?? CLI_DEFAULT_BASE_URL),
      }).pipe(
        Effect.map((saved) => ({ stored: saved.stored, storage: Option.some(saved.storage) })),
      ),
  });
  const stored = params.build(persisted.stored);
  yield* writeStored({ file: params.file, stored });
  yield* dropPreviousEntry(previous, stored);
  return { stored, storage: persisted.storage };
});

const forgetKeyringEntry = Effect.fn("cli.forgetKeyringEntry")(function* (stored: StoredConfig) {
  const account = keyringAccountOf(stored);
  if (account === undefined) return false;
  const keyring = yield* Keyring;
  return yield* keyring.remove(account);
});

const revokeStoredCredential = Effect.fn("cli.revokeStoredCredential")(function* (
  stored: StoredConfig,
  baseUrlOverride: Option.Option<string>,
) {
  if (stored.credential === undefined) return "skipped" satisfies RevokeOutcome;
  const revoker = yield* Effect.serviceOption(CredentialRevoker);
  if (Option.isNone(revoker)) return "skipped" satisfies RevokeOutcome;
  const apiKey = yield* resolveStoredApiKey(stored.credential);
  if (Option.isNone(apiKey)) return "skipped" satisfies RevokeOutcome;
  const envBaseUrl = yield* envValue(CLI_ENV.baseUrl);
  const baseUrl = Option.getOrElse(
    pick([
      [nonEmpty(baseUrlOverride), "flag"],
      [envBaseUrl, "env"],
      [nonEmpty(Option.fromUndefinedOr(stored.baseUrl)), "config"],
      [Option.some(CLI_DEFAULT_BASE_URL), "default"],
    ]).value,
    () => CLI_DEFAULT_BASE_URL,
  );
  return yield* revoker.value.revoke({
    baseUrl,
    apiKey: apiKey.value,
    workspaceId: stored.credential.workspaceId,
  });
});

interface SignOutResult {
  readonly removed: boolean;
  readonly revocation: RevokeOutcome;
}

/**
 * `logout`: revokes the stored key when a `CredentialRevoker` is wired, removes the credential
 * from `config.json` (keeping non-credential settings such as a custom base URL), then drops the
 * keyring entry so a failed file write never leaves a dangling pointer.
 */
export const signOut = Effect.fn("cli.signOut")(function* (
  file: string,
  baseUrlOverride: Option.Option<string> = Option.none(),
) {
  const stored = yield* readStored(file);
  const revocation = yield* revokeStoredCredential(stored, baseUrlOverride);
  const { credential, ...kept } = stored;
  const hadCredentials = credential !== undefined;
  // `baseUrl` is the only non-credential setting today.
  if (kept.baseUrl === undefined) {
    yield* removeStored(file);
  } else if (hadCredentials) {
    yield* writeStored({ file, stored: kept });
  }
  const removedKeyring = yield* forgetKeyringEntry(stored);
  return { removed: removedKeyring || hadCredentials, revocation } satisfies SignOutResult;
});

/** `config clear`: deletes the file, then the keyring entry it named, even if unreadable. */
export const clearStored = Effect.fn("cli.clearStored")(function* (file: string) {
  const stored = yield* readStored(file).pipe(Effect.orElseSucceed((): StoredConfig => ({})));
  const removedFile = yield* removeStored(file);
  const removedKeyring = yield* forgetKeyringEntry(stored);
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
  const resolved = yield* resolveCredential(nonEmpty(flags.apiKey), env.apiKey, stored);
  const storedWorkspace =
    resolved.useStoredWorkspace && stored.credential !== undefined
      ? Option.some(stored.credential.workspaceId)
      : Option.none<string>();
  return {
    path,
    apiKey: resolved.apiKey,
    workspaceId: pick([
      [nonEmpty(flags.workspace), "flag"],
      [env.workspaceId, "env"],
      [storedWorkspace, "config"],
    ]),
    baseUrl: pick([
      [nonEmpty(flags.baseUrl), "flag"],
      [env.baseUrl, "env"],
      [fromFile(stored.baseUrl), "config"],
      [Option.some(CLI_DEFAULT_BASE_URL), "default"],
    ]),
    boundCredential: resolved.boundCredential,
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
