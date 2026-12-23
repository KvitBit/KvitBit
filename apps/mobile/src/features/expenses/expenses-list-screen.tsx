import type { ExpenseId, ExpenseSummary, WorkspaceSummary } from "@kvitbit/domain/contract";
import { err, type Remote, Remote as RemoteOps, UiError } from "@kvitbit/ui-port/api";
import { formatDate, formatMoney, parseIsoDate } from "@kvitbit/ui-port/format";
import type { RecordSyncState } from "@kvitbit/ui-port/local";
import { canWriteWorkspace } from "@kvitbit/ui-port/view-models";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import * as Str from "effect/String";
import Camera from "lucide-react-native/icons/camera";
import Paperclip from "lucide-react-native/icons/paperclip";
import Plus from "lucide-react-native/icons/plus";
import Receipt from "lucide-react-native/icons/receipt";
import {
  type Dispatch,
  type SetStateAction,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { View } from "react-native";
import { useI18n } from "../../i18n/i18n-provider";
import { navigate } from "../../navigation/routes";
import { type ApiRunner, useApi, useStoreChanges } from "../../runtime/api-runtime";
import { fromMobilePromise } from "../../runtime/request-intent";
import {
  Badge,
  type BadgeTone,
  Button,
  EmptyState,
  IconButton,
  ListRow,
  ListSkeleton,
  RemoteView,
  Screen,
  Section,
  SegmentedChoice,
  Text,
  TextField,
} from "../../ui";
import { useWorkspace } from "../../workspace/workspace-provider";
import { SyncGlyph } from "../shared/sync-glyph";
import { runFeatureEffect } from "../shared/ui-effect";
import {
  type OverlaidRow,
  overlayRows,
  type PendingRecordsState,
  usePendingRecords,
} from "../shared/use-pending-records";
import {
  decodeExpenseSummary,
  type ExpenseFilterState,
  type ExpenseSettlement,
  type ExpenseStatusFilter,
  type ExpenseSummaryData,
  extractCategories,
  filterExpenses,
} from "./model";
import { PendingCaptures, PendingExpenseRow } from "./pending-expenses";

const settlementTone = (s: ExpenseSettlement): BadgeTone => {
  switch (s) {
    case "paid":
      return "success";
    case "partially_paid":
      return "warning";
    case "overpaid":
      return "info";
    case "unpaid":
      return "neutral";
  }
};

export function ExpensesListScreen(props: {
  readonly initialIncomplete?: boolean;
  readonly initialSearch?: string;
}) {
  const { workspace } = useWorkspace();
  const writable = canWriteWorkspace(workspace);
  const pending = usePendingRecords({ workspaceId: workspace.id, collection: "expenses" });
  const { t } = useI18n();
  const {
    remote,
    loadMore,
    extraPages,
    loadedPages,
    nextCursor,
    loadingMore,
    handleRefresh,
    handleStatusChange,
    statusFilter,
  } = useExpensePages(workspace.id, props.initialIncomplete);
  const [categoryFilter, setCategoryFilter] = useState<string | null>(null);
  const [search, setSearch] = useState(props.initialSearch ?? "");

  const openCapture = useCallback(() => {
    if (!writable) return;
    navigate({ _tag: "ExpenseCapture", ws: workspace.slug });
  }, [workspace.slug, writable]);

  const openNew = useCallback(() => {
    if (!writable) return;
    navigate({ _tag: "ExpenseNew", ws: workspace.slug });
  }, [workspace.slug, writable]);

  const openDetail = useCallback(
    (id: ExpenseId) => {
      navigate({ _tag: "Expense", ws: workspace.slug, id, mode: "view" });
    },
    [workspace.slug],
  );

  return (
    <Screen
      title={t("expenses.list.title")}
      onRefresh={handleRefresh}
      refreshing={
        remote.state._tag === "Loading" ||
        (remote.state._tag === "Ready" && remote.state.refreshing)
      }
      actions={
        writable ? (
          <>
            <IconButton icon={Camera} label={t("expenses.capture.title")} onPress={openCapture} />
            <IconButton icon={Plus} label={t("expenses.list.new")} onPress={openNew} />
          </>
        ) : null
      }
    >
      <View className="gap-3">
        <TextField
          label={t("common.field.search")}
          placeholder={t("expenses.list.search")}
          value={search}
          onChangeText={setSearch}
          testID="expenses-search"
        />
        <ExpenseStatusChoice status={statusFilter} onChange={handleStatusChange} />
      </View>

      <PendingCaptures />
      <RemoteView
        state={remote.state}
        onRetry={handleRefresh}
        loading={<ListSkeleton rows={5} label={t("common.state.loading")} />}
      >
        {(page) => (
          <ExpenseListPage
            pending={pending}
            page={page}
            extraPages={extraPages}
            loadedPages={loadedPages}
            nextCursor={nextCursor}
            loadingMore={loadingMore}
            filters={{ status: statusFilter, category: categoryFilter, search }}
            writable={writable}
            openCapture={openCapture}
            openDetail={openDetail}
            workspace={workspace}
            onCategoryChange={setCategoryFilter}
            onClear={() => {
              setSearch("");
              setCategoryFilter(null);
              handleStatusChange("all");
            }}
            loadMore={loadMore}
          />
        )}
      </RemoteView>

      <View className="flex-row flex-wrap gap-2">
        <Button
          kind="tonal"
          icon={Camera}
          label={t("expenses.capture.title")}
          onPress={openCapture}
        />
        <Button kind="outlined" icon={Plus} label={t("expenses.list.new")} onPress={openNew} />
      </View>
      <ExpenseSearchLabel search={search} />
    </Screen>
  );
}

function useExpensePages(
  workspaceId: WorkspaceSummary["id"],
  initialIncomplete: boolean | undefined,
) {
  const api = useApi();
  const [statusFilter, setStatusFilter] = useState<ExpenseStatusFilter>(
    initialIncomplete === true ? "incomplete" : "all",
  );
  const scope = useMemo<ExpensePageScope>(
    () => ({ api, workspaceId, statusFilter, key: `${workspaceId}:${statusFilter}` }),
    [api, statusFilter, workspaceId],
  );
  const pages = useExpensePageState(scope);
  const handleRefresh = useExpensePageRefresh(scope, pages.sessionRef, pages.publishers);
  const loadMore = useExpensePageLoadMore(scope, pages.sessionRef, pages.publishers);
  const handleStatusChange = useCallback((next: ExpenseStatusFilter) => setStatusFilter(next), []);

  return {
    ...pages,
    remote: { state: pages.remoteState },
    loadMore,
    handleRefresh,
    handleStatusChange,
    statusFilter,
  };
}

interface ExpensePageScope {
  readonly api: ApiRunner;
  readonly workspaceId: WorkspaceSummary["id"];
  readonly statusFilter: ExpenseStatusFilter;
  readonly key: string;
}

function useExpensePageState(scope: ExpensePageScope) {
  const [remoteState, setRemoteState] = useState<Remote<ExpensePageValue>>(() =>
    RemoteOps.load(RemoteOps.idle),
  );
  const [extraPages, setExtraPages] = useState<ReadonlyArray<ExpenseSummaryData>>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loadedPages, setLoadedPages] = useState(1);
  const [loadingMore, setLoadingMore] = useState(false);
  const sessionRef = useRef<ExpensePageSession | null>(null);
  const publishers = useMemo(
    () => ({
      setRemoteState,
      setExtraPages,
      setNextCursor,
      setLoadedPages,
      setLoadingMore,
    }),
    [],
  );

  useEffect(() => {
    const session: ExpensePageSession = {
      ...scope,
      active: true,
      loadedPages: 1,
      generation: 0,
      nextCursor: null,
      loadingMore: false,
    };
    sessionRef.current = session;
    setRemoteState(RemoteOps.load(RemoteOps.idle));
    setExtraPages([]);
    setNextCursor(null);
    setLoadedPages(1);
    setLoadingMore(false);
    runFeatureEffect(refreshExpensePages(session, publishers));
    return () => {
      session.active = false;
    };
  }, [scope, publishers]);

  return {
    remoteState,
    extraPages,
    nextCursor,
    loadedPages,
    loadingMore,
    sessionRef,
    publishers,
  };
}

