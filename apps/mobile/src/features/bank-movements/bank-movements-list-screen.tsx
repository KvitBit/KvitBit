import type {
  BankAccountId,
  BankMovementDirection,
  BankMovementId,
  BankMovementStatus,
  BankMovementSummary,
  WorkspaceId,
} from "@kvitbit/domain/contract";
import { err, type Remote, Remote as RemoteOps, UiError } from "@kvitbit/ui-port/api";
import { formatDate, formatMoney } from "@kvitbit/ui-port/format";
import { enumKey } from "@kvitbit/ui-port/i18n";
import type { LocalStoreService } from "@kvitbit/ui-port/local";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Str from "effect/String";
import ArrowDown from "lucide-react-native/icons/arrow-down";
import ArrowUp from "lucide-react-native/icons/arrow-up";
import ChevronDown from "lucide-react-native/icons/chevron-down";
import ChevronRight from "lucide-react-native/icons/chevron-right";
import FileText from "lucide-react-native/icons/file-text";
import Mail from "lucide-react-native/icons/mail";
import AlertTriangle from "lucide-react-native/icons/triangle-exclamation-point";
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
import {
  type ApiRunner,
  useApi,
  useScopedStoreRemote,
  useStoreChanges,
} from "../../runtime/api-runtime";
import { fromMobilePromise } from "../../runtime/request-intent";
import { useTheme } from "../../theme/theme-provider";
import {
  Badge,
  Button,
  Card,
  ChoiceList,
  EmptyState,
  FilterChip,
  FilterChipRow,
  FilterSheet,
  IconButton,
  ListSkeleton,
  RemoteView,
  Screen,
  SearchField,
  Text,
} from "../../ui";
import { useWorkspace } from "../../workspace/workspace-provider";
import { type BankAccountData, parseBankAccountView } from "../shared/bank-account-codecs";
import { runFeatureEffect } from "../shared/ui-effect";
import {
  type BankMovementDirectionFilter,
  type BankMovementFilters,
  type BankMovementStatusFilter,
  bankMovementListQuery,
  hasActiveFilters,
  MOVEMENT_DIRECTION_FILTERS,
  MOVEMENT_STATUS_FILTERS,
  movementStatusTone,
  reviewReasonTone,
  signedMovementAmount,
} from "./model";

export interface BankMovementsListScreenProps {
  readonly initialStatus?: BankMovementStatus;
  readonly initialDirection?: BankMovementDirection;
  readonly initialBankAccountId?: BankAccountId;
  readonly initialSearch?: string;
}

export function BankMovementsListScreen(props: BankMovementsListScreenProps) {
  const { workspace } = useWorkspace();
  const { t } = useI18n();
  const [status, setStatus] = useState<BankMovementStatusFilter>(props.initialStatus ?? "all");
  const [direction, setDirection] = useState<BankMovementDirectionFilter>(
    props.initialDirection ?? "all",
  );
  const [bankAccountId, setBankAccountId] = useState<BankAccountId | null>(
    props.initialBankAccountId ?? null,
  );
  const [search, setSearch] = useState(props.initialSearch ?? "");
  const [accountSheetOpen, setAccountSheetOpen] = useState(false);

  const filters = useMemo<BankMovementFilters>(
    () => ({ status, direction, bankAccountId, search }),
    [status, direction, bankAccountId, search],
  );

  const pages = useMovementPages(workspace.id, filters);
  const accounts = useBankAccountMap(workspace.id);

  const clearFilters = () => {
    setStatus("all");
    setDirection("all");
    setBankAccountId(null);
    setSearch("");
  };

  const openFeedSettings = () =>
    navigate({ _tag: "Settings", ws: workspace.slug, section: "bankAccounts" });

  const openDetail = (id: BankMovementId) =>
    navigate({ _tag: "BankMovement", ws: workspace.slug, id });

  return (
    <Screen
      title={t("bankMovements.list.title")}
      back="compact-only"
      onRefresh={pages.refresh}
      refreshing={
        pages.remoteState._tag === "Loading" ||
        (pages.remoteState._tag === "Ready" && pages.remoteState.refreshing)
      }
      actions={
        <IconButton
          testID="bank-movements-open-feeds"
          icon={Mail}
          label={t("settings.bankMailFeed.title")}
          onPress={openFeedSettings}
        />
      }
    >
      <MovementFiltersBar
        filters={filters}
        accounts={accounts.list}
        accountSheetOpen={accountSheetOpen}
        onStatusChange={setStatus}
        onDirectionChange={setDirection}
        onSearchChange={setSearch}
        onAccountPress={() => setAccountSheetOpen(true)}
      />
      <RemoteView
        state={pages.remoteState}
        onRetry={pages.refresh}
        loading={<ListSkeleton rows={5} label={t("common.state.loading")} />}
      >
        {(page) => (
          <MovementListResults
            items={[...page.items, ...pages.extraItems]}
            nextCursor={pages.loadedPages > 1 ? pages.nextCursor : page.nextCursor}
            loadingMore={pages.loadingMore}
            filtered={hasActiveFilters(filters)}
            accountNames={accounts.byId}
            onOpenDetail={openDetail}
            onOpenSettings={openFeedSettings}
            onClearFilters={clearFilters}
            onLoadMore={pages.loadMore}
          />
        )}
      </RemoteView>
      <AccountPickerSheet
        visible={accountSheetOpen}
        accounts={accounts.list}
        selected={bankAccountId}
        onSelect={(next) => {
          setBankAccountId(next);
          setAccountSheetOpen(false);
        }}
        onClose={() => setAccountSheetOpen(false)}
      />
    </Screen>
  );
}

