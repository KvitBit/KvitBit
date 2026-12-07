/** `kvitbit config set|show|clear`: the stored API key, Workspace and base URL. */
import { WorkspaceId } from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import * as Console from "effect/Console";
import * as Command from "effect/cli/Command";
import * as Flag from "effect/cli/Flag";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Rec from "effect/Record";
import * as Schema from "effect/Schema";
import * as Stdio from "effect/Stdio";
import * as Stream from "effect/Stream";
import * as Str from "effect/String";
import { session } from "../api";
import { usageError } from "../errors";
import { Keyring } from "../keyring";
import { printJson, renderRecord } from "../output";
import { root } from "../root";
import {
  checkBaseUrl,
  configPath,
  type GlobalFlags,
  type Resolved,
  readStored,
  redactApiKey,
  removeStored,
  type StoredConfig,
  writeStored,
} from "../settings";

/** The values `config set` writes; absent ones keep what the file has. */
interface Update {
  readonly apiKey: Option.Option<string>;
  readonly workspace: Option.Option<string>;
  readonly baseUrl: Option.Option<string>;
}

/** Reads the key from stdin, so it stays out of shell history and the process list. */
const readStdinKey = Effect.fn("cli.config.readStdinKey")(function* () {
  const stdio = yield* Stdio.Stdio;
  const text = yield* stdio.stdin.pipe(Stream.decodeText, Stream.mkString);
  return Str.trim(text);
});

const readUpdate = Effect.fn("cli.config.readUpdate")(function* (
  flags: GlobalFlags,
  apiKeyStdin: boolean,
) {
  if (apiKeyStdin && Option.isSome(flags.apiKey)) {
    return yield* usageError("Pass --api-key or --api-key-stdin, not both.");
  }
  const apiKey = apiKeyStdin
    ? yield* Effect.asSome(readStdinKey())
    : Option.map(flags.apiKey, Str.trim);
  return { apiKey, workspace: flags.workspace, baseUrl: flags.baseUrl } satisfies Update;
});

const checkUpdate = Effect.fn("cli.config.checkUpdate")(function* (update: Update) {
  if (Arr.every([update.apiKey, update.workspace, update.baseUrl], Option.isNone)) {
    return yield* usageError(
      "Pass at least one of --api-key, --api-key-stdin, --workspace or --base-url.",
    );
  }
  if (Option.contains(update.apiKey, "")) return yield* usageError("The API key is empty.");
  if (Option.isSome(update.workspace) && !Schema.is(WorkspaceId)(update.workspace.value)) {
    return yield* usageError(`"${update.workspace.value}" is not a workspace id (a UUID).`);
  }
  if (Option.isSome(update.baseUrl)) yield* checkBaseUrl(update.baseUrl.value);
});

const merge = (stored: StoredConfig, update: Update): StoredConfig => ({
  ...stored,
  ...Option.match(update.apiKey, { onNone: () => ({}), onSome: (apiKey) => ({ apiKey }) }),
  ...Option.match(update.workspace, {
    onNone: () => ({}),
    onSome: (workspaceId) => ({ workspaceId }),
  }),
  ...Option.match(update.baseUrl, { onNone: () => ({}), onSome: (baseUrl) => ({ baseUrl }) }),
});

const set = Command.make(
  "set",
  {
    apiKeyStdin: Flag.Boolean("api-key-stdin").pipe(
      Flag.withDescription("Read the API key from stdin instead of --api-key"),
      Flag.withDefault(false),
    ),
  },
  Effect.fn("cli.config.set")(function* ({ apiKeyStdin }) {
    const flags = yield* root;
    const update = yield* readUpdate(flags, apiKeyStdin);
    yield* checkUpdate(update);
    const path = yield* configPath();
    const previous = yield* readStored(path);
    const keyring = yield* Keyring;
    const storedInKeyring = Option.isSome(update.apiKey)
      ? yield* keyring.set(update.apiKey.value)
      : false;
    const fileUpdate: Update = storedInKeyring ? { ...update, apiKey: Option.none() } : update;
    const { apiKey: _legacyKey, ...basePrevious } = previous;
    const stored = merge(storedInKeyring ? basePrevious : previous, fileUpdate);
    yield* writeStored({ file: path, stored });
    yield* flags.json
      ? printJson({
          path,
          saved: Rec.keys(
            Rec.getSomes({
              apiKey: update.apiKey,
              workspaceId: update.workspace,
              baseUrl: update.baseUrl,
            }),
          ),
        })
      : Console.log(`Saved ${path}`);
  }),
).pipe(
  Command.withDescription(
    "Save --api-key (or --api-key-stdin), --workspace and --base-url to the config file (mode 0600).",
  ),
);
const shown = (resolved: Resolved<string>, redact = false) => ({
  value: Option.getOrNull(Option.map(resolved.value, redact ? redactApiKey : (value) => value)),
  source: Option.getOrNull(resolved.source),
});

const show = Command.make(
  "show",
  {},
  Effect.fn("cli.config.show")(function* () {
    const { json, settings } = yield* session();
    const report = {
      path: settings.path,
      apiKey: shown(settings.apiKey, true),
      workspaceId: shown(settings.workspaceId),
      baseUrl: shown(settings.baseUrl),
    };
    if (json) return yield* printJson(report);
    const line = (entry: ReturnType<typeof shown>) =>
      entry.value === null ? "not set" : `${entry.value} (${entry.source})`;
    yield* Console.log(
      renderRecord({
        "config file": report.path,
        "api key": line(report.apiKey),
        workspace: line(report.workspaceId),
        "base url": line(report.baseUrl),
      }),
    );
  }),
).pipe(Command.withDescription("Show the settings in effect and where each comes from."));

const clear = Command.make(
  "clear",
  {},
  Effect.fn("cli.config.clear")(function* () {
    const { json } = yield* root;
    const keyring = yield* Keyring;
    const path = yield* configPath();
    const removedKeyring = yield* keyring.remove;
    const removedFile = yield* removeStored(path);
    const removed = removedKeyring || removedFile;
    yield* json
      ? printJson({ path, removed })
      : Console.log(removed ? `Removed ${path}` : `No config file at ${path}`);
  }),
).pipe(Command.withDescription("Delete stored credentials from the keyring and config file."));

export const config = Command.make("config").pipe(
  Command.withDescription("Manage the stored API key, workspace and base URL."),
  Command.withSubcommands([set, show, clear]),
);
