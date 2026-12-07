/** `kvitbit config set|show|clear`: the stored API key, Workspace and base URL. */
import { WorkspaceId } from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import * as Console from "effect/Console";
import * as Command from "effect/cli/Command";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Rec from "effect/Record";
import * as Schema from "effect/Schema";
import { session } from "../api";
import { usageError } from "../errors";
import { printJson, renderRecord } from "../output";
import { root } from "../root";
import {
  configPath,
  type GlobalFlags,
  type Resolved,
  readStored,
  redactApiKey,
  removeStored,
  type StoredConfig,
  writeStored,
} from "../settings";

const checkUpdate = Effect.fn("cli.config.checkUpdate")(function* (flags: GlobalFlags) {
  if (Arr.every([flags.apiKey, flags.workspace, flags.baseUrl], Option.isNone)) {
    return yield* usageError("Pass at least one of --api-key, --workspace or --base-url.");
  }
  if (Option.isSome(flags.workspace) && !Schema.is(WorkspaceId)(flags.workspace.value)) {
    return yield* usageError(`"${flags.workspace.value}" is not a workspace id (a UUID).`);
  }
  if (Option.isSome(flags.baseUrl) && !URL.canParse(flags.baseUrl.value)) {
    return yield* usageError(`The base URL "${flags.baseUrl.value}" is not a valid URL.`);
  }
});

const merge = (stored: StoredConfig, flags: GlobalFlags): StoredConfig => ({
  ...stored,
  ...Option.match(flags.apiKey, { onNone: () => ({}), onSome: (apiKey) => ({ apiKey }) }),
  ...Option.match(flags.workspace, {
    onNone: () => ({}),
    onSome: (workspaceId) => ({ workspaceId }),
  }),
  ...Option.match(flags.baseUrl, { onNone: () => ({}), onSome: (baseUrl) => ({ baseUrl }) }),
});

const set = Command.make(
  "set",
  {},
  Effect.fn("cli.config.set")(function* () {
    const flags = yield* root;
    yield* checkUpdate(flags);
    const path = yield* configPath();
    const previous = yield* readStored(path);
    const stored = merge(previous, flags);
    yield* writeStored({ file: path, stored });
    yield* flags.json
      ? printJson({
          path,
          saved: Rec.keys(
            Rec.getSomes({
              apiKey: flags.apiKey,
              workspaceId: flags.workspace,
              baseUrl: flags.baseUrl,
            }),
          ),
        })
      : Console.log(`Saved ${path}`);
  }),
).pipe(
  Command.withDescription(
    "Save --api-key, --workspace and --base-url to the config file (mode 0600).",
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
    const path = yield* configPath();
    const removed = yield* removeStored(path);
    yield* json
      ? printJson({ path, removed })
      : Console.log(removed ? `Removed ${path}` : `No config file at ${path}`);
  }),
).pipe(Command.withDescription("Delete the config file."));

export const config = Command.make("config").pipe(
  Command.withDescription("Manage the stored API key, workspace and base URL."),
  Command.withSubcommands([set, show, clear]),
);