function useExpensePageRefresh(
  scope: ExpensePageScope,
  sessionRef: { readonly current: ExpensePageSession | null },
  publishers: ExpensePagePublishers,
) {
  const refresh = useCallback(() => {
    const session = sessionRef.current;
    if (session === null) return;
    if (!session.active) return;
    if (session.key !== scope.key) return;
    runFeatureEffect(refreshExpensePages(session, publishers));
  }, [publishers, scope.key, sessionRef]);

  useStoreChanges({
    filter: { workspaceId: scope.workspaceId, collections: ["expenses"] },
    onChange: refresh,
  });

  return refresh;
}

function useExpensePageLoadMore(
  scope: ExpensePageScope,
  sessionRef: { readonly current: ExpensePageSession | null },
  publishers: ExpensePagePublishers,
) {
  return useCallback(
    (cursor: string) => {
      const session = sessionRef.current;
      if (session === null) return;
      if (!session.active) return;
      if (session.key !== scope.key) return;
      if (session.nextCursor !== cursor || session.loadingMore) return;
      session.loadingMore = true;
      publishers.setLoadingMore(true);
      runFeatureEffect(refreshExpensePages(session, publishers));
    },
    [publishers, scope.key, sessionRef],
  );
}

interface ExpensePageValue {
  readonly stale?: boolean;
  readonly items: ReadonlyArray<ExpenseSummary>;
  readonly nextCursor: string | null;
}

