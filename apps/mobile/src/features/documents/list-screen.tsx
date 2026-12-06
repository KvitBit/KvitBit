import { canImportData } from "@kvitbit/ui-port/view-models";
/**
 * Documents list screen (`app/w/[ws]/documents/index.tsx`): search, kind/status/settlement/overdue
 * filters, quick create (invoice, proforma, credit note), badges, and tabular currency amounts.
 */

import type {
  DocumentKind,
  DocumentSettlement,
  DocumentStatus,
  Locale,
  WorkspaceSummary,
} from "@kvitbit/domain/contract";
import { cleanFilters, describeError, filterHash } from "@kvitbit/ui-port/api";
import { documentRowTitle, formatDate, formatMoney } from "@kvitbit/ui-port/format";
import { enumKey, type Translator } from "@kvitbit/ui-port/i18n";
import { DocumentListQuery } from "@kvitbit/ui-port/view-models";
import * as Arr from "effect/Array";
import * as EffectRecord from "effect/Record";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import { router, useLocalSearchParams } from "expo-router";
import { FilePlus2, Lock, Plus, Search } from "lucide-react-native";
import type { ReactNode } from "react";
import { useMemo, useState } from "react";
import { View } from "react-native";
import { useI18n } from "../../i18n/i18n-provider";
import { navigate, param } from "../../navigation/routes";
import {
  Badge,
  Banner,
  Button,
  Card,
  type Choice,
  EmptyState,
  ListRow,
  ListSkeleton,
  RemoteView,
  Screen,
  SegmentedChoice,
  SwitchRow,
  TextField,
  useOverlay,
} from "../../ui";
import { useWorkspace } from "../../workspace/workspace-provider";
import { documentStatusBadge, kindBadge, settlementBadge } from "./badges";
import type { DocumentSummaryView } from "./codecs";
import { useDocumentPages } from "./list-pages";

type FilterValue<T extends string> = T | "all";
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

