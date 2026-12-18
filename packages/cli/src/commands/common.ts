/** Flags and plumbing shared by the Workspace commands. */
import {
  CLI_SHARED_FLAGS,
  EntityTag,
  IdempotencyKey,
  PageQueryFields,
} from "@kvitbit/api-contract";
import * as Flag from "effect/cli/Flag";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Rec from "effect/Record";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import { connect, requireWorkspace, session } from "../api";
import { usageError } from "../errors";
import { decodeFlags } from "../input";
import { intFlag, textFlag } from "../spec";

export const pageFlags = {
  cursor: textFlag(CLI_SHARED_FLAGS.cursor).pipe(Flag.optional),
  limit: intFlag(CLI_SHARED_FLAGS.limit).pipe(Flag.optional),
};

export const inputFlag = textFlag(CLI_SHARED_FLAGS.input);

/**
 * The server rejects a revisioned write without `If-Match` (428), so the flag is required: read
 * the record first and pass the `revision` it shows.
 */
export const ifMatchFlag = textFlag(CLI_SHARED_FLAGS.ifMatch);

const isEntityTag = Schema.is(EntityTag);
const isIdempotencyKey = Schema.is(IdempotencyKey);

/** `--if-match 7` and `--if-match '"7"'` both send the strong tag `"7"`. */
export const ifMatchHeaders = (value: string) => {
  const tag = Str.startsWith('"')(value) ? value : `"${value}"`;
  return isEntityTag(tag)
    ? Effect.succeed({ "if-match": tag })
    : Effect.fail(usageError(`--if-match takes a revision number, got "${value}".`));
};

export const idempotencyKeyFlag = textFlag(CLI_SHARED_FLAGS.idempotencyKey).pipe(Flag.optional);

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
  const { json, print, settings } = yield* session();
  const workspaceId = yield* requireWorkspace(settings.workspaceId.value);
  const client = yield* connect(settings);
  return { json, print, client, workspaceId };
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