interface ExpensePageSession {
  readonly api: ApiRunner;
  readonly workspaceId: WorkspaceSummary["id"];
  readonly statusFilter: ExpenseStatusFilter;
  readonly key: string;
  active: boolean;
  generation: number;
  loadedPages: number;
  nextCursor: string | null;
  loadingMore: boolean;
}

interface ExpensePagePublishers {
  readonly setRemoteState: Dispatch<SetStateAction<Remote<ExpensePageValue>>>;
  readonly setExtraPages: Dispatch<SetStateAction<ReadonlyArray<ExpenseSummaryData>>>;
  readonly setNextCursor: Dispatch<SetStateAction<string | null>>;
  readonly setLoadedPages: Dispatch<SetStateAction<number>>;
  readonly setLoadingMore: Dispatch<SetStateAction<boolean>>;
}

const expensePageQuery = (status: ExpenseStatusFilter, cursor: string | null) =>
  cursor === null ? incompleteQuery(status) : { ...incompleteQuery(status), cursor };

const readExpensePage = (session: ExpensePageSession, cursor: string | null) =>
  session.api.store((store) =>
    store.list({
      collection: "expenses",
      workspaceId: session.workspaceId,
      query: expensePageQuery(session.statusFilter, cursor),
      localAll: cursor === null,
    }),
  );

const currentExpenseRead = (session: ExpensePageSession, generation: number) =>
  session.active && session.generation === generation;

const refreshExpensePages = Effect.fn("ExpenseList.refreshPages")(function* (
  session: ExpensePageSession,
  publish: ExpensePagePublishers,
): Effect.fn.Return<void> {
  session.generation += 1;
  const generation = session.generation;
  // A cache event can supersede an in-flight append. Keep the requested depth
  // until the newest read settles, rebuilding cursors from the current first page.
  const targetPages = session.loadedPages + Number(session.loadingMore);
  const finish = () => {
    session.loadingMore = false;
    publish.setLoadingMore(false);
  };
  publish.setRemoteState((current) => RemoteOps.load(current));
  const first = yield* fromMobilePromise(() => readExpensePage(session, null)).pipe(
    Effect.orElseSucceed(() => err(UiError.unexpected())),
  );
  if (!currentExpenseRead(session, generation)) return;
  if (first._tag === "Err") {
    finish();
    publish.setRemoteState((current) => RemoteOps.fromResult(current, first));
    return;
  }

  const extras: Array<ExpenseSummaryData> = [];
  let cursor = first.value.value.nextCursor;
  let stale = first.value.stale === true;
  let pageCount = 1;
  while (pageCount < targetPages && cursor !== null) {
    const currentCursor = cursor;
    const next = yield* fromMobilePromise(() => readExpensePage(session, currentCursor)).pipe(
      Effect.orElseSucceed(() => err(UiError.unexpected())),
    );
    if (!currentExpenseRead(session, generation)) return;
    if (next._tag === "Err") {
      finish();
      publish.setRemoteState((current) => RemoteOps.fromResult(current, next));
      return;
    }
    extras.push(...decodeExpensePage(next.value.value.items));
    cursor = next.value.value.nextCursor;
    stale ||= next.value.stale === true;
    pageCount += 1;
  }

  finish();
  session.loadedPages = pageCount;
  session.nextCursor = cursor;
  publish.setRemoteState(RemoteOps.ready({ ...first.value.value, stale }));
  publish.setExtraPages(extras);
  publish.setNextCursor(cursor);
  publish.setLoadedPages(pageCount);
});

