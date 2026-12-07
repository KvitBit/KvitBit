/**
 * The `kvitbit` command and its global flags. Subcommands read the flags with `yield* root`;
 * the full command tree is assembled in `cli.ts`.
 */
import * as Command from "effect/cli/Command";
import * as Flag from "effect/cli/Flag";

export const root = Command.make("kvitbit").pipe(
  Command.withDescription("Work with Kvitbit invoices, contacts and expenses from the terminal."),
  Command.withSharedFlags({
    apiKey: Flag.String("api-key").pipe(
      Flag.withDescription("API key (overrides KVITBIT_API_KEY and the config file)"),
      Flag.optional,
    ),
    workspace: Flag.String("workspace").pipe(
      Flag.withDescription("Workspace id (overrides KVITBIT_WORKSPACE_ID and the config file)"),
      Flag.optional,
    ),
    baseUrl: Flag.String("base-url").pipe(
      Flag.withDescription("Kvitbit origin (default https://kvitbit.com)"),
      Flag.optional,
    ),
    json: Flag.Boolean("json").pipe(
      Flag.withDescription("Print JSON on stdout, and errors as JSON on stderr"),
      Flag.withDefault(false),
    ),
  }),
);
