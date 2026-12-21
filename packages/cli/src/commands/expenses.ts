/** `kvitbit expenses list|get|create|update|delete`. */
import { CLI_GROUPS } from "@kvitbit/api-contract";
import {
  ExpenseId,
  ExpenseInput,
  ExpensePatch,
  ExpenseSummary,
  ExpenseView,
  Page,
} from "@kvitbit/domain/contract";
import * as Command from "effect/cli/Command";
import * as Effect from "effect/Effect";
import { decodeId } from "../api";
import { decodeInput, readJson } from "../input";
import { switchFlag, textArgument } from "../spec";
import {
  idempotencyHeaders,
  idempotencyKeyFlag,
  ifMatchFlag,
  ifMatchHeaders,
  inputFlag,
  inWorkspace,
  pageFlags,
  pageQuery,
} from "./common";

const { commands: spec } = CLI_GROUPS.expenses;
const expenseId = decodeId(ExpenseId);
const expenseArgument = textArgument(spec.get.args.id);

const list = Command.make(
  spec.list.name,
  {
    incomplete: switchFlag(spec.list.flags.incomplete),
    ...pageFlags,
  },
  Effect.fn("cli.expenses.list")(function* (flags) {
    const { print, client, workspaceId } = yield* inWorkspace();
    const paging = yield* pageQuery(flags);
    const page = yield* client.expenses.list({
      params: { workspaceId },
      headers: {},
      query: { incomplete: flags.incomplete ? true : undefined, ...paging },
    });
    yield* print.value(Page(ExpenseSummary))(page);
  }),
).pipe(Command.withDescription(spec.list.description));

const get = Command.make(
  spec.get.name,
  { id: expenseArgument },
  Effect.fn("cli.expenses.get")(function* ({ id }) {
    const { print, client, workspaceId } = yield* inWorkspace();
    const decoded = yield* expenseId(id);
    const expense = yield* client.expenses.get({ params: { workspaceId, expenseId: decoded } });
    yield* print.value(ExpenseView)(expense);
  }),
).pipe(Command.withDescription(spec.get.description));

const create = Command.make(
  spec.create.name,
  { input: inputFlag, idempotencyKey: idempotencyKeyFlag },
  Effect.fn("cli.expenses.create")(function* ({ input, idempotencyKey }) {
    const { print, client, workspaceId } = yield* inWorkspace();
    const headers = yield* idempotencyHeaders(idempotencyKey);
    const raw = yield* readJson(input);
    const payload = yield* decodeInput(ExpenseInput)(raw);
    const expense = yield* client.expenses.record({
      params: { workspaceId },
      headers,
      payload,
    });
    yield* print.value(ExpenseView)(expense);
  }),
).pipe(Command.withDescription(spec.create.description));

const update = Command.make(
  spec.update.name,
  { id: expenseArgument, input: inputFlag, ifMatch: ifMatchFlag },
  Effect.fn("cli.expenses.update")(function* ({ id, input, ifMatch }) {
    const { print, client, workspaceId } = yield* inWorkspace();
    const decoded = yield* expenseId(id);
    const headers = yield* ifMatchHeaders(ifMatch);
    const raw = yield* readJson(input);
    const payload = yield* decodeInput(ExpensePatch)(raw);
    const expense = yield* client.expenses.edit({
      params: { workspaceId, expenseId: decoded },
      headers,
      payload,
    });
    yield* print.value(ExpenseView)(expense);
  }),
).pipe(Command.withDescription(spec.update.description));

const remove = Command.make(
  spec.delete.name,
  { id: expenseArgument, ifMatch: ifMatchFlag },
  Effect.fn("cli.expenses.delete")(function* ({ id, ifMatch }) {
    const { print, client, workspaceId } = yield* inWorkspace();
    const decoded = yield* expenseId(id);
    const headers = yield* ifMatchHeaders(ifMatch);
    yield* client.expenses.remove({ params: { workspaceId, expenseId: decoded }, headers });
    yield* print.done({ id: decoded, deleted: true }, `Deleted expense ${decoded}`);
  }),
).pipe(Command.withDescription(spec.delete.description));

export const expenses = Command.make(CLI_GROUPS.expenses.name).pipe(
  Command.withDescription(CLI_GROUPS.expenses.description),
  Command.withSubcommands([list, get, create, update, remove]),
);
