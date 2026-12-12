import type { ExpenseId, ExpenseSummary, WorkspaceSummary } from "@kvitbit/domain/contract";
import { err, type Remote, Remote as RemoteOps, UiError } from "@kvitbit/ui-port/api";
import { formatDate, formatMoney, parseIsoDate } from "@kvitbit/ui-port/format";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import * as Str from "effect/String";
import { Camera, Paperclip, Plus, Receipt } from "lucide-react-native";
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
import { canWriteWorkspace } from "../dashboard/model";
import { runFeatureEffect } from "../ui-effect";
import {
  decodeExpenseSummary,
  type ExpenseFilterState,
  type ExpenseSettlement,
  type ExpenseStatusFilter,
  type ExpenseSummaryData,
  extractCategories,
  filterExpenses,
} from "./model";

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
    navigate({ _tag: "Expense", ws: workspace.slug, id: "new", mode: "edit" });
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

      <RemoteView
        state={remote.state}
        onRetry={handleRefresh}
        loading={<ListSkeleton rows={5} label={t("common.state.loading")} />}
      >
        {(page) => (
          <ExpenseListPage
            page={page}
            extraPages={extraPages}
            loadedPages={loadedPages}
            nextCursor={nextCursor}
            loadingMore={loadingMore}
            filters={{ status: statusFilter, category: categoryFilter, search }}
            writable={writable}
            openCapture={openCapture}
            openDetail={openDetail}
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
  const handleRefresh = useExpensePageRefresh(
    scope,
    pages.remoteState,
    pages.sessionRef,
    pages.publishers,
  );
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
    () => ({ setRemoteState, setExtraPages, setNextCursor, setLoadedPages, setLoadingMore }),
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
    runFeatureEffect(loadExpenseFirstPage(session, setRemoteState, setNextCursor));
    return () => {
      session.active = false;
    };
  }, [scope]);

  return { remoteState, extraPages, nextCursor, loadedPages, loadingMore, sessionRef, publishers };
}

function useExpensePageRefresh(
  scope: ExpensePageScope,
  remoteState: Remote<ExpensePageValue>,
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
    enabled: remoteState._tag === "Ready" && sessionRef.current?.key === scope.key,
    filter: { workspaceId: scope.workspaceId, collections: ["expenses"] },
    onChange: refresh,
  });

  return refresh;
}

function useExpensePageLoadMore(
  scope: ExpensePageScope,
  sessionRef: { readonly current: ExpensePageSession | null },
  publishers: ExpenseLoadMorePublishers,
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
      runFeatureEffect(loadExpenseNextPage(session, cursor, publishers));
    },
    [publishers, scope.key, sessionRef],
  );
}

