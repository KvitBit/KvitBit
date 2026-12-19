import {
  type BankMovementAllocationInput,
  type BankMovementAllocationView,
  type BankMovementCandidateView,
  type BankMovementId,
  type BankMovementView,
  DocumentId,
  ExpenseId,
  type PossibleDuplicatePaymentView,
  type WorkspaceId,
  type WorkspaceSlug,
} from "@kvitbit/domain/contract";
import {
  describeError,
  idempotencyHeaders,
  ifMatchHeaders,
  Remote,
  type UiError,
} from "@kvitbit/ui-port/api";
import { formatDate, formatMoney } from "@kvitbit/ui-port/format";
import { enumKey } from "@kvitbit/ui-port/i18n";
import type { LocalStoreService } from "@kvitbit/ui-port/local";
import { canWriteWorkspace } from "@kvitbit/ui-port/view-models";
import * as Arr from "effect/Array";
import * as BigDecimal from "effect/BigDecimal";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import ArrowDown from "lucide-react-native/icons/arrow-down";
import ArrowUp from "lucide-react-native/icons/arrow-up";
import ArrowUpRight from "lucide-react-native/icons/arrow-up-right";
import Ban from "lucide-react-native/icons/ban";
import RotateCcw from "lucide-react-native/icons/rotate-ccw";
import AlertTriangle from "lucide-react-native/icons/triangle-exclamation-point";
import { useCallback, useMemo, useState } from "react";
import { Pressable, View } from "react-native";
import type { I18n } from "../../i18n/i18n-context";
import { useI18n } from "../../i18n/i18n-provider";
import { navigate } from "../../navigation/routes";
import {
  type ApiRunner,
  type RemoteHandle,
  useApi,
  useScopedStoreRemote,
} from "../../runtime/api-runtime";
import { fromMobilePromise, runRequestIntent } from "../../runtime/request-intent";
import { useTheme } from "../../theme/theme-provider";
import {
  Badge,
  Banner,
  Button,
  Card,
  DetailCardSkeleton,
  RemoteView,
  Screen,
  Text,
  TextField,
  useOverlay,
} from "../../ui";
import { useWorkspace } from "../../workspace/workspace-provider";
import { InfoHint } from "../shared/info-hint";
import { useRequestOwner } from "../shared/request-mutation";
import { forkFeatureEffect, runFeatureSync } from "../shared/ui-effect";
import { AllocationsListSection, SplitAllocationSection } from "./allocation-section";
import {
  allocationProportions,
  buildAllocationOptions,
  defaultSplitAmount,
  isPositiveMoney,
  movementStatusTone,
  reviewReasonTone,
  type SplitDraftRow,
  signedMovementAmount,
  sumStagedAmounts,
  targetRouteFor,
  updateSplitRows,
  validateSplitDrafts,
} from "./model";

interface MovementErrorState {
  readonly text: string;
  readonly stale: boolean;
  readonly pendingSync: boolean;
}

interface MovementActionContext {
  readonly api: ApiRunner;
  readonly workspaceId: WorkspaceId;
  readonly movement: BankMovementView;
  readonly writable: boolean;
  readonly owner: string | null;
  readonly i18n: I18n;
  readonly overlay: ReturnType<typeof useOverlay>;
  readonly detailRemote: RemoteHandle<BankMovementView>;
  readonly setBusy: (busy: boolean) => void;
  readonly setError: (error: MovementErrorState | null) => void;
}

export function BankMovementDetailScreen({ movementId }: { readonly movementId: BankMovementId }) {
  const { workspace } = useWorkspace();
  const writable = canWriteWorkspace(workspace);
  const { t } = useI18n();
  const detailRemote = useScopedStoreRemote({
    call: useMemo(
      () => (store: LocalStoreService) =>
        store
          .get({ collection: "bankMovements", workspaceId: workspace.id, id: movementId })
          .pipe(Effect.map((got) => got.value)),
      [workspace.id, movementId],
    ),
    workspaceId: workspace.id,
    collections: ["bankMovements"],
  });

  return (
    <Screen
      title={t("bankMovements.detail.title")}
      back
      onRefresh={detailRemote.reload}
      refreshing={Remote.isBusy(detailRemote.state)}
    >
      <RemoteView
        state={detailRemote.state}
        onRetry={detailRemote.reload}
        loading={<DetailCardSkeleton rows={5} label={t("common.state.loading")} />}
      >
        {(movement) => (
          <MovementDetailBody
            movement={movement}
            workspaceId={workspace.id}
            workspaceSlug={workspace.slug}
            writable={writable}
            detailRemote={detailRemote}
          />
        )}
      </RemoteView>
    </Screen>
  );
}

