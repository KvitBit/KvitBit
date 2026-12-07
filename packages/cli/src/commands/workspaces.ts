/** `kvitbit workspaces get` and `kvitbit registry lookup`. */
import { RegistryResult, WorkspaceView } from "@kvitbit/domain/contract";
import * as Argument from "effect/cli/Argument";
import * as Command from "effect/cli/Command";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { connect, requireWorkspace, session } from "../api";

const get = Command.make(
  "get",
  {
    id: Argument.String("id").pipe(
      Argument.withDescription("Workspace id (default: the configured workspace)"),
      Argument.optional,
    ),
  },
  Effect.fn("cli.workspaces.get")(function* ({ id }) {
    const { print, settings } = yield* session();
    const workspace = yield* requireWorkspace(Option.orElse(id, () => settings.workspaceId.value));
    const client = yield* connect(settings);
    const view = yield* client.workspace.current({ params: { workspaceId: workspace } });
    yield* print.value(WorkspaceView)(view);
  }),
).pipe(
  Command.withDescription(
    "Show a workspace. An API key works only with the workspace it was created in.",
  ),
);

export const workspaces = Command.make("workspaces").pipe(
  Command.withDescription("Inspect workspaces."),
  Command.withSubcommands([get]),
);

const lookup = Command.make(
  "lookup",
  { ico: Argument.String("ico").pipe(Argument.withDescription("Company IČO (8 digits)")) },
  Effect.fn("cli.registry.lookup")(function* ({ ico }) {
    const { print, settings } = yield* session();
    const client = yield* connect(settings);
    const result = yield* client.registry.lookupCompany({ params: { ico } });
    yield* print.value(RegistryResult)(result);
  }),
).pipe(Command.withDescription("Look up a Czech company in the ARES registry by IČO."));

export const registry = Command.make("registry").pipe(
  Command.withDescription("Query the company registry (ARES)."),
  Command.withSubcommands([lookup]),
);
