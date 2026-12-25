import { expect, test } from "bun:test";
import type {
  Intent,
  IntentKind,
  LocalStoreService,
  WriteInput,
  WriteValue,
  Written,
} from "@kvitbit/ui-port/local";
import { KIND_OPS, type KindOps } from "@kvitbit/ui-port/testing";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import type { PageCommand } from "../../src/app/commands";
import * as Expenses from "../../src/page/records/expenses";
import {
  overlayRows,
  type PendingRecord,
  pendingRecords,
} from "../../src/page/records/pending-records";
import * as Price from "../../src/page/records/price-list";
import { ctxFor, WS } from "../support";
import { testLocalStore, testRunApi } from "../support/local-store";

const workspaceId = "0193a000-0000-7000-8000-000000000001";
const scope = { _tag: "Workspace" as const, userId: "user", workspaceId };
const run = <M>(command: PageCommand<M> | undefined, store: Partial<LocalStoreService>) => {
  if (command?._tag !== "Effect") throw new Error("Expected a write command");
  return Effect.runPromise(command.effect.pipe(Effect.provide(testRunApi({ store }))));
};
type Ops<K extends IntentKind> = KindOps<WriteInput<K>, WriteValue<K>>;

const offline = () => {
  const rows: Intent[] = [];
  const inputs: unknown[] = [];
  const write = <K extends IntentKind>(
    kind: K,
    input: WriteInput<K>,
  ): Effect.Effect<Written<K>> => {
    inputs.push({ kind, ...input });
    const ops: Ops<K> = KIND_OPS[kind];
    return ops.encode(input).pipe(
      Effect.orDie,
      Effect.map((payload) => {
        const row: Intent = {
          id: `intent-${rows.length}`,
          kind,
          scope,
          aggregate: "pending:intent-0",
          target: rows.length === 0 ? null : { _tag: "Pending", intentId: "intent-0" },
          requestKey: "key",
          expectedRevision: null,
          payload,
          attempts: 0,
          firstSentAt: null,
          createdAt: 0,
          seq: rows.length,
          state: { _tag: "Queued" },
        };
        rows.push(row);
        return { _tag: "Queued", intent: row };
      }),
    );
  };
  const store: Partial<LocalStoreService> = {
    write,
    outbox: (requested) =>
      Effect.succeed(
        requested._tag === "Workspace" && requested.workspaceId === workspaceId ? rows : [],
      ),
  };
  const restart = (group: "expenses" | "priceList") =>
    pendingRecords({ workspaceId, group })
      .pipe(Stream.runCollect, Effect.provide(testLocalStore(store)), Effect.runPromise)
      .then((snapshots) => snapshots[0] ?? []);
  return { store, inputs, restart, rows };
};

test("a pending price is editable after restart without a fake server revision", async () => {
  const { store, inputs, restart } = offline();
  const route: Price.Route = { _tag: "PriceList", ws: WS };
  const ctx = ctxFor({ route });
  const init = () => Price.init(route, ctx).model;
  let model = Price.update(init(), Price.Message.ClickedNew(), ctx).model;
  model = Price.update(
    model,
    Price.Message.ChangedField({ field: "name", value: "Consulting" }),
    ctx,
  ).model;
  model = Price.update(
    model,
    Price.Message.ChangedField({ field: "unitPrice", value: "123" }),
    ctx,
  ).model;
  const saving = Price.update(model, Price.Message.SubmittedEditor(), ctx);
  expect((await run(saving.commands?.[0], store))._tag).toBe("QueuedItem");
  expect(inputs[0]).toMatchObject({
    kind: "priceList.create",
    requestKey: model.editor?.idempotencyKey,
  });
  model = Price.update(
    init(),
    Price.Message.PendingChanged({ pending: await restart("priceList") }),
    ctx,
  ).model;
  model = Price.update(model, Price.Message.EditPending({ id: "intent-0" }), ctx).model;
  expect(model.editor).toMatchObject({ name: "Consulting", revision: null });
  model = Price.update(
    model,
    Price.Message.ChangedField({ field: "name", value: "Revised" }),
    ctx,
  ).model;
  const edit = Price.update(model, Price.Message.BlurredEditor(), ctx);
  await run(edit.commands?.[0], store);
  expect(inputs[1]).toMatchObject({
    kind: "priceList.update",
    itemId: { pendingIntentId: "intent-0" },
    expectedRevision: null,
  });
  expect(await restart("priceList")).toMatchObject([
    { id: "intent-0", payload: { name: "Revised" } },
  ]);
  expect(await restart("expenses")).toEqual([]);
});

