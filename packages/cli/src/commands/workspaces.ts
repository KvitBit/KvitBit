/** `kvitbit workspaces get` and `kvitbit registry lookup`. */
import { CLI_GROUPS } from "@kvitbit/api-contract";
import { RegistryResult, WorkspaceView } from "@kvitbit/domain/contract";
import * as Argument from "effect/cli/Argument";
import * as Command from "effect/cli/Command";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { connect, requireWorkspace, session } from "../api";
import { textArgument } from "../spec";

const { workspaces: workspacesSpec, registry: registrySpec } = CLI_GROUPS;

const get = Command.make(
  workspacesSpec.commands.get.name,
  { id: textArgument(workspacesSpec.commands.get.args.id).pipe(Argument.optional) },
  Effect.fn("cli.workspaces.get")(function* ({ id }) {
    const { print, settings } = yield* session();
    const workspace = yield* id.pipe(
      Option.orElse(() => settings.workspaceId.value),
      requireWorkspace,
    );
    const client = yield* connect(settings);
    const view = yield* client.workspace.current({ params: { workspaceId: workspace } });
    yield* print.value(WorkspaceView)(view);
  }),
).pipe(Command.withDescription(workspacesSpec.commands.get.description));

export const workspaces = Command.make(workspacesSpec.name).pipe(
  Command.withDescription(workspacesSpec.description),
  Command.withSubcommands([get]),
);

const lookup = Command.make(
  registrySpec.commands.lookup.name,
  { ico: textArgument(registrySpec.commands.lookup.args.ico) },
  Effect.fn("cli.registry.lookup")(function* ({ ico }) {
    const { print, settings } = yield* session();
    const client = yield* connect(settings);
    const result = yield* client.registry.lookupCompany({ params: { ico } });
    yield* print.value(RegistryResult)(result);
  }),
).pipe(Command.withDescription(registrySpec.commands.lookup.description));

export const registry = Command.make(registrySpec.name).pipe(
  Command.withDescription(registrySpec.description),
  Command.withSubcommands([lookup]),
);