function MovementDetailBody({
  movement,
  workspaceId,
  workspaceSlug,
  writable,
  detailRemote,
}: {
  readonly movement: BankMovementView;
  readonly workspaceId: WorkspaceId;
  readonly workspaceSlug: WorkspaceSlug;
  readonly writable: boolean;
  readonly detailRemote: RemoteHandle<BankMovementView>;
}) {
  const { locale } = useI18n();
  const canAllocate =
    writable && movement.status !== "ignored" && isPositiveMoney(movement.remainingAmount);
  const catalog = useTargetCatalog(workspaceId, movement.direction, canAllocate);
  const [rows, setRows] = useState<ReadonlyArray<SplitDraftRow>>([]);
  const [ignoreReason, setIgnoreReason] = useState("");
  const actions = useMovementActions({
    movement,
    workspaceId,
    writable,
    detailRemote,
    onAllocated: () => setRows([]),
  });

  const options = useMemo(
    () =>
      buildAllocationOptions({
        direction: movement.direction,
        currency: movement.remainingAmount.currency,
        candidates: movement.candidates,
        documents: catalog.documents,
        expenses: catalog.expenses,
        locale,
      }),
    [movement, catalog.documents, catalog.expenses, locale],
  );

  const validation = useMemo(
    () =>
      validateSplitDrafts({
        rows,
        direction: movement.direction,
        remaining: movement.remainingAmount,
      }),
    [rows, movement.direction, movement.remainingAmount],
  );

  const handleAddRow = () => {
    const available = BigDecimal.subtract(movement.remainingAmount.amount, sumStagedAmounts(rows));
    setRows((current) => [
      ...current,
      {
        id: `split-${runFeatureSync(Clock.currentTimeMillis)}-${current.length}`,
        targetId: null,
        amount: defaultSplitAmount({ candidateAmount: null, available }),
        note: "",
      },
    ]);
  };

  const handleStageCandidate = (candidate: BankMovementCandidateView) => {
    const available = BigDecimal.subtract(movement.remainingAmount.amount, sumStagedAmounts(rows));
    setRows((current) => [
      ...current,
      {
        id: `split-${candidate.targetId}-${current.length}`,
        targetId: candidate.targetId,
        amount: defaultSplitAmount({ candidateAmount: candidate.outstanding.amount, available }),
        note: "",
      },
    ]);
  };

  const handleUpdateRow = (id: string, patch: Partial<SplitDraftRow>) =>
    setRows((current) =>
      updateSplitRows({
        rows: current,
        id,
        patch,
        options,
        remaining: movement.remainingAmount.amount,
      }),
    );

  return (
    <View className="gap-4">
      <MovementErrorBanner
        error={actions.error}
        onRetry={() => {
          actions.setError(null);
          detailRemote.reload();
        }}
      />
      <MovementSummaryCard movement={movement} stagedTotal={validation.totalStaged} />
      {movement.possibleDuplicate !== null && (
        <PossibleDuplicateCard
          movement={movement}
          duplicate={movement.possibleDuplicate}
          workspaceSlug={workspaceSlug}
          canIgnore={writable && movement.status === "unmatched"}
          busy={actions.busy}
          onIgnore={() => actions.ignore("ignore", "possible_duplicate")}
        />
      )}
      <AllocationsListSection
        allocations={movement.allocations}
        workspaceSlug={workspaceSlug}
        writable={writable}
        removingPaymentId={actions.removingPaymentId}
        onRemovePayment={actions.removeAllocation}
      />
      {canAllocate && (
        <SplitAllocationSection
          movement={movement}
          options={options}
          rows={rows}
          validation={validation}
          busy={actions.busy}
          onStageCandidate={handleStageCandidate}
          onAddRow={handleAddRow}
          onUpdateRow={handleUpdateRow}
          onRemoveRow={(id) => setRows((current) => Arr.filter(current, (row) => row.id !== id))}
          onSubmit={() => {
            if (validation._tag === "Valid") actions.allocate(validation.allocations);
          }}
        />
      )}
      {writable && (
        <MovementActionsCard
          movement={movement}
          ignoreReason={ignoreReason}
          setIgnoreReason={setIgnoreReason}
          busy={actions.busy}
          onIgnore={() => actions.ignore("ignore", ignoreReason)}
          onIgnoreRemainder={() => actions.ignore("ignoreRemainder", ignoreReason)}
          onReopen={actions.reopen}
        />
      )}
    </View>
  );
}

