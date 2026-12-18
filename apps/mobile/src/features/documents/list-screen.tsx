import { canImportData } from "@kvitbit/ui-port/view-models";
/**
 * Documents list screen (`app/w/[ws]/documents/index.tsx`): search, kind/status/settlement/overdue
 * filters, quick create (invoice, proforma, credit note), badges, and tabular currency amounts.
 */

import type { DocumentInput, Locale, WorkspaceSummary } from "@kvitbit/domain/contract";
import {
  cleanFilters,
  describeError,
  filterHash,
  type Remote,
  type UiError,
} from "@kvitbit/ui-port/api";
import { documentRowTitle, formatDate, formatMoney } from "@kvitbit/ui-port/format";
import type { Translator } from "@kvitbit/ui-port/i18n";
import type { LocalSnapshot, LocalStoreService, PendingCreate } from "@kvitbit/ui-port/local";
import { DocumentListQuery } from "@kvitbit/ui-port/view-models";
import * as Arr from "effect/Array";
import * as Schema from "effect/Schema";
import { router, useLocalSearchParams } from "expo-router";
import Lock from "lucide-react-native/icons/lock";
import Plus from "lucide-react-native/icons/plus";
import type { ReactNode } from "react";
import { useCallback } from "react";
import { View } from "react-native";
import { useI18n } from "../../i18n/i18n-provider";
import { navigate, param } from "../../navigation/routes";
import { useScopedStoreRemote } from "../../runtime/api-runtime";
import {
  Badge,
  Banner,
  Button,
  Card,
  EmptyState,
  ListRow,
  ListSkeleton,
  RemoteView,
  Screen,
  Section,
  useOverlay,
} from "../../ui";
import { useWorkspace } from "../../workspace/workspace-provider";
import { documentStatusBadge, kindBadge, settlementBadge } from "./badges";
import type { DocumentSummaryView } from "./codecs";
import { useDocumentFilters } from "./list-filter-state";
import { DocumentFilterBar } from "./list-filters";
import { useDocumentPages } from "./list-pages";
import { DocumentQuickActions } from "./quick-actions";

type DocumentListParams = Partial<Record<keyof DocumentListQuery, string | string[]>>;
type NewDocumentKind = "invoice" | "proforma" | "credit_note";

const readFilter = <S extends Schema.Constraint>(schema: S, raw: string | string[] | undefined) => {
  const value = param(raw);
  return Schema.is(schema)(value) ? value : undefined;
};

export function DocumentsListScreen() {
  const { workspace } = useWorkspace();
  const params = useLocalSearchParams<DocumentListParams>();
  const overdue = param(params.overdue);
  let parsedOverdue: boolean | undefined;
  if (overdue === "true") parsedOverdue = true;
  else if (overdue === "false") parsedOverdue = false;
  const initialQuery = cleanFilters({
    text: param(params.text),
    kind: readFilter(DocumentListQuery.fields.kind, params.kind),
    status: readFilter(DocumentListQuery.fields.status, params.status),
    settlement: readFilter(DocumentListQuery.fields.settlement, params.settlement),
    overdue: parsedOverdue,
    contact: readFilter(DocumentListQuery.fields.contact, params.contact),
    from: readFilter(DocumentListQuery.fields.from, params.from),
    to: readFilter(DocumentListQuery.fields.to, params.to),
  });
  return (
    <DocumentsList
      key={filterHash(initialQuery)}
      workspace={workspace}
      initialQuery={initialQuery}
    />
  );
}

function DocumentsList({
  workspace,
  initialQuery,
}: {
  readonly workspace: WorkspaceSummary;
  readonly initialQuery: DocumentListQuery;
}) {
  const { t, locale, text: resolveText } = useI18n();
  const overlay = useOverlay();
  const filters = useDocumentFilters(initialQuery);
  const { query, hasFilters, clearFilters } = filters;
  const list = useDocumentPages({ workspaceId: workspace.id, query });
  const localSnapshot = useScopedStoreRemote<LocalSnapshot, UiError>({
    call: useCallback((store: LocalStoreService) => store.snapshot(workspace.id), [workspace.id]),
    workspaceId: workspace.id,
    collections: [],
  });
  const canWrite = workspace.role !== "accountant";

  const resultCount =
    list.state._tag === "Ready" && !list.hasMore ? list.state.value.length : undefined;

  const openNew = (newKind: NewDocumentKind) => {
    if (newKind === "credit_note") {
      router.push(`/w/${workspace.slug}/documents/new/credit_note`);
      return;
    }
    navigate({ _tag: "DocumentNew", ws: workspace.slug, kind: newKind });
  };

  return (
    <Screen
      title={t("documents.list.title")}
      onRefresh={list.reload}
      refreshing={list.refreshing}
      actions={
        canWrite ? (
          <Button
            kind="filled"
            icon={Plus}
            label={t("documents.list.new")}
            testID="documents-quick-create-invoice"
            onPress={() => openNew("invoice")}
          />
        ) : null
      }
    >
      {!canWrite && <Banner tone="info" text={t("common.state.readOnlyHint")} />}

      <DocumentFilterBar filters={filters} t={t} resultCount={resultCount} />

      <PendingDraftsIfAny canWrite={canWrite} workspace={workspace} state={localSnapshot.state} />

      <RemoteView
        state={list.state}
        onRetry={list.reload}
        loading={<ListSkeleton rows={5} label={t("common.state.loading")} />}
      >
        {(items) => (
          <DocumentListResults
            items={items}
            workspace={workspace}
            t={t}
            locale={locale}
            canWrite={canWrite && !workspace.closed}
            onActionComplete={list.reload}
            list={list}
            loadMore={() => loadMoreWithToast(list, overlay, resolveText)}
            empty={
              <DocumentListEmpty
                t={t}
                hasFilters={hasFilters}
                clearFilters={clearFilters}
                canWrite={canWrite}
                createInvoice={() => openNew("invoice")}
              />
            }
          />
        )}
      </RemoteView>
    </Screen>
  );
}