function useBankAccountMap(workspaceId: WorkspaceId) {
  const remote = useScopedStoreRemote({
    call: useMemo(
      () => (store: LocalStoreService) =>
        store.lookup({ kind: "bankAccounts", workspaceId, policy: "cacheFirst" }),
      [workspaceId],
    ),
    workspaceId,
    collections: [],
  });
  const list = useMemo<ReadonlyArray<BankAccountData>>(
    () =>
      remote.state._tag === "Ready" ? Arr.filterMap(remote.state.value, parseBankAccountView) : [],
    [remote.state],
  );
  const byId = useMemo(
    () => new Map(Arr.map(list, (acc) => [acc.id, acc.name ?? acc.iban] as const)),
    [list],
  );
  return { list, byId };
}

interface MovementPageValue {
  readonly items: ReadonlyArray<BankMovementSummary>;
  readonly nextCursor: string | null;
}

interface MovementPageSession {
  readonly api: ApiRunner;
  readonly workspaceId: WorkspaceId;
  readonly filters: BankMovementFilters;
  readonly key: string;
  active: boolean;
  generation: number;
  loadedPages: number;
  nextCursor: string | null;
  loadingMore: boolean;
}

interface MovementPagePublishers {
  readonly setRemoteState: Dispatch<SetStateAction<Remote<MovementPageValue>>>;
  readonly setExtraItems: Dispatch<SetStateAction<ReadonlyArray<BankMovementSummary>>>;
  readonly setNextCursor: Dispatch<SetStateAction<string | null>>;
  readonly setLoadedPages: Dispatch<SetStateAction<number>>;
  readonly setLoadingMore: Dispatch<SetStateAction<boolean>>;
}

const readMovementPage = (session: MovementPageSession, cursor: string | null) =>
  session.api.store((store) =>
    store.list({
      collection: "bankMovements",
      workspaceId: session.workspaceId,
      query: bankMovementListQuery({ filters: session.filters, cursor }),
    }),
  );

const currentMovementRead = (session: MovementPageSession, generation: number): boolean =>
  session.active && session.generation === generation;