function MovementErrorBanner({
  error,
  onRetry,
}: {
  readonly error: MovementErrorState | null;
  readonly onRetry: () => void;
}) {
  const { t } = useI18n();
  if (error === null) return null;
  const action =
    error.stale || error.pendingSync
      ? {
          label: t(error.stale ? "common.action.reload" : "common.action.retry"),
          onPress: onRetry,
        }
      : undefined;
  return (
    <Banner
      tone={error.pendingSync ? "warning" : "error"}
      text={error.text}
      {...(action === undefined ? {} : { action })}
    />
  );
}

function useTargetCatalog(
  workspaceId: WorkspaceId,
  direction: BankMovementView["direction"],
  enabled: boolean,
) {
  const docsRemote = useScopedStoreRemote({
    call: useMemo(
      () =>
        enabled && direction === "in"
          ? (store: LocalStoreService) =>
              store
                .list({
                  collection: "documents",
                  workspaceId,
                  query: { status: "issued" },
                  localAll: true,
                })
                .pipe(Effect.map((page) => page.value.items))
          : null,
      [enabled, direction, workspaceId],
    ),
    workspaceId,
    collections: ["documents"],
  });

  const expensesRemote = useScopedStoreRemote({
    call: useMemo(
      () =>
        enabled && direction === "out"
          ? (store: LocalStoreService) =>
              store
                .list({
                  collection: "expenses",
                  workspaceId,
                  query: {},
                  localAll: true,
                })
                .pipe(Effect.map((page) => page.value.items))
          : null,
      [enabled, direction, workspaceId],
    ),
    workspaceId,
    collections: ["expenses"],
  });

  return {
    documents: docsRemote.state._tag === "Ready" ? docsRemote.state.value : [],
    expenses: expensesRemote.state._tag === "Ready" ? expensesRemote.state.value : [],
  };
}

function useMovementActions({
  movement,
  workspaceId,
  writable,
  detailRemote,
  onAllocated,
}: {
  readonly movement: BankMovementView;
  readonly workspaceId: WorkspaceId;
  readonly writable: boolean;
  readonly detailRemote: RemoteHandle<BankMovementView>;
  readonly onAllocated: () => void;
}) {
  const api = useApi();
  const i18n = useI18n();
  const overlay = useOverlay();
  const owner = useRequestOwner(workspaceId);
  const [busy, setBusy] = useState<boolean>(false);
  const [removingPaymentId, setRemovingPaymentId] = useState<string | null>(null);
  const [error, setError] = useState<MovementErrorState | null>(null);

  const ctx = useMemo<MovementActionContext>(
    () => ({
      api,
      workspaceId,
      movement,
      writable,
      owner,
      i18n,
      overlay,
      detailRemote,
      setBusy,
      setError,
    }),
    [api, detailRemote, i18n, movement, overlay, owner, workspaceId, writable],
  );

  const allocate = useCallback(
    (
      allocations: readonly [BankMovementAllocationInput, ...Array<BankMovementAllocationInput>],
    ) => {
      if (!writable || busy === true) return;
      forkFeatureEffect(runAllocateEffect(ctx, allocations, onAllocated));
    },
    [busy, ctx, onAllocated, writable],
  );

  const ignore = useCallback(
    (kind: "ignore" | "ignoreRemainder", rawReason: string) => {
      if (!writable || busy === true) return;
      forkFeatureEffect(runIgnoreEffect(ctx, kind, rawReason));
    },
    [busy, ctx, writable],
  );

  const reopen = useCallback(() => {
    if (!writable || busy === true) return;
    forkFeatureEffect(runReopenEffect(ctx));
  }, [busy, ctx, writable]);

  const removeAllocation = useCallback(
    (allocation: BankMovementAllocationView) => {
      if (!writable || removingPaymentId !== null) return;
      forkFeatureEffect(runRemoveAllocationEffect(ctx, allocation, setRemovingPaymentId));
    },
    [ctx, removingPaymentId, writable],
  );

  return { busy, removingPaymentId, error, setError, allocate, ignore, reopen, removeAllocation };
}

