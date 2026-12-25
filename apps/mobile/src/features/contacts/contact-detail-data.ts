import type { ContactId, WorkspaceSummary } from "@kvitbit/domain/contract";
import { inWorkspace, Remote as RemoteOps } from "@kvitbit/ui-port/api";
import type { LocalStoreService, OnlineClient } from "@kvitbit/ui-port/local";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { useCallback, useMemo } from "react";
import { useRemote, useScopedStoreRemote } from "../../runtime/api-runtime";
import { pragueTodayIsoDate as pragueToday } from "../shared/dates";
import { parseDocumentSummaries } from "../shared/document-codecs";
import { usePagedFeed } from "../shared/paged-feed";
import { decodeReportView } from "../shared/report-codecs";
import { loadSupplierExpenses } from "./expense-history";
import { canEditContact, parseContactView, summarizeContactReceivables } from "./model";

export function useContactDetailData({
  workspace,
  contactId,
}: {
  readonly workspace: WorkspaceSummary;
  readonly contactId: ContactId | null;
}) {
  const contactRemote = useContactRecord(workspace, contactId);
  const documentsRemote = useContactDocuments(workspace, contactId);
  const receivablesRemote = useContactReceivables(workspace, contactId);
  const expensesRemote = useContactExpenses(workspace, contactRemote);
  const record = contactRemote.state._tag === "Ready" ? contactRemote.state.value : null;
  const editable = canEditContact(workspace, contactId === null ? "new" : record);

  return { contactRemote, documentsRemote, receivablesRemote, expensesRemote, record, editable };
}

function useContactRecord(workspace: WorkspaceSummary, contactId: ContactId | null) {
  return useScopedStoreRemote({
    call: useMemo(
      () =>
        contactId === null
          ? null
          : (store: LocalStoreService) =>
              Effect.map(
                store.get({ collection: "contacts", workspaceId: workspace.id, id: contactId }),
                (got) => parseContactView(got.value),
              ),
      [workspace.id, contactId],
    ),
    workspaceId: workspace.id,
    collections: ["contacts"],
  });
}

function useContactDocuments(workspace: WorkspaceSummary, contactId: ContactId | null) {
  return useScopedStoreRemote({
    call: useMemo(
      () =>
        contactId === null
          ? null
          : (store: LocalStoreService) =>
              Effect.map(
                store.list({
                  collection: "documents",
                  workspaceId: workspace.id,
                  query: { contact: contactId, limit: 10 },
                }),
                (listed) => parseDocumentSummaries(listed.value.items),
              ),
      [workspace.id, contactId],
    ),
    workspaceId: workspace.id,
    collections: ["documents"],
  });
}

function useContactReceivables(workspace: WorkspaceSummary, contactId: ContactId | null) {
  const today = pragueToday();
  return useRemote(
    useMemo(
      () =>
        contactId === null
          ? null
          : (client: OnlineClient) =>
              Effect.map(
                client.reports.run({
                  params: inWorkspace(workspace.id, { report: "receivables" }),
                  query: { from: today, to: today, contactId },
                }),
                (view) => {
                  const report = decodeReportView(view, "receivables");
                  return report.report === "receivables"
                    ? summarizeContactReceivables({ report, contactId })
                    : null;
                },
              ),
      [workspace.id, contactId, today],
    ),
  );
}

function useContactExpenses(
  workspace: WorkspaceSummary,
  contactRemote: ReturnType<typeof useContactRecord>,
) {
  const loadedContactId = Option.getOrNull(RemoteOps.value(contactRemote.state))?.id ?? null;
  const loadExpenses = useCallback(
    (store: LocalStoreService) =>
      loadedContactId === null
        ? Effect.succeed([])
        : loadSupplierExpenses({
            store,
            workspaceId: workspace.id,
            contactId: loadedContactId,
          }),
    [workspace.id, loadedContactId],
  );
  return usePagedFeed({
    load: loadedContactId === null ? null : loadExpenses,
    workspaceId: workspace.id,
    collections: ["expenses"],
  });
}
