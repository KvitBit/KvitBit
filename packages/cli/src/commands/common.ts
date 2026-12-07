/** Flags and plumbing shared by the Workspace commands. */
import { EntityTag } from "@kvitbit/api-contract";
import * as Argument from "effect/cli/Argument";
import * as Flag from "effect/cli/Flag";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import { connect, requireWorkspace, session } from "../api";
import { usageError } from "../errors";

export const idArgument = (description: string) =>
  Argument.String("id").pipe(Argument.withDescription(description));

export const pageFlags = {
  cursor: Flag.String("cursor").pipe(
    Flag.withDescription("Continue from the cursor printed by the previous page"),
    Flag.optional,
  ),
  limit: Flag.Int("limit").pipe(Flag.withDescription("Results per page, 1 to 100"), Flag.optional),
};

export const inputFlag = Flag.String("input").pipe(
  Flag.withDescription("Request body as JSON, or @path to read it from a file"),
);

export const ifMatchFlag = Flag.String("if-match").pipe(
  Flag.withDescription("Fail with a conflict unless the record is still at this revision"),
  Flag.optional,
);

const isEntityTag = Schema.is(EntityTag);

/** `--if-match 7` and `--if-match '"7"'` both send the strong tag `"7"`. */
export const ifMatchHeaders = (raw: Option.Option<string>) =>
  Option.match(raw, {
    onNone: () => Effect.succeed({}),
    onSome: (value) => {
      const tag = Str.startsWith('"')(value) ? value : `"${value}"`;
      return isEntityTag(tag)
        ? Effect.succeed({ "if-match": tag })
        : Effect.fail(usageError(`--if-match takes a revision number, got "${value}".`));
    },
  });

/** Session, client and Workspace id for a Workspace command. */
export const inWorkspace = Effect.fn("cli.inWorkspace")(function* () {
  const { print, settings } = yield* session();
  const workspaceId = yield* requireWorkspace(settings.workspaceId.value);
  const client = yield* connect(settings);
  return { print, client, workspaceId };
});

/** Paging query fields from the shared flags. */
export const pageQuery = (flags: {
  readonly cursor: Option.Option<string>;
  readonly limit: Option.Option<number>;
}) => ({
  cursor: Option.getOrUndefined(flags.cursor),
  limit: Option.getOrUndefined(flags.limit),
});