function incompleteQuery(status: ExpenseStatusFilter) {
  return status === "incomplete" ? { incomplete: true } : {};
}

function decodeExpensePage(items: readonly ExpenseSummary[]) {
  return Arr.filterMap(items, (item) =>
    Result.fromNullishOr(decodeExpenseSummary(item), () => undefined),
  );
}

function ExpenseStatusChoice({
  status,
  onChange,
}: {
  readonly status: ExpenseStatusFilter;
  readonly onChange: (status: ExpenseStatusFilter) => void;
}) {
  const { t } = useI18n();
  return (
    <SegmentedChoice
      value={status}
      onChange={onChange}
      choices={[
        { value: "all", label: t("common.state.all") },
        { value: "complete", label: t("enum.expenseStatus.complete") },
        { value: "incomplete", label: t("enum.expenseStatus.incomplete") },
      ]}
    />
  );
}

interface ExpenseListPageProps {
  readonly pending: PendingRecordsState;
  readonly workspace: WorkspaceSummary;
  readonly page: ExpensePageValue;
  readonly extraPages: readonly ExpenseSummaryData[];
  readonly loadedPages: number;
  readonly nextCursor: string | null;
  readonly loadingMore: boolean;
  readonly filters: ExpenseFilterState;
  readonly writable: boolean;
  readonly openCapture: () => void;
  readonly openDetail: (expenseId: ExpenseId) => void;
  readonly onCategoryChange: (category: string | null) => void;
  readonly onClear: () => void;
  readonly loadMore: (cursor: string) => void;
}

function ExpenseListPage(props: ExpenseListPageProps) {
  const { page, extraPages, loadedPages, nextCursor, filters } = props;
  const { t } = useI18n();
  const allItems = useMemo(
    () => [...decodeExpensePage(page.items), ...extraPages],
    [page.items, extraPages],
  );
  const cursor = loadedPages > 1 ? nextCursor : page.nextCursor;
  const complete = cursor === null && page.stale !== true;
  // Pending edits decorate their rows in place; offline creates are rows of their own (L2).
  const rows = overlayRows({ records: filterExpenses(allItems, filters), pending: props.pending });
  const creates = Arr.filter(rows, (row) => row.record === null).length;
  if (
    complete &&
    allItems.length === 0 &&
    creates === 0 &&
    Str.trim(filters.search) === "" &&
    filters.category === null
  ) {
    const action = { label: t("expenses.capture.title"), onPress: props.openCapture };
    return (
      <EmptyState
        title={t("expenses.list.empty.title")}
        body={t("expenses.list.empty.mobile")}
        {...(props.writable ? { action } : {})}
      />
    );
  }
  return (
    <>
      <ExpenseCategoryChoice
        categories={extractCategories(allItems)}
        category={filters.category}
        onChange={props.onCategoryChange}
      />
      {(complete || rows.length > 0) && (
        <ExpenseListResults
          rows={rows}
          workspace={props.workspace}
          writable={props.writable}
          onClear={props.onClear}
          openDetail={props.openDetail}
        />
      )}
      <ExpenseLoadMore cursor={cursor} busy={props.loadingMore} loadMore={props.loadMore} />
    </>
  );
}

function ExpenseCategoryChoice({
  categories,
  category,
  onChange,
}: {
  readonly categories: readonly string[];
  readonly category: string | null;
  readonly onChange: ExpenseListPageProps["onCategoryChange"];
}) {
  const { t } = useI18n();
  if (categories.length === 0) return null;
  return (
    <SegmentedChoice<string>
      label={t("common.field.category")}
      value={category ?? "__all__"}
      choices={[
        { value: "__all__", label: t("common.state.all") },
        ...Arr.map(categories, (cat) => ({ value: cat, label: cat })),
      ]}
      onChange={(next) => onChange(next === "__all__" ? null : next)}
    />
  );
}

