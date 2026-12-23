/**
 * The full command tree and the exit-code contract. `run` never fails: it prints the failure
 * (text, or JSON on stderr with `--json`) and returns the exit code.
 */
import { CLI_EXIT_CODE } from "@kvitbit/api-contract";
import * as Arr from "effect/Array";
import * as Cause from "effect/Cause";
import * as Console from "effect/Console";
import * as CliError from "effect/cli/CliError";
import * as CliOutput from "effect/cli/CliOutput";
import * as Command from "effect/cli/Command";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Rec from "effect/Record";
import type * as Schema from "effect/Schema";
import * as Str from "effect/String";
import { VERSION } from "./api";
import { bankMovements } from "./commands/bankMovements";
import { config } from "./commands/config";
import { contacts } from "./commands/contacts";
import { documents } from "./commands/documents";
import { expenses } from "./commands/expenses";
import { login, logout } from "./commands/login";
import { webhooks } from "./commands/webhooks";
import { registry, workspaces } from "./commands/workspaces";
import { type CliFailure, describeFailure, usageError } from "./errors";
import { jsonLine } from "./output";
import { root } from "./root";

export const command = root.pipe(
  Command.withSubcommands([
    login,
    logout,
    config,
    workspaces,
    registry,
    contacts,
    documents,
    expenses,
    webhooks,
    bankMovements,
  ]),
);

/** The words the flag parser reads as false in `--json=<value>`. */
const FALSE_WORDS: ReadonlyArray<string> = ["false", "0", "n", "no", "off"];

const jsonSetting = (arg: string): Option.Option<boolean> => {
  if (arg === "--json") return Option.some(true);
  if (!Str.startsWith("--json=")(arg)) return Option.none();
  return Option.some(!FALSE_WORDS.includes(Str.toLowerCase(Str.slice(7)(arg))));
};

/**
 * The last `--json` or `--json=<value>` before a `--` separator, as the parser reads it. Read
 * before parsing so that parse errors are reported as JSON too.
 */
const wantsJson = (args: ReadonlyArray<string>) => {
  const end = args.indexOf("--");
  const settings = Arr.getSomes(Arr.map(end === -1 ? args : args.slice(0, end), jsonSetting));
  return Option.getOrElse(Arr.last(settings), () => false);
};

const errorJson = (failure: CliFailure) =>
  jsonLine({
    error: Rec.getSomes<string, Schema.Json>({
      code: Option.some(failure.code),
      message: Option.some(failure.message),
      status: Option.fromUndefinedOr(failure.status),
    }),
  });

const report = (json: boolean) =>
  Effect.fn("cli.report")(function* (cause: unknown) {
    const reported = yield* describeFailure(cause);
    // Help was dropped (see jsonPresenter), so an incomplete command is a usage error.
    const failure = json && reported.code === "help" ? missingSubcommand : reported;
    // Without --json, the CLI has already printed help and the parse errors.
    const printed = !json && CliError.isCliError(cause);
    if (failure.exitCode !== CLI_EXIT_CODE.ok && !printed) {
      yield* Console.error(json ? errorJson(failure) : `Error: ${failure.message}`);
    }
    return failure.exitCode;
  });

/**
 * With `--json`, help shown because the invocation was incomplete or invalid is dropped, and the
 * JSON error on stderr reports it, so stdout stays parseable. `--help` still prints help.
 */
const jsonPresenter: CliOutput.Presenter = {
  present: (event) =>
    event._tag === "Help" && event.reason === "Implicit"
      ? Effect.void
      : CliOutput.defaultPresenter.present(event),
};

const missingSubcommand = usageError(
  "Choose a subcommand. Run the command with --help to list them.",
);

export const run = Effect.fn("cli.run")(function* (args: ReadonlyArray<string>) {
  const json = wantsJson(args);
  const program = Command.runWith(command, { version: VERSION, renderErrors: !json })(args);
  return yield* (
    json ? Effect.provideService(program, CliOutput.Presenter, jsonPresenter) : program
  ).pipe(
    Effect.as(CLI_EXIT_CODE.ok),
    Effect.catchCause((cause) => cause.pipe(Cause.squash, report(json))),
  );
});