const refreshMovementPages = Effect.fn("BankMovements.refreshPages")(function* (
  session: MovementPageSession,
  publish: MovementPagePublishers,
): Effect.fn.Return<void> {
  session.generation += 1;
  const generation = session.generation;
  const targetPages = session.loadedPages + Number(session.loadingMore);
  const finish = () => {
    session.loadingMore = false;
    publish.setLoadingMore(false);
  };
  publish.setRemoteState((current) => RemoteOps.load(current));
  const first = yield* fromMobilePromise(() => readMovementPage(session, null)).pipe(
    Effect.orElseSucceed(() => err(UiError.unexpected())),
  );
  if (!currentMovementRead(session, generation)) return;
  if (first._tag === "Err") {
    finish();
    publish.setRemoteState((current) => RemoteOps.fromResult(current, first));
    return;
  }

  const extras: Array<BankMovementSummary> = [];
  let cursor = first.value.value.nextCursor;
  let pageCount = 1;
  while (pageCount < targetPages && cursor !== null) {
    const nextCursor = cursor;
    const next = yield* fromMobilePromise(() => readMovementPage(session, nextCursor)).pipe(
      Effect.orElseSucceed(() => err(UiError.unexpected())),
    );
    if (!currentMovementRead(session, generation)) return;
    if (next._tag === "Err") {
      finish();
      publish.setRemoteState((current) => RemoteOps.fromResult(current, next));
      return;
    }
    extras.push(...next.value.value.items);
    cursor = next.value.value.nextCursor;
    pageCount += 1;
  }

  finish();
  session.loadedPages = pageCount;
  session.nextCursor = cursor;
  publish.setRemoteState(RemoteOps.ready(first.value.value));
  publish.setExtraItems(extras);
  publish.setNextCursor(cursor);
  publish.setLoadedPages(pageCount);
});

function useMovementPages(workspaceId: WorkspaceId, filters: BankMovementFilters) {
  const api = useApi();
  const [remoteState, setRemoteState] = useState<Remote<MovementPageValue>>(() =>
    RemoteOps.load(RemoteOps.idle),
  );
  const [extraItems, setExtraItems] = useState<ReadonlyArray<BankMovementSummary>>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loadedPages, setLoadedPages] = useState(1);
  const [loadingMore, setLoadingMore] = useState(false);
  const sessionRef = useRef<MovementPageSession | null>(null);
  const publishers = useMemo<MovementPagePublishers>(
    () => ({ setRemoteState, setExtraItems, setNextCursor, setLoadedPages, setLoadingMore }),
    [],
  );

  const key = `${workspaceId}:${filters.status}:${filters.direction}:${filters.bankAccountId ?? ""}:${Str.trim(filters.search)}`;

  useEffect(() => {
    const session: MovementPageSession = {
      api,
      workspaceId,
      filters,
      key,
      active: true,
      generation: 0,
      loadedPages: 1,
      nextCursor: null,
      loadingMore: false,
    };
    sessionRef.current = session;
    setRemoteState(RemoteOps.load(RemoteOps.idle));
    setExtraItems([]);
    setNextCursor(null);
    setLoadedPages(1);
    setLoadingMore(false);
    runFeatureEffect(refreshMovementPages(session, publishers));
    return () => {
      session.active = false;
    };
  }, [api, workspaceId, filters, key, publishers]);

  const refresh = useCallback(() => {
    const session = sessionRef.current;
    if (session === null || !session.active || session.key !== key) return;
    runFeatureEffect(refreshMovementPages(session, publishers));
  }, [key, publishers]);

  useStoreChanges({
    filter: { workspaceId, collections: ["bankMovements"] },
    onChange: refresh,
  });

  const loadMore = useCallback(
    (cursor: string) => {
      const session = sessionRef.current;
      if (session === null || !session.active || session.key !== key) return;
      if (session.nextCursor !== cursor || session.loadingMore) return;
      session.loadingMore = true;
      setLoadingMore(true);
      runFeatureEffect(refreshMovementPages(session, publishers));
    },
    [key, publishers],
  );

  return { remoteState, extraItems, nextCursor, loadedPages, loadingMore, refresh, loadMore };
}