interface ExpensePageValue {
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

type ExpenseLoadMorePublishers = Pick<
  ExpensePagePublishers,
  "setExtraPages" | "setNextCursor" | "setLoadedPages" | "setLoadingMore"
>;

const expensePageQuery = (status: ExpenseStatusFilter, cursor: string | null) =>
  cursor === null ? incompleteQuery(status) : { ...incompleteQuery(status), cursor };

const readExpensePage = (session: ExpensePageSession, cursor: string | null) =>
  session.api.store((store) =>
    store
      .list({
        collection: "expenses",
        workspaceId: session.workspaceId,
        query: expensePageQuery(session.statusFilter, cursor),
      })
      .pipe(Effect.map((listed) => listed.value)),
  );

const loadExpenseFirstPage = Effect.fn("ExpenseList.firstPage")(function* (
  session: ExpensePageSession,
  setRemoteState: ExpensePagePublishers["setRemoteState"],
  setNextCursor: ExpensePagePublishers["setNextCursor"],
): Effect.fn.Return<void> {
  const result = yield* fromMobilePromise(() => readExpensePage(session, null)).pipe(
    Effect.orElseSucceed(() => err(UiError.unexpected())),
  );
  if (!session.active) return;
  if (result._tag === "Err") {
    setRemoteState((current) => RemoteOps.fromResult(current, result));
    return;
  }
  session.loadedPages = 1;
  session.nextCursor = result.value.nextCursor;
  setRemoteState(RemoteOps.ready(result.value));
  setNextCursor(result.value.nextCursor);
});

const currentExpenseRead = (session: ExpensePageSession, generation: number) =>
  session.active && session.generation === generation;

const refreshExpensePages = Effect.fn("ExpenseList.refreshPages")(function* (
  session: ExpensePageSession,
  publish: ExpensePagePublishers,
): Effect.fn.Return<void> {
  session.generation += 1;
  const generation = session.generation;
  // The old cursor cannot be appended while its preceding pages are being rebuilt.
  session.nextCursor = null;
  session.loadingMore = false;
  publish.setLoadingMore(false);
  const targetPages = session.loadedPages;
  publish.setRemoteState((current) => RemoteOps.load(current));
  const first = yield* fromMobilePromise(() => readExpensePage(session, null)).pipe(
    Effect.orElseSucceed(() => err(UiError.unexpected())),
  );
  if (!currentExpenseRead(session, generation)) return;
  if (first._tag === "Err") {
    publish.setRemoteState((current) => RemoteOps.fromResult(current, first));
    return;
  }

  const extras: Array<ExpenseSummaryData> = [];
  let cursor = first.value.nextCursor;
  let pageCount = 1;
  while (pageCount < targetPages && cursor !== null) {
    const currentCursor = cursor;
    const next = yield* fromMobilePromise(() => readExpensePage(session, currentCursor)).pipe(
      Effect.orElseSucceed(() => err(UiError.unexpected())),
    );
    if (!currentExpenseRead(session, generation)) return;
    if (next._tag === "Err") {
      publish.setRemoteState((current) => RemoteOps.fromResult(current, next));
      return;
    }
    extras.push(...decodeExpensePage(next.value.items));
    cursor = next.value.nextCursor;
    pageCount += 1;
  }

  session.loadedPages = pageCount;
  session.nextCursor = cursor;
  publish.setRemoteState(RemoteOps.ready(first.value));
  publish.setExtraPages(extras);
  publish.setNextCursor(cursor);
  publish.setLoadedPages(pageCount);
});

const loadExpenseNextPage = Effect.fn("ExpenseList.nextPage")(function* (
  session: ExpensePageSession,
  cursor: string,
  publish: ExpenseLoadMorePublishers,
): Effect.fn.Return<void> {
  const generation = session.generation;
  const result = yield* fromMobilePromise(() => readExpensePage(session, cursor)).pipe(
    Effect.orElseSucceed(() => err(UiError.unexpected())),
  );
  if (!currentExpenseRead(session, generation)) return;
  session.loadingMore = false;
  publish.setLoadingMore(false);
  if (result._tag === "Err") return;
  session.loadedPages += 1;
  session.nextCursor = result.value.nextCursor;
  publish.setExtraPages((previous) => [...previous, ...decodeExpensePage(result.value.items)]);
  publish.setNextCursor(result.value.nextCursor);
  publish.setLoadedPages(session.loadedPages);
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
  readonly page: { readonly items: readonly ExpenseSummary[]; readonly nextCursor: string | null };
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
  const allItems = [...decodeExpensePage(page.items), ...extraPages];
  if (allItems.length === 0 && Str.trim(filters.search) === "" && filters.category === null) {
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
      <ExpenseListResults
        items={filterExpenses(allItems, filters)}
        onClear={props.onClear}
        openDetail={props.openDetail}
      />
      <ExpenseLoadMore
        cursor={loadedPages > 1 ? nextCursor : page.nextCursor}
        busy={props.loadingMore}
        loadMore={props.loadMore}
      />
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
  items,
  openDetail,
  onClear,
}: Pick<ExpenseListPageProps, "openDetail" | "onClear"> & {
  readonly items: readonly ExpenseSummaryData[];
}) {
  const { t } = useI18n();
  if (items.length === 0) {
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
      {Arr.map(items, (item) => (
        <ExpenseListRow key={item.id} item={item} openDetail={openDetail} />
      ))}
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
  openDetail,
}: {
  readonly item: ExpenseSummaryData;
  readonly openDetail: ExpenseListPageProps["openDetail"];
}) {
  const { local, locale } = useI18n();
  const title =
    item.supplierName ??
    item.supplierDocumentNumber ??
    local({
      cs: "Neúplný náklad",
      en: "Incomplete expense",
      pl: "Niekompletny wydatek",
      sk: "Neúplný náklad",
      uk: "Неповна витрата",
      vi: "Chi phí chưa đầy đủ",
    });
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