function ExpenseListResults({
  rows,
  openDetail,
  onClear,
  workspace,
  writable,
}: Pick<ExpenseListPageProps, "openDetail" | "onClear" | "workspace" | "writable"> & {
  readonly rows: ReadonlyArray<OverlaidRow<ExpenseSummaryData>>;
}) {
  const { t } = useI18n();
  if (rows.length === 0) {
    return (
      <EmptyState
        title={t("common.state.noMatches")}
        body={t("common.state.noMatchesHint")}
        action={{ label: t("common.action.clearFilters"), onPress: onClear }}
      />
    );
  }
  return (
    <Section>
      {Arr.map(rows, (row) =>
        row.record === null ? (
          <PendingExpenseRow key={row.id} row={row} workspace={workspace} writable={writable} />
        ) : (
          <ExpenseListRow key={row.id} item={row.record} sync={row.sync} openDetail={openDetail} />
        ),
      )}
    </Section>
  );
}

function ExpenseLoadMore({
  cursor,
  busy,
  loadMore,
}: {
  readonly cursor: string | null;
  readonly busy: boolean;
  readonly loadMore: ExpenseListPageProps["loadMore"];
}) {
  const { t } = useI18n();
  if (cursor === null) return null;
  return (
    <View className="items-center py-2">
      <Button
        kind="outlined"
        label={t("common.action.loadMore")}
        busy={busy}
        onPress={() => loadMore(cursor)}
      />
    </View>
  );
}

function ExpenseSearchLabel({ search }: { readonly search: string }) {
  const { t } = useI18n();
  const query = Str.trim(search);
  if (query === "") return null;
  return (
    <Text variant="meta" color="onSurfaceVariant">
      {t("common.field.search")}: {query}
    </Text>
  );
}

function ExpenseListRow({
  item,
  sync,
  openDetail,
}: {
  readonly item: ExpenseSummaryData;
  readonly sync: RecordSyncState;
  readonly openDetail: ExpenseListPageProps["openDetail"];
}) {
  const { t, locale } = useI18n();
  const title =
    item.supplierName ?? item.supplierDocumentNumber ?? t("mobile.expenses.incompleteExpense");
  const subtitle = expenseSubtitle(item, locale);
  const amount =
    item.total !== null && item.currency !== null
      ? formatMoney(locale, { amount: item.total, currency: item.currency })
      : (item.total ?? "—");
  return (
    <ListRow
      testID={`expense-row-${item.id}`}
      leading={item.attachments > 0 ? Paperclip : Receipt}
      title={title}
      {...(subtitle === undefined ? {} : { subtitle })}
      trailing={amount}
      badge={<ExpenseListBadge item={item} />}
      action={<SyncGlyph state={sync} testID={`expense-sync-${item.id}`} />}
      onPress={() => openDetail(item.id)}
    />
  );
}

function ExpenseListBadge({ item }: { readonly item: ExpenseSummaryData }) {
  const { t } = useI18n();
  return item.status === "incomplete" ? (
    <Badge label={t("enum.badge.incomplete")} tone="warning" />
  ) : (
    <Badge label={t(`enum.settlement.${item.settlement}`)} tone={settlementTone(item.settlement)} />
  );
}

function expenseSubtitle(item: ExpenseSummaryData, locale: ReturnType<typeof useI18n>["locale"]) {
  const parts: string[] = [];
  if (item.supplierDocumentNumber !== null && item.supplierName !== null)
    parts.push(item.supplierDocumentNumber);
  if (item.issuedOn !== null) {
    const date = parseIsoDate(item.issuedOn);
    parts.push(date === undefined ? item.issuedOn : formatDate({ locale, date }));
  }
  if (item.category !== null) parts.push(item.category);
  if (item.attachments > 0) parts.push(`📎 ${item.attachments}`);
  return parts.length === 0 ? undefined : Arr.join(parts, " · ");
}