function loadMoreWithToast(
  list: ReturnType<typeof useDocumentPages>,
  overlay: ReturnType<typeof useOverlay>,
  resolveText: ReturnType<typeof useI18n>["text"],
) {
  list.loadMore((error) => overlay.toast(resolveText(describeError(error).text)));
}

function PendingDraftsIfAny({
  canWrite,
  workspace,
  state,
}: {
  readonly canWrite: boolean;
  readonly workspace: WorkspaceSummary;
  readonly state: Remote<LocalSnapshot, UiError>;
}) {
  if (!canWrite || state._tag !== "Ready" || state.value.pendingCreates.length === 0) return null;
  return <PendingDrafts workspace={workspace} snapshot={state.value} />;
}

function PendingDrafts({
  workspace,
  snapshot,
}: {
  readonly workspace: WorkspaceSummary;
  readonly snapshot: LocalSnapshot;
}) {
  const { local } = useI18n();
  const pendingDocuments = Arr.filter(snapshot.pendingCreates, isEditablePendingDocument);
  if (pendingDocuments.length === 0) return null;
  return (
    <Section
      title={local({
        cs: "Návrhy čekající na synchronizaci",
        en: "Drafts waiting to sync",
        pl: "Szkice oczekujące na synchronizację",
        sk: "Návrhy čakajúce na synchronizáciu",
        uk: "Чернетки очікують на синхронізацію",
        vi: "Bản nháp đang chờ đồng bộ",
      })}
    >
      <Card density="list">
        {Arr.map(pendingDocuments, (pending) => (
          <ListRow
            key={pending.intentId}
            testID={`pending-document-${pending.intentId}`}
            title={
              pending.input.kind === "invoice"
                ? local({
                    cs: "Návrh faktury",
                    en: "Invoice draft",
                    pl: "Szkic faktury",
                    sk: "Návrh faktúry",
                    uk: "Чернетка рахунку",
                    vi: "Bản nháp hóa đơn",
                  })
                : local({
                    cs: "Návrh zálohové faktury",
                    en: "Proforma draft",
                    pl: "Szkic faktury pro forma",
                    sk: "Návrh zálohovej faktúry",
                    uk: "Чернетка проформи",
                    vi: "Bản nháp hóa đơn tạm tính",
                  })
            }
            subtitle={local({
              cs: "Uloženo v zařízení. Odešle se po připojení.",
              en: "Saved on this device. It will sync when you reconnect.",
              pl: "Zapisano na tym urządzeniu. Synchronizacja nastąpi po połączeniu.",
              sk: "Uložené v zariadení. Synchronizuje sa po pripojení.",
              uk: "Збережено на цьому пристрої. Синхронізується після відновлення з’єднання.",
              vi: "Đã lưu trên thiết bị này. Bản nháp sẽ đồng bộ khi có kết nối.",
            })}
            badge={
              <Badge
                label={local({
                  cs: "Čeká",
                  en: "Waiting",
                  pl: "Oczekuje",
                  sk: "Čaká",
                  uk: "Очікує",
                  vi: "Đang chờ",
                })}
                tone="draft"
              />
            }
            onPress={() =>
              navigate({
                _tag: "DocumentNew",
                ws: workspace.slug,
                kind: pending.input.kind,
                from: { _tag: "Pending", id: pending.intentId },
              })
            }
          />
        ))}
      </Card>
    </Section>
  );
}

type EditablePendingDocument = Extract<PendingCreate, { readonly _tag: "Document" }> & {
  readonly input: DocumentInput & { readonly kind: "invoice" | "proforma" };
};

function isEditablePendingDocument(pending: PendingCreate): pending is EditablePendingDocument {
  return (
    pending._tag === "Document" &&
    (pending.input.kind === "invoice" || pending.input.kind === "proforma")
  );
}

