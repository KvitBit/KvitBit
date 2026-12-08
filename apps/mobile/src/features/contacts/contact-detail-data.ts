import type { ContactId, WorkspaceSummary } from "@kvitbit/domain/contract";
import { inWorkspace, Remote as RemoteOps } from "@kvitbit/ui-port/api";
import type { KvitbitApiClient } from "@kvitbit/ui-port/api/transport";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { useCallback, useMemo } from "react";
import { useRemote } from "../../runtime/api-runtime";
import { parseDocumentSummaries, pragueToday } from "../dashboard/model";
import { usePagedFeed } from "../dashboard/paged-feed";
import { decodeReportView } from "../reports/model";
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
  return useRemote(
    useMemo(
      () =>
        contactId === null
          ? null
          : (client: KvitbitApiClient) =>
              Effect.map(
                client.contacts.get({ params: inWorkspace(workspace.id, { contactId }) }),
                (view) => parseContactView(view),
              ),
      [workspace.id, contactId],
    ),
  );
}

function useContactDocuments(workspace: WorkspaceSummary, contactId: ContactId | null) {
  return useRemote(
    useMemo(
      () =>
        contactId === null
          ? null
          : (client: KvitbitApiClient) =>
              Effect.map(
                client.documents.list({
                  params: inWorkspace(workspace.id),
                  query: { contact: contactId, limit: 10 },
                }),
                (page) => parseDocumentSummaries(page.items),
              ),
      [workspace.id, contactId],
    ),
  );
}

function useContactReceivables(workspace: WorkspaceSummary, contactId: ContactId | null) {
  const today = pragueToday();
  return useRemote(
    useMemo(
      () =>
        contactId === null
          ? null
          : (client: KvitbitApiClient) =>
              Effect.map(
                client.reports.run({
                  params: inWorkspace(workspace.id, { report: "receivables" }),
                  query: { from: today, to: today },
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
    (client: KvitbitApiClient) =>
      loadedContactId === null
        ? Effect.succeed([])
        : loadSupplierExpenses({
            api: client,
            workspaceId: workspace.id,
            contactId: loadedContactId,
          }),
    [workspace.id, loadedContactId],
  );
  return usePagedFeed(loadedContactId === null ? null : loadExpenses);
}
