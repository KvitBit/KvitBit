import type { ContactId, ExpenseSummary, WorkspaceId } from "@kvitbit/domain/contract";
import { pageQuery, UiError } from "@kvitbit/ui-port/api";
import type { LocalStoreService } from "@kvitbit/ui-port/local";
import * as Effect from "effect/Effect";
import { decodeExpenseSummary, type ExpenseSummaryData } from "../shared/expense-codecs";
import { scanFeedPages } from "../shared/paged-feed";

export type ContactExpense = Pick<
  ExpenseSummaryData,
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
          query: pageQuery({ supplierContactId: contactId }, cursor),
          localAll: cursor === null,
        })
        .pipe(Effect.map((listed) => listed.value)),
    visit: Effect.fn("collectExpensePage")(function* (items: ReadonlyArray<ExpenseSummary>) {
      for (const item of items) {
        const expense = decodeExpenseSummary(item);
        if (expense === null) return yield* Effect.fail(UiError.unexpected());
        if (seen.has(expense.id)) continue;
        seen.add(expense.id);
        const { id, supplierDocumentNumber, issuedOn, total, currency, status } = expense;
        expenses.push({ id, supplierDocumentNumber, issuedOn, total, currency, status });
      }
      return true;
    }),
  });

  return expenses;
});
