/**
 * The `kvitbit` command and its global flags. Subcommands read the flags with `yield* root`;
 * the full command tree is assembled in `cli.ts`.
 */
import { CLI_BINARY, CLI_DESCRIPTION, CLI_GLOBAL_FLAGS } from "@kvitbit/api-contract";
import * as Command from "effect/cli/Command";
import * as Flag from "effect/cli/Flag";
import { switchFlag, textFlag } from "./spec";

export const root = Command.make(CLI_BINARY).pipe(
  Command.withDescription(CLI_DESCRIPTION),
  Command.withSharedFlags({
    apiKey: textFlag(CLI_GLOBAL_FLAGS.apiKey).pipe(Flag.optional),
    workspace: textFlag(CLI_GLOBAL_FLAGS.workspace).pipe(Flag.optional),
    baseUrl: textFlag(CLI_GLOBAL_FLAGS.baseUrl).pipe(Flag.optional),
    json: switchFlag(CLI_GLOBAL_FLAGS.json),
  }),
);
