/**
 * The in-palette runners, one per `Run` command outside `SHELL_COMMANDS`. A command without a
 * runner fails visibly rather than doing nothing.
 */

import { Api } from "@kvitbit/ui-port";
import type { CommandId } from "@kvitbit/ui-port/commands";
import * as Effect from "effect/Effect";

import { failureOf } from "../../api";
import { ACCOUNT_RUNNERS } from "./account";
import { failed, type Runner } from "./contract";
import { DOCUMENT_RUNNERS } from "./documents";
import { RECORD_RUNNERS } from "./records";
import { WORKSPACE_RUNNERS } from "./workspace";

export const RUNNERS: Partial<Record<CommandId, Runner>> = {
  ...ACCOUNT_RUNNERS,
  ...WORKSPACE_RUNNERS,
  ...DOCUMENT_RUNNERS,
  ...RECORD_RUNNERS,
};

export const runCommand: Runner = (request) => {
  const runner = RUNNERS[request.id];
  return runner === undefined
    ? Effect.succeed(failed(failureOf(Api.UiError.unexpected(null))))
    : runner(request);
};