const errorStateFrom = (
  error: UiError,
  renderText: ReturnType<typeof useI18n>["text"],
): MovementErrorState => {
  const described = describeError(error);
  return {
    text: renderText(described.text),
    stale: described.staleRevision,
    pendingSync: error._tag === "PendingSync",
  };
};

const syncWorkspace = (api: ApiRunner, workspaceId: WorkspaceId) =>
  forkFeatureEffect(fromMobilePromise(() => api.session((s) => s.sync(workspaceId))));

const applyMovementSuccess = (
  ctx: MovementActionContext,
  updated: BankMovementView,
  toastText: string,
) => {
  ctx.detailRemote.set(updated);
  ctx.setError(null);
  syncWorkspace(ctx.api, ctx.workspaceId);
  ctx.overlay.toast(toastText);
};

const runAllocateEffect = Effect.fn("bank-movement.allocate")(function* (
  ctx: MovementActionContext,
  allocations: readonly [BankMovementAllocationInput, ...Array<BankMovementAllocationInput>],
  onAllocated: () => void,
) {
  ctx.setBusy(true);
  ctx.setError(null);
  const payload = { allocations };
  const result = yield* fromMobilePromise(() =>
    runRequestIntent(
      ctx.owner ?? ctx.workspaceId,
      `bankMovements.allocate:${ctx.movement.id}:${ctx.movement.revision}`,
      payload,
      (key) =>
        ctx.api.run((client) =>
          client.bankMovements.allocate({
            params: { workspaceId: ctx.workspaceId, movementId: ctx.movement.id },
            headers: { ...idempotencyHeaders(key), ...ifMatchHeaders(ctx.movement.revision) },
            payload,
          }),
        ),
    ),
  );
  ctx.setBusy(false);
  if (result._tag !== "Ok") {
    ctx.setError(errorStateFrom(result.error, ctx.i18n.text));
    return;
  }
  onAllocated();
  applyMovementSuccess(ctx, result.value, ctx.i18n.t("bankMovements.detail.allocatedToast"));
});

const runIgnoreEffect = Effect.fn("bank-movement.ignore")(function* (
  ctx: MovementActionContext,
  kind: "ignore" | "ignoreRemainder",
  rawReason: string,
) {
  ctx.setBusy(true);
  ctx.setError(null);
  const reason = Str.trim(rawReason);
  const request = {
    params: { workspaceId: ctx.workspaceId, movementId: ctx.movement.id },
    headers: ifMatchHeaders(ctx.movement.revision),
    payload: reason === "" ? {} : { reason },
  };
  const result = yield* fromMobilePromise(() =>
    ctx.api.run((client) =>
      kind === "ignore"
        ? client.bankMovements.ignore(request)
        : client.bankMovements.ignoreRemainder(request),
    ),
  );
  ctx.setBusy(false);
  if (result._tag !== "Ok") {
    ctx.setError(errorStateFrom(result.error, ctx.i18n.text));
    return;
  }
  const toastKey =
    kind === "ignore"
      ? "bankMovements.detail.ignoredToast"
      : "bankMovements.detail.remainderIgnoredToast";
  applyMovementSuccess(ctx, result.value, ctx.i18n.t(toastKey));
});

const runReopenEffect = Effect.fn("bank-movement.reopen")(function* (ctx: MovementActionContext) {
  ctx.setBusy(true);
  ctx.setError(null);
  const result = yield* fromMobilePromise(() =>
    ctx.api.run((client) =>
      client.bankMovements.reopen({
        params: { workspaceId: ctx.workspaceId, movementId: ctx.movement.id },
        headers: ifMatchHeaders(ctx.movement.revision),
      }),
    ),
  );
  ctx.setBusy(false);
  if (result._tag !== "Ok") {
    ctx.setError(errorStateFrom(result.error, ctx.i18n.text));
    return;
  }
  applyMovementSuccess(ctx, result.value, ctx.i18n.t("bankMovements.detail.reopenedToast"));
});

