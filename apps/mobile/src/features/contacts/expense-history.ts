import type { ContactId, ExpenseId, ExpenseSummary, WorkspaceId } from "@kvitbit/domain/contract";
import { pageQuery, UiError } from "@kvitbit/ui-port/api";
import type { LocalStoreService } from "@kvitbit/ui-port/local";
import * as Effect from "effect/Effect";
import {
  decodeExpenseDetail,
  decodeExpenseSummary,
  type ExpenseDetailData,
} from "../shared/expense-codecs";
import { feedRequest, scanFeedPages } from "../shared/paged-feed";

export type ContactExpense = Pick<
  ExpenseDetailData,
  "id" | "supplierDocumentNumber" | "issuedOn" | "total" | "currency" | "status"
>;

export const loadSupplierExpenses = Effect.fn("loadSupplierExpenses")(function* ({
  store,
  workspaceId,
  contactId,
}: {
  readonly store: LocalStoreService;
  readonly workspaceId: WorkspaceId;
  readonly contactId: ContactId;
}) {
  const expenses: ContactExpense[] = [];
  const seen = new Set<string>();

  yield* scanFeedPages({
    fetchPage: (cursor) =>
      store
        .list({
          collection: "expenses",
          workspaceId,
          query: pageQuery({}, cursor),
          localAll: cursor === null,
        })
        .pipe(Effect.map((listed) => listed.value)),
    visit: Effect.fn("collectExpensePage")(function* (items: ReadonlyArray<ExpenseSummary>) {
      const ids: ExpenseId[] = [];
      for (const item of items) {
        const expense = decodeExpenseSummary(item);
        if (expense === null) return yield* Effect.fail(UiError.unexpected());
        const { id } = expense;
        if (!seen.has(id)) {
          seen.add(id);
          ids.push(id);
        }
      }

      const details = yield* Effect.forEach(
        ids,
        (expenseId) =>
          feedRequest(
            store
              .get({ collection: "expenses", workspaceId, id: expenseId })
              .pipe(Effect.map((got) => got.value)),
          ).pipe(
            Effect.flatMap((view) => {
              const detail = decodeExpenseDetail(view);
              return detail?.id === expenseId
                ? Effect.succeed(detail)
                : Effect.fail(UiError.unexpected());
            }),
            // An expense can be removed between listing it and opening it.
            Effect.catchTag("NotFound", (error) =>
              error.entity === "Expense" && error.id === expenseId
                ? Effect.succeed(null)
                : Effect.fail(error),
            ),
          ),
        { concurrency: 4 },
      );
      for (const detail of details) {
        if (detail?.supplier?.contactId === contactId) {
          const { id, supplierDocumentNumber, issuedOn, total, currency, status } = detail;
          expenses.push({ id, supplierDocumentNumber, issuedOn, total, currency, status });
        }
      }
      return true;
    }),
  });

  return expenses;
});
