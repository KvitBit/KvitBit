import { canImportData } from "@kvitbit/ui-port/view-models";
/**
 * Documents list screen (`app/w/[ws]/documents/index.tsx`): search, kind/status/settlement/overdue
 * filters, quick create (invoice, proforma, credit note), badges, and tabular currency amounts.
 */

import type { Locale, WorkspaceSummary } from "@kvitbit/domain/contract";
import { cleanFilters, describeError, filterHash } from "@kvitbit/ui-port/api";
import { documentRowTitle, formatDate, formatMoney } from "@kvitbit/ui-port/format";
import type { Translator } from "@kvitbit/ui-port/i18n";
import { DocumentListQuery } from "@kvitbit/ui-port/view-models";
import * as Arr from "effect/Array";
import * as Schema from "effect/Schema";
import { router, useLocalSearchParams } from "expo-router";
import { FilePlus2, Lock, Plus, Search } from "lucide-react-native";
import type { ReactNode } from "react";
import { View } from "react-native";
import { useI18n } from "../../i18n/i18n-provider";
import { navigate, param } from "../../navigation/routes";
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
  useOverlay,
} from "../../ui";
import { useWorkspace } from "../../workspace/workspace-provider";
import { documentStatusBadge, kindBadge, settlementBadge } from "./badges";
import type { DocumentSummaryView } from "./codecs";
import { useDocumentFilters } from "./list-filter-state";
import { DocumentFilterBar } from "./list-filters";
import { useDocumentPages } from "./list-pages";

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
  const initialQuery = cleanFilters({
    text: param(params.text),
    kind: readFilter(DocumentListQuery.fields.kind, params.kind),
    status: readFilter(DocumentListQuery.fields.status, params.status),
    settlement: readFilter(DocumentListQuery.fields.settlement, params.settlement),
    overdue: overdue === "true" ? true : overdue === "false" ? false : undefined,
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
  const { t, locale, local, text: resolveText } = useI18n();
  const overlay = useOverlay();
  const filters = useDocumentFilters(initialQuery);
  const { query, hasFilters, clearFilters } = filters;
  const list = useDocumentPages({ workspaceId: workspace.id, query });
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
      <DocumentCreateActions canWrite={canWrite} openNew={openNew} t={t} local={local} />

      <DocumentFilterBar filters={filters} t={t} resultCount={resultCount} />

      <RemoteView
        state={list.state}
        onRetry={list.reload}
        loading={<ListSkeleton rows={5} label={t("common.state.loading")} />}
      >
        {(items) => (
          <DocumentListResults
            items={items}
            workspaceSlug={workspace.slug}
            t={t}
            locale={locale}
            list={list}
            loadMore={() =>
              list.loadMore((error) => overlay.toast(resolveText(describeError(error).text)))
            }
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

function DocumentListResults({
  items,
  workspaceSlug,
  t,
  locale,
  list,
  loadMore,
  empty,
}: {
  readonly items: ReadonlyArray<DocumentSummaryView>;
  readonly workspaceSlug: WorkspaceSummary["slug"];
  readonly t: Translator["t"];
  readonly locale: Locale;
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
          <DocumentRow key={doc.id} doc={doc} workspaceSlug={workspaceSlug} t={t} locale={locale} />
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

function DocumentCreateActions({
  canWrite,
  openNew,
  t,
  local,
}: {
  readonly canWrite: boolean;
  readonly openNew: (kind: NewDocumentKind) => void;
  readonly t: Translator["t"];
  readonly local: ReturnType<typeof useI18n>["local"];
}) {
  if (!canWrite) return <Banner tone="info" text={t("common.state.readOnlyHint")} />;
  return (
    <View className="flex-row flex-wrap gap-2">
      <Button
        kind="tonal"
        icon={FilePlus2}
        label={t("documents.list.new")}
        testID="documents-create-invoice"
        onPress={() => openNew("invoice")}
      />
      <Button
        kind="outlined"
        icon={FilePlus2}
        label={t("documents.list.newProforma")}
        testID="documents-create-proforma"
        onPress={() => openNew("proforma")}
      />
      <Button
        kind="outlined"
        icon={FilePlus2}
        label={local({
          cs: "Nový dobropis",
          en: "New credit note",
          pl: "Nowa faktura korygująca",
          sk: "Nový opravný daňový doklad",
          uk: "Новий коригувальний податковий документ",
          vi: "Hóa đơn điều chỉnh mới",
        })}
        testID="documents-create-credit-note"
        onPress={() => openNew("credit_note")}
      />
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
  workspaceSlug,
  t,
  locale,
}: {
  readonly doc: DocumentSummaryView;
  readonly workspaceSlug: WorkspaceSummary["slug"];
  readonly t: Translator["t"];
  readonly locale: Locale;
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
  return (
    <ListRow
      testID={`document-row-${doc.id}`}
      title={row.title}
      subtitle={row.meta}
      trailing={formatMoney(locale, doc.total)}
      leading={doc.locked ? Lock : Search}
      badge={
        <View className="flex-row flex-wrap justify-end gap-1">
          {doc.kind !== "invoice" && <Badge label={kind.label} tone={kind.tone} />}
          <Badge label={status.label} tone={status.tone} />
          {doc.status === "issued" && <Badge label={settlement.label} tone={settlement.tone} />}
          {doc.locked && <Badge label={t("enum.badge.locked")} tone="neutral" />}
        </View>
      }
      onPress={() => navigate({ _tag: "Document", ws: workspaceSlug, id: doc.id, tab: "preview" })}
    />
  );
}