test("expense autosave chains trailing edits and reopens the latest payload after restart", async () => {
  const { store, inputs, restart, rows } = offline();
  const route: Expenses.Route = { _tag: "ExpenseNew", ws: WS };
  const ctx = ctxFor({ route });
  let model = Expenses.init(route, ctx).model;
  model = Expenses.update(
    model,
    Expenses.Message.ChangedExpenseStatus({ status: "incomplete" }),
    ctx,
  ).model;
  const note = (value: string) => Expenses.Message.ChangedEditorField({ field: "note", value });
  model = Expenses.update(model, note("First"), ctx).model;
  const saving = Expenses.update(model, Expenses.Message.BlurredEditor(), ctx);
  const trailing = Expenses.update(saving.model, note("Latest"), ctx);
  const follow = Expenses.update(trailing.model, await run(saving.commands?.[0], store), ctx);
  expect(inputs[0]).toMatchObject({
    kind: "expenses.record",
    requestKey: model.editor?.idempotencyKey,
  });
  await run(follow.commands?.[0], store);
  expect(inputs[1]).toMatchObject({
    kind: "expenses.edit",
    expenseId: { pendingIntentId: "intent-0" },
    expectedRevision: null,
    payload: { note: "Latest" },
  });
  const list: Expenses.Route = { _tag: "Expenses", ws: WS, query: {} };
  const listCtx = ctxFor({ route: list });
  const pending = await restart("expenses");
  const restored = Expenses.update(
    Expenses.init(list, listCtx).model,
    Expenses.Message.PendingChanged({ pending }),
    listCtx,
  );
  model = Expenses.update(
    restored.model,
    Expenses.Message.EditPending({ id: "intent-0" }),
    listCtx,
  ).model;
  expect(model.editor).toMatchObject({ note: "Latest", revision: null });
  const head = rows[0];
  if (head === undefined) throw new Error("Missing create");
  rows[0] = { ...head, state: { _tag: "Stale", reason: "revisionChanged" } };
  expect(await restart("expenses")).toMatchObject([
    { attention: true, payload: { note: "Latest" } },
  ]);
});

test("quick capture waits for a confirmed expense and never queues a separate record", async () => {
  const route: Expenses.Route = { _tag: "ExpenseCapture", ws: WS };
  const ctx = ctxFor({ route });
  const { store, inputs } = offline();
  const selected = Expenses.update(
    Expenses.init(route, ctx).model,
    Expenses.Message.SelectedCaptureFiles({
      files: [new File(["abc"], "receipt.pdf", { type: "application/pdf" })],
    }),
    ctx,
  );
  const reply = await run(selected.commands?.[0], {
    ...store,
    recordForCapture: () => Effect.fail({ _tag: "Offline" }),
  });
  expect(reply._tag).toBe("CaptureFailed");
  expect(inputs).toEqual([]);
  const failed = Expenses.update(selected.model, reply, ctx);
  expect(failed.model.captureJobs[0]?.status).toBe("failed");
  expect(failed.commands ?? []).toEqual([]);
});

test("a server item keeps its revision and cannot be archived while an edit is pending", async () => {
  const { store, inputs } = offline();
  const route: Price.Route = { _tag: "PriceList", ws: WS };
  const ctx = ctxFor({ route });
  const item = {
    id: "server-id",
    revision: 7,
    name: "Service",
    currency: "CZK",
    unitPrice: "100",
    unit: null,
    vat: null,
    description: null,
    archived: false,
  };
  let model = Price.update(
    Price.init(route, ctx).model,
    Price.Message.ClickedEdit({ item }),
    ctx,
  ).model;
  model = Price.update(
    model,
    Price.Message.ChangedField({ field: "unitPrice", value: "200" }),
    ctx,
  ).model;
  const save = Price.update(model, Price.Message.BlurredEditor(), ctx);
  await run(save.commands?.[0], store);
  expect(inputs[0]).toMatchObject({
    kind: "priceList.update",
    itemId: item.id,
    expectedRevision: 7,
  });
  model = Price.update(model, Price.Message.RequestedArchive({ item }), ctx).model;
  model = Price.update(
    model,
    Price.Message.PendingChanged({
      pending: [
        {
          id: item.id,
          revision: 7,
          payload: item,
          attention: true,
          intentIds: ["stale"],
          sync: "attention",
        },
      ],
    }),
    ctx,
  ).model;
  expect(Price.update(model, Price.Message.ConfirmedArchive(), ctx).commands).toBeUndefined();
  expect(model.editor?.unitPrice).toBe("200");
});

test("pending records carry their exact sync phase from the awaited lease (ADR-0018)", async () => {
  const { store, rows } = offline();
  const base = (id: string, seq: number, state: Intent["state"]): Intent => ({
    id,
    kind: "priceList.update",
    scope,
    aggregate: `item:${id}`,
    target: { _tag: "Server", id: `item-${id}` },
    requestKey: id,
    expectedRevision: 1,
    payload: {},
    attempts: 0,
    firstSentAt: null,
    createdAt: 0,
    seq,
    state,
  });
  rows.push(
    base("sending", 1, { _tag: "InFlight", since: 1 }),
    base("deferred", 2, { _tag: "Queued" }),
    base("stale", 3, { _tag: "Stale", reason: "revisionChanged" }),
  );
  const snapshot = await pendingRecords({ workspaceId, group: "priceList" }).pipe(
    Stream.take(1),
    Stream.runCollect,
    Effect.provide(testLocalStore({ ...store, awaited: Effect.succeed(new Set(["sending"])) })),
    Effect.runPromise,
  );
  expect(Arr.map(snapshot[0] ?? [], (row) => [row.id, row.sync])).toEqual([
    ["item-sending", "sending"],
    ["item-deferred", "deferred"],
    ["item-stale", "attention"],
  ]);
});

test("overlayRows keeps one row per id: creates first, edits decorate their confirmed row", () => {
  const pending = (id: string): PendingRecord => ({
    id,
    revision: null,
    payload: {},
    attention: false,
    intentIds: [id],
    sync: "deferred",
  });
  const rows = overlayRows([{ id: "a" }, { id: "b" }], [pending("b"), pending("new")]);
  expect(Arr.map(rows, (row) => [row.id, row.record?.id ?? null, row.pending?.id ?? null])).toEqual(
    [
      ["new", null, "new"],
      ["a", "a", null],
      ["b", "b", "b"],
    ],
  );
});
