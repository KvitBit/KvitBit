/** Flags and plumbing shared by the Workspace commands. */
import { EntityTag, IdempotencyKey, PageQueryFields } from "@kvitbit/api-contract";
import * as Argument from "effect/cli/Argument";
import * as Flag from "effect/cli/Flag";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Rec from "effect/Record";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import { connect, requireWorkspace, session } from "../api";
import { usageError } from "../errors";
import { decodeFlags } from "../input";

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

/**
 * The server rejects a revisioned write without `If-Match` (428), so the flag is required: read
 * the record first and pass the `revision` it shows.
 */
export const ifMatchFlag = Flag.String("if-match").pipe(
  Flag.withDescription(
    "Revision the record must still be at (its `revision` field); the write fails if it changed",
  ),
);

const isEntityTag = Schema.is(EntityTag);
const isIdempotencyKey = Schema.is(IdempotencyKey);

/** `--if-match 7` and `--if-match '"7"'` both send the strong tag `"7"`. */
export const ifMatchHeaders = (value: string) => {
  const tag = Str.startsWith('"')(value) ? value : `"${value}"`;
  return isEntityTag(tag)
    ? Effect.succeed({ "if-match": tag })
    : Effect.fail(usageError(`--if-match takes a revision number, got "${value}".`));
};

export const idempotencyKeyFlag = Flag.String("idempotency-key").pipe(
  Flag.withDescription(
    "Retry key (8-128 letters, digits, - or _); a repeat with the same key does not create twice",
  ),
  Flag.optional,
);

/** The `idempotency-key` header when the flag is given. */
export const idempotencyHeaders = (raw: Option.Option<string>) =>
  Option.match(raw, {
    onNone: () => Effect.succeed({}),
    onSome: (key) =>
      isIdempotencyKey(key)
        ? Effect.succeed({ "idempotency-key": key })
        : Effect.fail(
            usageError(
              `--idempotency-key takes 8 to 128 letters, digits, "-" or "_", got "${key}".`,
            ),
          ),
  });

/** Session, client and Workspace id for a Workspace command. */
export const inWorkspace = Effect.fn("cli.inWorkspace")(function* () {
  const { print, settings } = yield* session();
  const workspaceId = yield* requireWorkspace(settings.workspaceId.value);
  const client = yield* connect(settings);
  return { print, client, workspaceId };
});

const PageQuery = Schema.Struct(PageQueryFields);

/** Paging query fields from the shared flags, checked against the API's bounds. */
export const pageQuery = (flags: {
  readonly cursor: Option.Option<string>;
  readonly limit: Option.Option<number>;
}) =>
  decodeFlags(PageQuery)(
    Rec.getSomes<string, Schema.Json>({ cursor: flags.cursor, limit: flags.limit }),
  );