function MovementFiltersBar({
  filters,
  accounts,
  accountSheetOpen,
  onStatusChange,
  onDirectionChange,
  onSearchChange,
  onAccountPress,
}: {
  readonly filters: BankMovementFilters;
  readonly accounts: ReadonlyArray<BankAccountData>;
  readonly accountSheetOpen: boolean;
  readonly onStatusChange: (status: BankMovementStatusFilter) => void;
  readonly onDirectionChange: (direction: BankMovementDirectionFilter) => void;
  readonly onSearchChange: (value: string) => void;
  readonly onAccountPress: () => void;
}) {
  const { t } = useI18n();
  const selectedAccount = Option.getOrUndefined(
    Arr.findFirst(accounts, (acc) => acc.id === filters.bankAccountId),
  );
  return (
    <View className="gap-2">
      <SearchField
        testID="bank-movements-search"
        label={t("common.field.search")}
        placeholder={t("bankMovements.list.search")}
        clearLabel={t("common.action.clearSearch")}
        value={filters.search}
        onChangeText={onSearchChange}
      />
      <FilterChipRow testID="bank-movements-status-chips">
        {Arr.map(MOVEMENT_STATUS_FILTERS, (item) => (
          <FilterChip
            key={item}
            testID={`bank-movements-status-${item}`}
            label={
              item === "all"
                ? t("bankMovements.list.filter.all")
                : t(enumKey({ name: "bankMovementStatus", value: item }))
            }
            selected={filters.status === item}
            onPress={() => onStatusChange(item)}
          />
        ))}
      </FilterChipRow>
      <FilterChipRow testID="bank-movements-secondary-chips">
        {Arr.map(MOVEMENT_DIRECTION_FILTERS, (dir) => {
          const directionIcons = { in: { icon: ArrowDown }, out: { icon: ArrowUp }, all: {} };
          return (
            <FilterChip
              key={dir}
              testID={`bank-movements-direction-${dir}`}
              {...directionIcons[dir]}
              label={
                dir === "all"
                  ? t("bankMovements.list.filter.direction")
                  : t(enumKey({ name: "bankMovementDirection", value: dir }))
              }
              selected={filters.direction === dir}
              onPress={() => onDirectionChange(dir)}
            />
          );
        })}
        {accounts.length > 0 && (
          <FilterChip
            testID="bank-movements-account-filter"
            kind="picker"
            expanded={accountSheetOpen}
            trailingIcon={ChevronDown}
            label={
              selectedAccount === undefined
                ? t("bankMovements.list.filter.account")
                : (selectedAccount.name ?? selectedAccount.iban)
            }
            selected={filters.bankAccountId !== null}
            onPress={onAccountPress}
          />
        )}
      </FilterChipRow>
    </View>
  );
}

function AccountPickerSheet({
  visible,
  accounts,
  selected,
  onSelect,
  onClose,
}: {
  readonly visible: boolean;
  readonly accounts: ReadonlyArray<BankAccountData>;
  readonly selected: BankAccountId | null;
  readonly onSelect: (accountId: BankAccountId | null) => void;
  readonly onClose: () => void;
}) {
  const { t } = useI18n();
  const allValue = "__all__";
  return (
    <FilterSheet
      testID="bank-movements-account-sheet"
      visible={visible}
      title={t("bankMovements.list.filter.account")}
      closeLabel={t("common.action.close")}
      onClose={onClose}
    >
      <ChoiceList<string>
        value={selected ?? allValue}
        choices={[
          { value: allValue, label: t("bankMovements.list.filter.all") },
          ...Arr.map(accounts, (acc) => ({
            value: acc.id,
            label: `${acc.name ?? acc.iban} (${acc.currency})`,
          })),
        ]}
        onChange={(value) => {
          if (value === allValue) {
            onSelect(null);
            return;
          }
          const match = Option.getOrNull(Arr.findFirst(accounts, (acc) => acc.id === value));
          onSelect(match?.id ?? null);
        }}
      />
    </FilterSheet>
  );
}

function MovementListResults({
  items,
  nextCursor,
  loadingMore,
  filtered,
  accountNames,
  onOpenDetail,
  onOpenSettings,
  onClearFilters,
  onLoadMore,
}: {
  readonly items: ReadonlyArray<BankMovementSummary>;
  readonly nextCursor: string | null;
  readonly loadingMore: boolean;
  readonly filtered: boolean;
  readonly accountNames: ReadonlyMap<BankAccountId, string>;
  readonly onOpenDetail: (id: BankMovementId) => void;
  readonly onOpenSettings: () => void;
  readonly onClearFilters: () => void;
  readonly onLoadMore: (cursor: string) => void;
}) {
  const { t } = useI18n();
  if (items.length === 0) {
    return filtered ? (
      <EmptyState
        title={t("common.state.noMatches")}
        body={t("common.state.noMatchesHint")}
        action={{ label: t("common.action.clearFilters"), onPress: onClearFilters }}
      />
    ) : (
      <EmptyState
        title={t("bankMovements.list.empty.title")}
        body={t("bankMovements.list.empty.body")}
        action={{ label: t("bankMovements.list.empty.cta"), onPress: onOpenSettings }}
      />
    );
  }
  return (
    <View className="gap-2">
      {Arr.map(items, (movement) => (
        <MovementCard
          key={movement.id}
          movement={movement}
          accountLabel={accountNames.get(movement.bankAccountId) ?? null}
          onPress={() => onOpenDetail(movement.id)}
        />
      ))}
      {nextCursor !== null && (
        <View className="items-center py-2">
          <Button
            kind="outlined"
            label={t("common.action.loadMore")}
            busy={loadingMore}
            onPress={() => onLoadMore(nextCursor)}
          />
        </View>
      )}
    </View>
  );
}