function DocumentListResults({
  items,
  workspace,
  t,
  locale,
  canWrite,
  onActionComplete,
  list,
  loadMore,
  empty,
}: {
  readonly items: ReadonlyArray<DocumentSummaryView>;
  readonly workspace: WorkspaceSummary;
  readonly t: Translator["t"];
  readonly locale: Locale;
  readonly canWrite: boolean;
  readonly onActionComplete: () => void;
  readonly list: Pick<
    ReturnType<typeof useDocumentPages>,
    "hasMore" | "loadingMore" | "refreshing"
  >;
  readonly loadMore: () => void;
  readonly empty: ReactNode;
}) {
  if (items.length === 0) return empty;

  return (
    <View className="gap-3">
      <Card density="list">
        {Arr.map(items, (doc) => (
          <DocumentRow
            key={doc.id}
            doc={doc}
            workspace={workspace}
            t={t}
            locale={locale}
            canWrite={canWrite}
            onActionComplete={onActionComplete}
          />
        ))}
      </Card>
      {list.hasMore && (
        <Button
          kind="outlined"
          label={t("common.action.loadMore")}
          busy={list.loadingMore}
          disabled={list.refreshing}
          onPress={loadMore}
        />
      )}
    </View>
  );
}

function DocumentListEmpty({
  t,
  hasFilters,
  clearFilters,
  canWrite,
  createInvoice,
}: {
  readonly t: Translator["t"];
  readonly hasFilters: boolean;
  readonly clearFilters: () => void;
  readonly canWrite: boolean;
  readonly createInvoice: () => void;
}) {
  const { workspace } = useWorkspace();
  if (hasFilters) {
    return (
      <EmptyState
        title={t("common.state.noMatches")}
        body={t("common.state.noMatchesHint")}
        action={{ label: t("common.action.clearFilters"), onPress: clearFilters }}
      />
    );
  }
  return (
    <View className="items-center">
      <EmptyState
        title={t("documents.list.empty.title")}
        body={t("documents.list.empty.body")}
        {...(canWrite
          ? { action: { label: t("documents.list.empty.cta"), onPress: createInvoice } }
          : {})}
      />
      {canImportData(workspace.role) && !workspace.closed && (
        <Button
          kind="text"
          label={t("settings.nav.importData")}
          onPress={() => navigate({ _tag: "Settings", ws: workspace.slug, section: "importData" })}
        />
      )}
    </View>
  );
}

function DocumentRow({
  doc,
  workspace,
  t,
  locale,
  canWrite,
  onActionComplete,
}: {
  readonly doc: DocumentSummaryView;
  readonly workspace: WorkspaceSummary;
  readonly t: Translator["t"];
  readonly locale: Locale;
  readonly canWrite: boolean;
  readonly onActionComplete: () => void;
}) {
  const status = documentStatusBadge(doc.status, t);
  const settlement = settlementBadge(doc.settlement, doc.overdue, t);
  const kind = kindBadge(doc.kind, t);
  const row = documentRowTitle({
    contactName: doc.contact.name,
    number: doc.number,
    date: formatDate({ locale, date: doc.issuedOn }),
    extraMeta: [`${t("documents.list.column.due")} ${formatDate({ locale, date: doc.dueOn })}`],
    fallbackLabel: t("documents.list.draftNumber"),
  });
  const isIssuedInvoice = doc.kind === "invoice" && doc.status === "issued";
  const canRecordPayment =
    canWrite &&
    isIssuedInvoice &&
    (doc.settlement === "unpaid" || doc.settlement === "partially_paid");
  const canCopyShareLink = !workspace.closed && isIssuedInvoice;
  return (
    <View className="flex-row items-center">
      <View className="min-w-0 flex-1">
        <ListRow
          testID={`document-row-${doc.id}`}
          layout="stacked"
          chevron={!canCopyShareLink}
          title={row.title}
          subtitle={row.meta}
          trailing={formatMoney(locale, doc.total)}
          {...(doc.locked ? { leading: Lock } : {})}
          badge={
            <View className="flex-row flex-wrap gap-1">
              {doc.kind !== "invoice" && <Badge label={kind.label} tone={kind.tone} />}
              <Badge label={status.label} tone={status.tone} />
              {doc.status === "issued" && <Badge label={settlement.label} tone={settlement.tone} />}
              {doc.locked && <Badge label={t("enum.badge.locked")} tone="neutral" />}
            </View>
          }
          onPress={() =>
            navigate({ _tag: "Document", ws: workspace.slug, id: doc.id, tab: "preview" })
          }
        />
      </View>
      <DocumentQuickActions
        documentId={doc.id}
        workspace={workspace}
        invoiceNumber={doc.number}
        canRecordPayment={canRecordPayment}
        canCopyShareLink={canCopyShareLink}
        onActionComplete={onActionComplete}
        testID={`document-quick-actions-${doc.id}`}
      />
    </View>
  );
}
