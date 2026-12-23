import { ExpenseId } from "@kvitbit/domain/contract";
import * as Schema from "effect/Schema";
import { useLocalSearchParams } from "expo-router";
import { ExpenseDetailScreen } from "../../../../src/features/expenses/expense-detail-screen";
import { ErrorScreen } from "../../../../src/features/shared/error-screen";
import { param } from "../../../../src/navigation/routes";

export default function Route() {
  const params = useLocalSearchParams<{ id?: string; mode?: string; pending?: string }>();
  const rawId = param(params.id) ?? "new";
  const mode = param(params.mode) === "edit" ? "edit" : "view";
  const pending = param(params.pending);
  const key = `${rawId}:${mode}:${pending ?? ""}`;
  if (rawId === "new")
    return (
      <ExpenseDetailScreen key={key} pendingId={pending} expenseId={rawId} initialMode="edit" />
    );
  const id = Schema.decodeOption(ExpenseId)(rawId);
  return id._tag === "Some" ? (
    <ExpenseDetailScreen key={key} expenseId={id.value} initialMode={mode} />
  ) : (
    <ErrorScreen kind="not_found" />
  );
}