function MovementCard({
  movement,
  accountLabel,
  onPress,
}: {
  readonly movement: BankMovementSummary;
  readonly accountLabel: string | null;
  readonly onPress: () => void;
}) {
  const { t, locale } = useI18n();
  const theme = useTheme();
  const isIncoming = movement.direction === "in";
  const DirIcon = isIncoming ? ArrowDown : ArrowUp;
  const party =
    movement.counterpartyName ?? movement.counterpartyAccount ?? t("common.state.unknown");
  const metaParts = Arr.filter(
    [
      movement.variableSymbol === null
        ? null
        : `${t("bankMovements.list.column.vs")} ${movement.variableSymbol}`,
      formatDate({ locale, date: movement.bookedOn }),
      accountLabel,
    ],
    (part): part is string => part !== null && part !== "",
  );

  return (
    <Card
      onPress={onPress}
      accessibilityLabel={`${party} ${signedMovementAmount({ locale, direction: movement.direction, money: movement.amount })}`}
      {...(movement.status === "ignored" ? { className: "opacity-75" } : {})}
    >
      <View testID={`bank-movement-card-${movement.id}`} className="gap-2">
        <View className="flex-row items-start justify-between gap-2">
          <View className="min-w-0 flex-1 flex-row items-center gap-2.5">
            <View
              className={
                isIncoming
                  ? "size-7 items-center justify-center rounded-full bg-paid-container"
                  : "size-7 items-center justify-center rounded-full bg-surface-container-highest"
              }
            >
              <DirIcon
                size={14}
                color={
                  isIncoming ? theme.extended.paid.onColorContainer : theme.colors.onSurfaceVariant
                }
              />
            </View>
            <View className="min-w-0 flex-1 gap-0.5">
              <Text variant="row" numberOfLines={1}>
                {party}
              </Text>
              <Text variant="meta" color="onSurfaceVariant" numeric numberOfLines={1}>
                {Arr.join(metaParts, " · ")}
              </Text>
            </View>
          </View>
          <View className="items-end gap-0.5">
            <Text
              variant="row"
              numeric
              {...(isIncoming ? { style: { color: theme.extended.paid.color } } : {})}
            >
              {signedMovementAmount({
                locale,
                direction: movement.direction,
                money: movement.amount,
              })}
            </Text>
            {movement.status === "partially_matched" && (
              <Text variant="meta" color="primary" numeric>
                {formatMoney(locale, movement.remainingAmount)}
              </Text>
            )}
          </View>
        </View>
        <View className="flex-row items-center justify-between gap-2 border-t border-outline-variant pt-2">
          <View className="min-w-0 flex-1 flex-row flex-wrap items-center gap-1.5">
            <Badge
              label={t(enumKey({ name: "bankMovementStatus", value: movement.status }))}
              tone={movementStatusTone(movement.status)}
            />
            {movement.reviewReason !== null && (
              <View className="flex-row items-center gap-1">
                {movement.reviewReason === "possible_duplicate" && (
                  <AlertTriangle size={12} color={theme.colors.error} />
                )}
                <Badge
                  label={t(
                    enumKey({ name: "bankMovementReviewReason", value: movement.reviewReason }),
                  )}
                  tone={reviewReasonTone(movement.reviewReason)}
                />
              </View>
            )}
            {movement.primaryTargetLabel !== null && (
              <View className="flex-row items-center gap-1 rounded-badge bg-surface-container-highest px-2 py-0.5">
                <FileText size={11} color={theme.colors.onSurfaceVariant} />
                <Text variant="labelMedium" color="onSurfaceVariant" numeric numberOfLines={1}>
                  {movement.primaryTargetLabel}
                </Text>
              </View>
            )}
          </View>
          <ChevronRight size={16} color={theme.colors.onSurfaceVariant} />
        </View>
      </View>
    </Card>
  );
}
