/** `kvitbit bank-movements list|get|allocate|ignore|ignore-remainder|reopen`. */
import {
  AllocateBankMovementPayload,
  CLI_GROUPS,
  type CliFlagSpec,
  IgnoreBankMovementPayload,
  PageQueryFields,
} from "@kvitbit/api-contract";
import {
  BankAccountId,
  BankMovementDirection,
  BankMovementId,
  BankMovementStatus,
  BankMovementSummary,
  BankMovementView,
  Page,
} from "@kvitbit/domain/contract";
import * as Command from "effect/cli/Command";
import * as Flag from "effect/cli/Flag";
import * as Effect from "effect/Effect";
import type * as Option from "effect/Option";
import * as Rec from "effect/Record";
import * as Schema from "effect/Schema";
import { decodeId } from "../api";
import { decodeFlags, decodeInput, readJson } from "../input";
import { textArgument, textFlag } from "../spec";
import {
  idempotencyHeaders,
  idempotencyKeyFlag,
  ifMatchFlag,
  ifMatchHeaders,
  inputFlag,
  inWorkspace,
  pageFlags,
} from "./common";

const { commands: spec } = CLI_GROUPS.bankMovements;
const movementId = decodeId(BankMovementId);
const movementArgument = textArgument(spec.get.args.id);

const text = (flag: CliFlagSpec) => textFlag(flag).pipe(Flag.optional);

const ListQuery = Schema.Struct({
  status: Schema.optional(BankMovementStatus),
  direction: Schema.optional(BankMovementDirection),
  bankAccountId: Schema.optional(BankAccountId),
  search: Schema.optional(Schema.String),
  ...PageQueryFields,
});

const ignorePayload = (reason: Option.Option<string>) =>
  decodeFlags(IgnoreBankMovementPayload)(Rec.getSomes<string, Schema.Json>({ reason }));

const listFlags = spec.list.flags;
const list = Command.make(
  spec.list.name,
  {
    status: Flag.Literals(listFlags.status.name, BankMovementStatus.literals).pipe(
      Flag.withDescription(listFlags.status.description),
      Flag.optional,
    ),
    direction: Flag.Literals(listFlags.direction.name, BankMovementDirection.literals).pipe(
      Flag.withDescription(listFlags.direction.description),
      Flag.optional,
    ),
    bankAccount: text(listFlags.bankAccount),
    search: text(listFlags.search),
    ...pageFlags,
  },
  Effect.fn("cli.bankMovements.list")(function* (flags) {
    const { print, client, workspaceId } = yield* inWorkspace();
    const filters: Readonly<Record<string, Option.Option<Schema.Json>>> = {
      status: flags.status,
      direction: flags.direction,
      bankAccountId: flags.bankAccount,
      search: flags.search,
      cursor: flags.cursor,
      limit: flags.limit,
    };
    const query = yield* decodeFlags(ListQuery)(Rec.getSomes(filters));
    const page = yield* client.bankMovements.list({ params: { workspaceId }, headers: {}, query });
    yield* print.value(Page(BankMovementSummary))(page);
  }),
).pipe(Command.withDescription(spec.list.description));

const get = Command.make(
  spec.get.name,
  { id: movementArgument },
  Effect.fn("cli.bankMovements.get")(function* ({ id }) {
    const { print, client, workspaceId } = yield* inWorkspace();
    const movement = yield* client.bankMovements.get({
      params: { workspaceId, movementId: yield* movementId(id) },
    });
    yield* print.value(BankMovementView)(movement);
  }),
).pipe(Command.withDescription(spec.get.description));

const allocate = Command.make(
  spec.allocate.name,
  {
    id: movementArgument,
    input: inputFlag,
    ifMatch: ifMatchFlag,
    idempotencyKey: idempotencyKeyFlag,
  },
  Effect.fn("cli.bankMovements.allocate")(function* ({ id, input, ifMatch, idempotencyKey }) {
    const { print, client, workspaceId } = yield* inWorkspace();
    const decoded = yield* movementId(id);
    const revision = yield* ifMatchHeaders(ifMatch);
    const retry = yield* idempotencyHeaders(idempotencyKey);
    const raw = yield* readJson(input);
    const payload = yield* decodeInput(AllocateBankMovementPayload)(raw);
    const movement = yield* client.bankMovements.allocate({
      params: { workspaceId, movementId: decoded },
      headers: { ...revision, ...retry },
      payload,
    });
    yield* print.value(BankMovementView)(movement);
  }),
).pipe(Command.withDescription(spec.allocate.description));

const ignore = Command.make(
  spec.ignore.name,
  { id: movementArgument, reason: text(spec.ignore.flags.reason), ifMatch: ifMatchFlag },
  Effect.fn("cli.bankMovements.ignore")(function* ({ id, reason, ifMatch }) {
    const { print, client, workspaceId } = yield* inWorkspace();
    const decoded = yield* movementId(id);
    const headers = yield* ifMatchHeaders(ifMatch);
    const payload = yield* ignorePayload(reason);
    const movement = yield* client.bankMovements.ignore({
      params: { workspaceId, movementId: decoded },
      headers,
      payload,
    });
    yield* print.value(BankMovementView)(movement);
  }),
).pipe(Command.withDescription(spec.ignore.description));

const ignoreRemainder = Command.make(
  spec.ignoreRemainder.name,
  {
    id: movementArgument,
    reason: text(spec.ignoreRemainder.flags.reason),
    ifMatch: ifMatchFlag,
  },
  Effect.fn("cli.bankMovements.ignoreRemainder")(function* ({ id, reason, ifMatch }) {
    const { print, client, workspaceId } = yield* inWorkspace();
    const decoded = yield* movementId(id);
    const headers = yield* ifMatchHeaders(ifMatch);
    const payload = yield* ignorePayload(reason);
    const movement = yield* client.bankMovements.ignoreRemainder({
      params: { workspaceId, movementId: decoded },
      headers,
      payload,
    });
    yield* print.value(BankMovementView)(movement);
  }),
).pipe(Command.withDescription(spec.ignoreRemainder.description));

const reopen = Command.make(
  spec.reopen.name,
  { id: movementArgument, ifMatch: ifMatchFlag },
  Effect.fn("cli.bankMovements.reopen")(function* ({ id, ifMatch }) {
    const { print, client, workspaceId } = yield* inWorkspace();
    const decoded = yield* movementId(id);
    const headers = yield* ifMatchHeaders(ifMatch);
    const movement = yield* client.bankMovements.reopen({
      params: { workspaceId, movementId: decoded },
      headers,
    });
    yield* print.value(BankMovementView)(movement);
  }),
).pipe(Command.withDescription(spec.reopen.description));

export const bankMovements = Command.make(CLI_GROUPS.bankMovements.name).pipe(
  Command.withDescription(CLI_GROUPS.bankMovements.description),
  Command.withSubcommands([list, get, allocate, ignore, ignoreRemainder, reopen]),
);