const paymentParentOf = (
  allocation: BankMovementAllocationView,
): { readonly documentId: DocumentId } | { readonly expenseId: ExpenseId } | null => {
  if (allocation.targetKind === "document") {
    const id = Schema.decodeOption(DocumentId)(allocation.targetId);
    return Option.isSome(id) ? { documentId: id.value } : null;
  }
  const id = Schema.decodeOption(ExpenseId)(allocation.targetId);
  return Option.isSome(id) ? { expenseId: id.value } : null;
};

const runRemoveAllocationEffect = Effect.fn("bank-movement.removeAllocation")(function* (
  ctx: MovementActionContext,
  allocation: BankMovementAllocationView,
  setRemovingPaymentId: (id: string | null) => void,
) {
  const { t, text } = ctx.i18n;
  const confirmed = yield* fromMobilePromise(() =>
    ctx.overlay.confirm({
      title: t("common.action.remove"),
      body: allocation.targetLabel ?? allocation.targetId,
      confirmLabel: t("common.action.remove"),
      cancelLabel: t("common.action.cancel"),
      destructive: true,
    }),
  );
  if (!confirmed) return;
  const parent = paymentParentOf(allocation);
  if (parent === null) return;
  setRemovingPaymentId(allocation.paymentId);
  ctx.setError(null);
  const result = yield* fromMobilePromise(() =>
    ctx.api.run((client) =>
      client.payments.remove({
        parent,
        params: { workspaceId: ctx.workspaceId, paymentId: allocation.paymentId },
        payload: { reason: t("bankMovements.detail.reopen") },
      }),
    ),
  );
  setRemovingPaymentId(null);
  if (result._tag !== "Ok") {
    ctx.setError(errorStateFrom(result.error, text));
    return;
  }
  ctx.detailRemote.reload();
  syncWorkspace(ctx.api, ctx.workspaceId);
  ctx.overlay.toast(t("common.toast.deleted"));
});

function MovementSummaryCard({
  movement,
  stagedTotal,
}: {
  readonly movement: BankMovementView;
  readonly stagedTotal: BigDecimal.BigDecimal;
}) {
  const { t, locale } = useI18n();
  const theme = useTheme();
  const isIncoming = movement.direction === "in";
  const DirIcon = isIncoming ? ArrowDown : ArrowUp;
  const proportions = allocationProportions({ movement, stagedAmount: stagedTotal });
  const subtitleParts = Arr.filter(
    [
      formatDate({ locale, date: movement.bookedOn }),
      t(enumKey({ name: "bankProvider", value: movement.bankProvider })),
      movement.variableSymbol === null
        ? null
        : `${t("bankMovements.list.column.vs")} ${movement.variableSymbol}`,
    ],
    (part): part is string => part !== null && part !== "",
  );

  return (
    <Card>
      <View className="flex-row items-start justify-between gap-2">
        <View className="min-w-0 flex-1 flex-row items-center gap-2.5">
          <View
            className={
              isIncoming
                ? "size-8 items-center justify-center rounded-full bg-paid-container"
                : "size-8 items-center justify-center rounded-full bg-surface-container-highest"
            }
          >
            <DirIcon
              size={16}
              color={
                isIncoming ? theme.extended.paid.onColorContainer : theme.colors.onSurfaceVariant
              }
            />
          </View>
          <View className="min-w-0 flex-1 gap-0.5">
            <View className="flex-row flex-wrap items-center gap-1.5">
              <Text variant="titleMedium" numberOfLines={2}>
                {movement.counterpartyName ??
                  movement.counterpartyAccount ??
                  t("common.state.unknown")}
              </Text>
              <Badge
                label={t(enumKey({ name: "bankMovementStatus", value: movement.status }))}
                tone={movementStatusTone(movement.status)}
              />
            </View>
            <Text variant="meta" color="onSurfaceVariant" numeric>
              {Arr.join(subtitleParts, " · ")}
            </Text>
          </View>
        </View>
        <Text
          variant="titleLarge"
          numeric
          {...(isIncoming ? { style: { color: theme.extended.paid.color } } : {})}
        >
          {signedMovementAmount({ locale, direction: movement.direction, money: movement.amount })}
        </Text>
      </View>

      <View className="h-2 w-full flex-row overflow-hidden rounded-full bg-surface-container-highest">
        {proportions.allocatedPct > 0 && (
          <View style={{ width: `${proportions.allocatedPct}%` }} className="h-full bg-paid" />
        )}
        {proportions.stagedPct > 0 && (
          <View style={{ width: `${proportions.stagedPct}%` }} className="h-full bg-primary" />
        )}
        {proportions.ignoredPct > 0 && (
          <View style={{ width: `${proportions.ignoredPct}%` }} className="h-full bg-outline" />
        )}
      </View>

      <View className="flex-row flex-wrap justify-between gap-2">
        <Text variant="meta" color="onSurfaceVariant" numeric>
          {t("bankMovements.detail.allocated")}: {formatMoney(locale, movement.allocatedAmount)}
        </Text>
        {isPositiveMoney(movement.ignoredAmount) && (
          <Text variant="meta" color="onSurfaceVariant" numeric>
            {t("bankMovements.detail.ignored")}: {formatMoney(locale, movement.ignoredAmount)}
          </Text>
        )}
        <Text variant="meta" color="primary" numeric>
          {t("bankMovements.detail.remaining")}: {formatMoney(locale, movement.remainingAmount)}
        </Text>
      </View>

      <MovementMetadataGrid movement={movement} />
    </Card>
  );
}

