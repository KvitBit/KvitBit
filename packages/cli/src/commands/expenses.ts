/** `kvitbit expenses list|get|create|update|delete`. */
import {
  ExpenseId,
  ExpenseInput,
  ExpensePatch,
  ExpenseSummary,
  ExpenseView,
  Page,
} from "@kvitbit/domain/contract";
import * as Command from "effect/cli/Command";
import * as Flag from "effect/cli/Flag";
import * as Effect from "effect/Effect";
import { decodeId } from "../api";
import { decodeInput, readJson } from "../input";
import {
  idArgument,
  idempotencyHeaders,
  idempotencyKeyFlag,
  ifMatchFlag,
  ifMatchHeaders,
  inputFlag,
  inWorkspace,
  pageFlags,
  pageQuery,
} from "./common";

const expenseId = decodeId(ExpenseId);
const expenseArgument = idArgument("Expense id");

const list = Command.make(
  "list",
  {
    incomplete: Flag.Boolean("incomplete").pipe(
      Flag.withDescription("Only expenses still missing details"),
      Flag.withDefault(false),
    ),
    ...pageFlags,
  },
  Effect.fn("cli.expenses.list")(function* (flags) {
    const { print, client, workspaceId } = yield* inWorkspace();
    const paging = yield* pageQuery(flags);
    const page = yield* client.expenses.list({
      params: { workspaceId },
      query: { incomplete: flags.incomplete ? true : undefined, ...paging },
    });
    yield* print.value(Page(ExpenseSummary))(page);
  }),
).pipe(Command.withDescription("List expenses."));

const get = Command.make(
  "get",
  { id: expenseArgument },
  Effect.fn("cli.expenses.get")(function* ({ id }) {
    const { print, client, workspaceId } = yield* inWorkspace();
    const decoded = yield* expenseId(id);
    const expense = yield* client.expenses.get({ params: { workspaceId, expenseId: decoded } });
    yield* print.value(ExpenseView)(expense);
  }),
).pipe(Command.withDescription("Show an expense."));

const create = Command.make(
  "create",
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
).pipe(Command.withDescription("Record an expense from JSON."));

const update = Command.make(
  "update",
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
).pipe(Command.withDescription("Change the fields given in --input; others keep their value."));

const remove = Command.make(
  "delete",
  { id: expenseArgument, ifMatch: ifMatchFlag },
  Effect.fn("cli.expenses.delete")(function* ({ id, ifMatch }) {
    const { print, client, workspaceId } = yield* inWorkspace();
    const decoded = yield* expenseId(id);
    const headers = yield* ifMatchHeaders(ifMatch);
    yield* client.expenses.remove({ params: { workspaceId, expenseId: decoded }, headers });
    yield* print.done({ id: decoded, deleted: true }, `Deleted expense ${decoded}`);
  }),
).pipe(Command.withDescription("Delete an expense."));

export const expenses = Command.make("expenses").pipe(
  Command.withDescription("Record and manage expenses."),
  Command.withSubcommands([list, get, create, update, remove]),
);
