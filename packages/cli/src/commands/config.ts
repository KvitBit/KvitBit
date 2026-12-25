/** `kvitbit config set|show|clear`: the stored API key, Workspace and base URL. */
import { CLI_GROUPS } from "@kvitbit/api-contract";
import { WorkspaceId } from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import * as Console from "effect/Console";
import * as Command from "effect/cli/Command";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Rec from "effect/Record";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import { session } from "../api";
import { usageError } from "../errors";
import { readStdinKey } from "../input";
import { printJson, renderRecord } from "../output";
import { root } from "../root";
import {
  checkBaseUrl,
  clearStored,
  configPath,
  type GlobalFlags,
  type Resolved,
  redactApiKey,
  type StoredConfig,
  saveStoredConfig,
} from "../settings";
import { switchFlag } from "../spec";

/** The values `config set` writes; absent ones keep what the file has. */
interface Update {
  readonly apiKey: Option.Option<string>;
  readonly workspace: Option.Option<string>;
  readonly baseUrl: Option.Option<string>;
}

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

/** The values `config set` writes after validation; absent ones keep what the file has. */
interface ValidUpdate {
  readonly apiKey: Option.Option<string>;
  readonly workspaceId: Option.Option<WorkspaceId>;
  readonly baseUrl: Option.Option<string>;
}

const checkUpdate = Effect.fn("cli.config.checkUpdate")(function* (update: Update) {
  if (Arr.every([update.apiKey, update.workspace, update.baseUrl], Option.isNone)) {
    return yield* usageError(
      "Pass at least one of --api-key, --api-key-stdin, --workspace or --base-url.",
    );
  }
  if (Option.contains(update.apiKey, "")) return yield* usageError("The API key is empty.");
  const workspaceId = yield* Option.match(update.workspace, {
    onNone: () => Effect.succeed(Option.none<WorkspaceId>()),
    onSome: (raw) =>
      Schema.decodeEffect(WorkspaceId)(raw).pipe(
        Effect.asSome,
        Effect.catch((error) =>
          Effect.logDebug("--workspace failed to decode", error).pipe(
            Effect.andThen(Effect.fail(usageError(`"${raw}" is not a workspace id (a UUID).`))),
          ),
        ),
      ),
  });
  if (Option.isSome(update.baseUrl)) yield* checkBaseUrl(update.baseUrl.value);
  return { apiKey: update.apiKey, workspaceId, baseUrl: update.baseUrl } satisfies ValidUpdate;
});

const withBaseUrl = (stored: StoredConfig, baseUrl: Option.Option<string>): StoredConfig =>
  Option.match(baseUrl, {
    onNone: () => stored,
    onSome: (url) => ({ ...stored, baseUrl: url }),
  });

const resolveConfigCredential = Effect.fn("cli.config.resolveCredential")(function* (
  previous: StoredConfig,
  update: ValidUpdate,
) {
  if (Option.isSome(update.apiKey)) {
    const workspaceId = Option.orElse(update.workspaceId, () =>
      Option.fromUndefinedOr(previous.credential?.workspaceId),
    );
    if (Option.isNone(workspaceId)) {
      return yield* usageError(
        "Saving an API key requires --workspace (or use `kvitbit login --api-key-stdin` to detect it automatically).",
      );
    }
    return Option.some({ apiKey: update.apiKey.value, workspaceId: workspaceId.value });
  }
  if (Option.isSome(update.workspaceId)) {
    if (previous.credential === undefined) {
      return yield* usageError(
        "Saving --workspace requires --api-key (or --api-key-stdin), or an existing stored credential.",
      );
    }
    if (previous.credential.workspaceId !== update.workspaceId.value) {
      return yield* usageError(
        "Changing --workspace requires a matching --api-key (or --api-key-stdin), because stored credentials are bound to one workspace.",
      );
    }
  }
  return Option.none();
});

const { commands: spec } = CLI_GROUPS.config;

const set = Command.make(
  spec.set.name,
  { apiKeyStdin: switchFlag(spec.set.flags.apiKeyStdin) },
  Effect.fn("cli.config.set")(function* ({ apiKeyStdin }) {
    const flags = yield* root;
    const update = yield* readUpdate(flags, apiKeyStdin);
    const valid = yield* checkUpdate(update);
    const path = yield* configPath();
    yield* saveStoredConfig({
      file: path,
      credential: (previous) => resolveConfigCredential(previous, valid),
      baseUrl: valid.baseUrl,
      build: (current) => withBaseUrl(current, valid.baseUrl),
    });
    yield* flags.json
      ? printJson({
          path,
          saved: Rec.keys(
            Rec.getSomes({
              apiKey: valid.apiKey,
              workspaceId: valid.workspaceId,
              baseUrl: valid.baseUrl,
            }),
          ),
        })
      : Console.log(`Saved ${path}`);
  }),
).pipe(Command.withDescription(spec.set.description));
const shown = (resolved: Resolved<string>, redact = false) => ({
  value: resolved.value.pipe(
    Option.map(redact ? redactApiKey : (value) => value),
    Option.getOrNull,
  ),
  source: Option.getOrNull(resolved.source),
});

const show = Command.make(
  spec.show.name,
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
).pipe(Command.withDescription(spec.show.description));

const clear = Command.make(
  spec.clear.name,
  {},
  Effect.fn("cli.config.clear")(function* () {
    const { json } = yield* root;
    const path = yield* configPath();
    const removed = yield* clearStored(path);
    yield* json
      ? printJson({ path, removed })
      : Console.log(removed ? `Removed ${path}` : `No config file at ${path}`);
  }),
).pipe(Command.withDescription(spec.clear.description));

export const config = Command.make(CLI_GROUPS.config.name).pipe(
  Command.withDescription(CLI_GROUPS.config.description),
  Command.withSubcommands([set, show, clear]),
);
