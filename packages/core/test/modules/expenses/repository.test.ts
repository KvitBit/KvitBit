import { expect, test } from "bun:test";
import {
  Conflict,
  CurrencyCode,
  Expenses,
  IsoDate,
  MoneyMath,
  NotFound,
} from "@kvitbit/domain/contract";
import * as BigDecimal from "effect/BigDecimal";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Result from "effect/Result";
import {
  ExpensePayables,
  ExpensePayablesLive,
  ExpenseRecords,
  ExpenseRecordsLive,
  ExpensesRepo,
} from "../../../src/modules/expenses";
import { viewFields } from "../../../src/modules/expenses/model";
import { CoreStore, StoreUnavailable, UniqueViolation } from "../../../src/store/CoreStore";
import { ExpensesRepoMemory } from "../../../src/testing";
import { MemoryTables, WORKSPACE_B, WORKSPACE_A as ws } from "../../helpers";
import { TestCaller } from "../../helpers/callerContext";
import { attachmentFields, bytesOf, czkInput, expenseId, record, scenario } from "./fixtures";

const receipt = Effect.gen(function* () {
  const owner = yield* TestCaller;
  const expenses = yield* Expenses;
  const expense = yield* record(czkInput);
  const id = expenseId(expense);
  const file = yield* expenses.attach(owner, id, {
    name: "receipt.pdf",
    contentType: "application/pdf",
    bytes: bytesOf("%PDF-1.7 receipt"),
  });
  return yield* attachmentFields(file);
});

test("attachment lookup is workspace scoped and view fields omit internal storage details", async () => {
  const exit = await scenario(
    Effect.gen(function* () {
      const file = yield* receipt;
      const repo = yield* ExpensesRepo;
      const row = yield* repo.getAttachment(ws, file.id);
      expect(row).toMatchObject({
        id: file.id,
        expenseId: file.expenseId,
        sha256: file.sha256,
        workspaceId: ws,
      });
      const expense = yield* repo.get(ws, file.expenseId);
      const view = viewFields(expense, [row]);
      expect(view.attachments).toEqual([
        {
          id: file.id,
          expenseId: file.expenseId,
          name: file.name,
          contentType: file.contentType,
          bytes: file.bytes,
          sha256: file.sha256,
          createdAt: file.createdAt,
        },
      ]);
      const missing = NotFound.make({ entity: "Attachment", id: file.id });
      const foreign = yield* Effect.flip(repo.getAttachment(WORKSPACE_B, file.id));
      expect(foreign).toEqual(missing);
      const store = yield* CoreStore;
      const remove = (revision: number) =>
        store.transaction(repo.removeAttachment(ws, file.id, revision));
      const stale = yield* Effect.flip(remove(row.revision + 1));
      expect(stale).toEqual(
        Conflict.make({ reason: "revision_changed", currentRevision: row.revision }),
      );
      yield* remove(row.revision);
      const gone = yield* Effect.flip(remove(row.revision));
      expect(gone).toEqual(missing);
    }),
  );
  expect(exit).toEqual(Exit.succeed(undefined));
});

const outage = StoreUnavailable.make({});
const down = () => Effect.fail(outage);
const offline = Effect.gen(function* () {
  const tables = yield* MemoryTables;
  const failing = Layer.succeed(MemoryTables, {
    collection: (def) => ({
      ...tables.collection(def),
      get: down,
      lock: down,
      list: down,
      find: down,
      findUnique: down,
      remove: down,
    }),
  });
  return yield* ExpensesRepo.pipe(
    Effect.provide(ExpensesRepoMemory.pipe(Layer.provide(failing), Layer.fresh)),
  );
});

test("expense and attachment reads and removals propagate table outages", async () => {
  const exit = await scenario(
    Effect.gen(function* () {
      const { id, expenseId: parentId, sha256 } = yield* receipt;
      const repo = yield* offline;
      const store = yield* CoreStore;
      return [
        yield* Effect.flip(repo.get(ws, parentId)),
        yield* Effect.flip(repo.detail(ws, parentId)),
        yield* Effect.flip(repo.page(ws, { limit: 10 })),
        yield* Effect.flip(repo.attachmentsOf(ws, [parentId])),
        yield* Effect.flip(repo.getAttachment(ws, id)),
        yield* Effect.flip(repo.findAttachment(ws, id)),
        yield* Effect.flip(repo.findAttachmentBySha(ws, parentId, sha256)),
        yield* Effect.flip(store.transaction(repo.removeAttachment(ws, id, 1))),
      ];
    }),
  );
  if (Exit.isFailure(exit)) throw Cause.squash(exit.cause);
  for (const failure of exit.value) expect(failure).toEqual(outage);
});

test("report counts, complete records and payment locks cannot hide storage outages", async () => {
  const exit = await scenario(
    Effect.gen(function* () {
      const saved = yield* record(czkInput);
      const id = expenseId(saved);
      const repo = yield* offline;
      const store = yield* CoreStore;
      const layer = Layer.merge(ExpensePayablesLive, ExpenseRecordsLive).pipe(
        Layer.provide(Layer.succeed(ExpensesRepo, repo)),
        Layer.fresh,
      );
      return yield* Effect.gen(function* () {
        const records = yield* ExpenseRecords;
        const payables = yield* ExpensePayables;
        const range = {
          field: "issuedOn",
          from: IsoDate.make("2026-11-01"),
          to: IsoDate.make("2026-11-30"),
        } as const;
        return [
          yield* Effect.flip(store.transaction(records.complete(ws, range))),
          yield* Effect.flip(store.transaction(records.incompleteCount(ws))),
          yield* Effect.flip(store.transaction(payables.lock(ws, id))),
        ];
      }).pipe(Effect.provide(layer));
    }),
  );
  if (Exit.isFailure(exit)) throw Cause.squash(exit.cause);
  for (const failure of exit.value) expect(failure).toEqual(outage);
});

test("settlement preserves the cause of an impossible locked update failure", async () => {
  const exit = await scenario(
    Effect.gen(function* () {
      const saved = yield* record(czkInput);
      const id = expenseId(saved);
      const repo = yield* ExpensesRepo;
      const store = yield* CoreStore;
      const paid = {
        amount: MoneyMath.make(BigDecimal.fromStringUnsafe("121"), CurrencyCode.make("CZK")),
        payments: 1,
      };
      // A locked expense cannot race or collide with a unique index. Keep the original defect for diagnosis.
      for (const error of [
        Conflict.make({ reason: "revision_changed", currentRevision: 2 }),
        UniqueViolation.make({ collection: "expenses", constraint: "unexpected" }),
      ]) {
        const failing = Layer.succeed(ExpensesRepo, { ...repo, update: () => Effect.fail(error) });
        const payables = yield* ExpensePayables.pipe(
          Effect.provide(ExpensePayablesLive.pipe(Layer.provide(failing), Layer.fresh)),
        );
        const failed = yield* Effect.exit(store.transaction(payables.settle(ws, id, paid)));
        const defect =
          Exit.isFailure(failed) && failed.cause.pipe(Cause.findDefect, Result.getOrUndefined);
        expect(defect).toEqual(error);
      }
      const row = yield* repo.get(ws, id);
      expect(row.payments).toBe(0);
    }),
  );
  expect(exit).toEqual(Exit.succeed(undefined));
});