function useDocumentFilters(initialQuery: DocumentListQuery) {
  const [search, setSearch] = useState(initialQuery.text ?? "");
  const [kind, setKind] = useState<FilterValue<DocumentKind>>(initialQuery.kind ?? "all");
  const [status, setStatus] = useState<FilterValue<DocumentStatus>>(initialQuery.status ?? "all");
  const [settlement, setSettlement] = useState<FilterValue<DocumentSettlement>>(
    initialQuery.settlement ?? "all",
  );
  const [overdue, setOverdue] = useState(initialQuery.overdue);
  const [routeFilters, setRouteFilters] = useState(() =>
    cleanFilters({ contact: initialQuery.contact, from: initialQuery.from, to: initialQuery.to }),
  );

  const trimmedSearch = Str.trim(search);

  const query = useMemo<DocumentListQuery>(
    () =>
      cleanFilters({
        ...routeFilters,
        text: trimmedSearch,
        kind: kind === "all" ? undefined : kind,
        status: status === "all" ? undefined : status,
        settlement: settlement === "all" ? undefined : settlement,
        overdue,
      }),
    [routeFilters, trimmedSearch, kind, status, settlement, overdue],
  );
  const hasFilters =
    EffectRecord.keys<string, DocumentListQuery[keyof DocumentListQuery]>(query).length > 0;

  const clearFilters = () => {
    setSearch("");
    setKind("all");
    setStatus("all");
    setSettlement("all");
    setOverdue(undefined);
    setRouteFilters({});
  };

  return {
    query,
    hasFilters,
    clearFilters,
    search,
    setSearch,
    kind,
    setKind,
    status,
    setStatus,
    settlement,
    setSettlement,
    overdue,
    setOverdue,
  };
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
  const {
    query,
    hasFilters,
    clearFilters,
    search,
    setSearch,
    kind,
    setKind,
    status,
    setStatus,
    settlement,
    setSettlement,
    overdue,
    setOverdue,
  } = useDocumentFilters(initialQuery);
  const list = useDocumentPages({ workspaceId: workspace.id, query });
  const canWrite = workspace.role !== "accountant";

  const kindChoices: ReadonlyArray<Choice<FilterValue<DocumentKind>>> = [
    { value: "all", label: t("common.state.all") },
    { value: "invoice", label: t(enumKey({ name: "documentKindPlural", value: "invoice" })) },
    { value: "proforma", label: t(enumKey({ name: "documentKindPlural", value: "proforma" })) },
    {
      value: "payment_tax_document",
      label: t(enumKey({ name: "documentKindPlural", value: "payment_tax_document" })),
    },
    {
      value: "credit_note",
      label: t(enumKey({ name: "documentKindPlural", value: "credit_note" })),
    },
  ];

  const statusChoices: ReadonlyArray<Choice<FilterValue<DocumentStatus>>> = [
    { value: "all", label: t("common.state.all") },
    { value: "draft", label: t(enumKey({ name: "documentStatus", value: "draft" })) },
    { value: "issued", label: t(enumKey({ name: "documentStatus", value: "issued" })) },
    { value: "cancelled", label: t(enumKey({ name: "documentStatus", value: "cancelled" })) },
  ];

  const settlementChoices: ReadonlyArray<Choice<FilterValue<DocumentSettlement>>> = [
    { value: "all", label: t("common.state.all") },
    { value: "unpaid", label: t(enumKey({ name: "settlement", value: "unpaid" })) },
    { value: "partially_paid", label: t(enumKey({ name: "settlement", value: "partially_paid" })) },
    { value: "paid", label: t(enumKey({ name: "settlement", value: "paid" })) },
    { value: "overpaid", label: t(enumKey({ name: "settlement", value: "overpaid" })) },
    { value: "credited", label: t(enumKey({ name: "settlement", value: "credited" })) },
  ];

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

      <Card>
        <TextField
          label={t("common.action.search")}
          placeholder={t("documents.list.search")}
          value={search}
          onChangeText={setSearch}
          testID="documents-search-input"
          trailing={
            search !== "" ? (
              <Button kind="text" label={t("common.action.clear")} onPress={() => setSearch("")} />
            ) : null
          }
        />
        <SegmentedChoice
          label={t("common.field.type")}
          value={kind}
          choices={kindChoices}
          onChange={setKind}
        />
        <SegmentedChoice
          label={t("documents.list.filter.status")}
          value={status}
          choices={statusChoices}
          onChange={setStatus}
        />
        <SegmentedChoice
          label={t("documents.list.filter.settlement")}
          value={settlement}
          choices={settlementChoices}
          onChange={setSettlement}
        />
        <SwitchRow
          label={t("documents.list.filter.overdue")}
          value={overdue === true}
          onChange={(checked) => setOverdue(checked ? true : undefined)}
        />
        {hasFilters ? (
          <View className="items-end">
            <Button kind="text" label={t("common.action.clearFilters")} onPress={clearFilters} />
          </View>
        ) : null}
      </Card>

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
      {list.hasMore ? (
        <Button
          kind="outlined"
          label={t("common.action.loadMore")}
          busy={list.loadingMore}
          disabled={list.refreshing}
          onPress={loadMore}
        />
      ) : null}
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
        label={local({ cs: "Nový dobropis", en: "New credit note" })}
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
      {canImportData(workspace.role) && !workspace.closed ? (
        <Button
          kind="text"
          label={t("settings.nav.importData")}
          onPress={() => navigate({ _tag: "Settings", ws: workspace.slug, section: "importData" })}
        />
      ) : null}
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
          {doc.kind !== "invoice" ? <Badge label={kind.label} tone={kind.tone} /> : null}
          <Badge label={status.label} tone={status.tone} />
          {doc.status === "issued" ? (
            <Badge label={settlement.label} tone={settlement.tone} />
          ) : null}
          {doc.locked ? <Badge label={t("enum.badge.locked")} tone="neutral" /> : null}
        </View>
      }
      onPress={() => navigate({ _tag: "Document", ws: workspaceSlug, id: doc.id, tab: "preview" })}
    />
  );
}