interface MetadataEntry {
  readonly label: string;
  readonly value: string;
  readonly numeric: boolean;
}

function MovementMetadataGrid({ movement }: { readonly movement: BankMovementView }) {
  const { t } = useI18n();
  const entries = movementMetadataEntries(movement, t);
  if (entries.length === 0) return null;
  const rows = Arr.chunksOf(entries, 2);
  return (
    <View className="gap-2 border-t border-outline-variant pt-3">
      {Arr.map(rows, (pair) => (
        <MetadataPairRow key={pair[0]?.label ?? ""} pair={pair} />
      ))}
    </View>
  );
}

function MetadataPairRow({ pair }: { readonly pair: ReadonlyArray<MetadataEntry> }) {
  return (
    <View className="flex-row gap-3">
      {Arr.map(pair, (item) => (
        <View key={item.label} className="min-w-0 flex-1 gap-0.5">
          <Text variant="labelMedium" color="onSurfaceVariant">
            {item.label}
          </Text>
          <Text variant="bodySmall" numeric={item.numeric}>
            {item.value}
          </Text>
        </View>
      ))}
    </View>
  );
}

function pushMeta(
  out: Array<MetadataEntry>,
  label: string,
  value: string | null,
  numeric: boolean,
) {
  if (value !== null && value !== "") out.push({ label, value, numeric });
}

function movementMetadataEntries(
  movement: BankMovementView,
  t: I18n["t"],
): ReadonlyArray<MetadataEntry> {
  const out: Array<MetadataEntry> = [];
  pushMeta(out, t("bankMovements.detail.counterpartyAccount"), movement.counterpartyAccount, true);
  pushMeta(out, t("bankMovements.detail.variableSymbol"), movement.variableSymbol, true);
  pushMeta(out, t("bankMovements.detail.constantSymbol"), movement.constantSymbol, true);
  pushMeta(out, t("bankMovements.detail.specificSymbol"), movement.specificSymbol, true);
  pushMeta(out, t("bankMovements.detail.providerRef"), movement.providerRef, true);
  pushMeta(out, t("bankMovements.detail.message"), movement.message, false);
  const reviewLabel =
    movement.reviewReason === null
      ? null
      : t(enumKey({ name: "bankMovementReviewReason", value: movement.reviewReason }));
  pushMeta(out, t("bankMovements.detail.reviewReason"), reviewLabel, false);
  pushMeta(out, t("bankMovements.detail.ignoreReason"), movement.ignoreReason, false);
  return out;
}

