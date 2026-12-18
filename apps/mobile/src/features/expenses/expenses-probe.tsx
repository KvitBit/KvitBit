import type { ExpenseId, WorkspaceId } from "@kvitbit/domain/contract";
import type { LocalStoreService } from "@kvitbit/ui-port/local";
import * as Effect from "effect/Effect";
import { useCallback } from "react";
import { useTransfer } from "../../platform/transfer";
import { type ApiRunner, useApi, useScopedStoreRemote } from "../../runtime/api-runtime";

export function CaptureApi({ clients }: { readonly clients: { current?: ApiRunner } }) {
  clients.current = useApi();
  return null;
}

export function ExpensesProbe(props: {
  readonly workspaceId: WorkspaceId;
  readonly onReady: (
    api: ApiRunner,
    transfer: ReturnType<typeof useTransfer>,
    count: number,
  ) => void;
}) {
  const api = useApi();
  const transfer = useTransfer();
  const list = useScopedStoreRemote({
    call: useCallback(
      (store: LocalStoreService) =>
        store
          .list({ collection: "expenses", workspaceId: props.workspaceId, query: {} })
          .pipe(Effect.map((listed) => listed.value)),
      [props.workspaceId],
    ),
    workspaceId: props.workspaceId,
    collections: ["expenses"],
  });
  if (list.state._tag === "Ready") {
    props.onReady(api, transfer, list.state.value.items.length);
  }
  return <span>{list.state._tag}</span>;
}

export function ExpenseRevisionProbe({
  expenseId,
  workspaceId,
}: {
  readonly expenseId: ExpenseId;
  readonly workspaceId: WorkspaceId;
}) {
  const remote = useScopedStoreRemote({
    call: useCallback(
      (store: LocalStoreService) =>
        store
          .get({ collection: "expenses", workspaceId, id: expenseId })
          .pipe(Effect.map((got) => got.value)),
      [expenseId, workspaceId],
    ),
    workspaceId,
    collections: ["expenses"],
  });
  const revision = remote.state._tag === "Ready" ? remote.state.value.revision : "";
  return <span data-testid="expense-revision">{revision}</span>;
}