function PossibleDuplicateCard({
  movement,
  duplicate,
  workspaceSlug,
  canIgnore,
  busy,
  onIgnore,
}: {
  readonly movement: BankMovementView;
  readonly duplicate: PossibleDuplicatePaymentView;
  readonly workspaceSlug: WorkspaceSlug;
  readonly canIgnore: boolean;
  readonly busy: boolean;
  readonly onIgnore: () => void;
}) {
  const { t, locale } = useI18n();
  const theme = useTheme();
  const route = targetRouteFor({
    ws: workspaceSlug,
    targetKind: duplicate.targetKind,
    targetId: duplicate.targetId,
  });
  return (
    <View
      testID="bank-movement-possible-duplicate"
      className="gap-2 rounded-panel border border-overdue bg-overdue-container/35 p-4"
    >
      <View className="flex-row items-center gap-2">
        <AlertTriangle size={16} color={theme.extended.overdue.color} />
        <Badge
          label={t(enumKey({ name: "bankMovementReviewReason", value: "possible_duplicate" }))}
          tone={reviewReasonTone("possible_duplicate")}
        />
      </View>
      <Text variant="bodyMedium">
        {t("bankMovements.detail.possibleDuplicate", {
          date: formatDate({ locale, date: duplicate.paidOn }),
          amount: formatMoney(locale, duplicate.amount),
        })}
      </Text>
      <View className="flex-row flex-wrap items-center justify-between gap-2">
        {route !== null && (
          <Pressable
            testID="possible-duplicate-target"
            accessibilityRole="button"
            onPress={() => navigate(route)}
            className="flex-row items-center gap-1 rounded-badge bg-surface px-2.5 py-1.5 active:opacity-75"
          >
            <Text variant="labelLarge" color="primary">
              {duplicate.targetLabel ?? duplicate.targetId}
            </Text>
            <ArrowUpRight size={14} color={theme.colors.primary} />
          </Pressable>
        )}
        {canIgnore && movement.status === "unmatched" && (
          <Button
            testID="possible-duplicate-ignore"
            kind="filled"
            icon={Ban}
            label={t("bankMovements.detail.ignore")}
            busy={busy}
            onPress={onIgnore}
          />
        )}
      </View>
    </View>
  );
}

function MovementActionsCard({
  movement,
  ignoreReason,
  setIgnoreReason,
  busy,
  onIgnore,
  onIgnoreRemainder,
  onReopen,
}: {
  readonly movement: BankMovementView;
  readonly ignoreReason: string;
  readonly setIgnoreReason: (value: string) => void;
  readonly busy: boolean;
  readonly onIgnore: () => void;
  readonly onIgnoreRemainder: () => void;
  readonly onReopen: () => void;
}) {
  const { t } = useI18n();
  const canIgnore = movement.status === "unmatched";
  const canIgnoreRemainder =
    movement.status === "partially_matched" && isPositiveMoney(movement.remainingAmount);
  const canReopen =
    movement.status === "ignored" ||
    (movement.status === "matched" && isPositiveMoney(movement.ignoredAmount));
  if (!(canIgnore || canIgnoreRemainder || canReopen)) return null;

  return (
    <Card>
      {(canIgnore || canIgnoreRemainder) && (
        <TextField
          testID="bank-movement-ignore-reason"
          label={t("bankMovements.detail.ignoreReason")}
          placeholder={t("bankMovements.detail.ignoreReasonPlaceholder")}
          value={ignoreReason}
          onChangeText={setIgnoreReason}
          disabled={busy}
        />
      )}
      <View className="flex-row flex-wrap items-center gap-2">
        {canIgnore && (
          <Button
            testID="bank-movement-ignore"
            kind="outlined"
            icon={Ban}
            label={t("bankMovements.detail.ignore")}
            busy={busy}
            onPress={onIgnore}
          />
        )}
        {canIgnoreRemainder && (
          <View className="flex-row items-center gap-2">
            <Button
              testID="bank-movement-ignore-remainder"
              kind="outlined"
              icon={Ban}
              label={t("bankMovements.detail.ignoreRemainder")}
              busy={busy}
              onPress={onIgnoreRemainder}
            />
            <InfoHint text={t("bankMovements.detail.reopen")} />
          </View>
        )}
        {canReopen && (
          <Button
            testID="bank-movement-reopen"
            kind="tonal"
            icon={RotateCcw}
            label={t("bankMovements.detail.reopen")}
            busy={busy}
            onPress={onReopen}
          />
        )}
      </View>
    </Card>
  );
}
