import type {
  BankMovementAllocationView,
  BankMovementCandidateView,
  BankMovementView,
  WorkspaceSlug,
} from "@kvitbit/domain/contract";
import { formatDate, formatMoney } from "@kvitbit/ui-port/format";
import * as Arr from "effect/Array";
import * as BigDecimal from "effect/BigDecimal";
import * as Result from "effect/Result";
import ArrowUpRight from "lucide-react-native/icons/arrow-up-right";
import Check from "lucide-react-native/icons/check";
import Plus from "lucide-react-native/icons/plus";
import Trash2 from "lucide-react-native/icons/trash";
import X from "lucide-react-native/icons/x";
import { Pressable, View } from "react-native";
import { useI18n } from "../../i18n/i18n-provider";
import { navigate } from "../../navigation/routes";
import { useTheme } from "../../theme/theme-provider";
import {
  Badge,
  Button,
  Card,
  IconButton,
  SearchableSelect,
  Section,
  Text,
  TextField,
} from "../../ui";
import { InfoHint } from "../shared/info-hint";
import {
  type AllocationTargetOption,
  type SplitDraftRow,
  type SplitValidationResult,
  targetRouteFor,
} from "./model";

export function AllocationsListSection({
  allocations,
  workspaceSlug,
  writable,
  removingPaymentId,
  onRemovePayment,
}: {
  readonly allocations: ReadonlyArray<BankMovementAllocationView>;
  readonly workspaceSlug: WorkspaceSlug;
  readonly writable: boolean;
  readonly removingPaymentId: string | null;
  readonly onRemovePayment: (allocation: BankMovementAllocationView) => void;
}) {
  const { t } = useI18n();
  return (
    <Section title={t("bankMovements.detail.allocations")}>
      {allocations.length === 0 ? (
        <Text variant="meta" color="onSurfaceVariant">
          {t("bankMovements.detail.allocationsEmpty")}
        </Text>
      ) : (
        <View className="gap-2">
          {Arr.map(allocations, (allocation) => (
            <AllocationRowCard
              key={allocation.paymentId}
              allocation={allocation}
              workspaceSlug={workspaceSlug}
              writable={writable}
              busy={removingPaymentId === allocation.paymentId}
              onRemove={() => onRemovePayment(allocation)}
            />
          ))}
        </View>
      )}
    </Section>
  );
}

function AllocationRowCard({
  allocation,
  workspaceSlug,
  writable,
  busy,
  onRemove,
}: {
  readonly allocation: BankMovementAllocationView;
  readonly workspaceSlug: WorkspaceSlug;
  readonly writable: boolean;
  readonly busy: boolean;
  readonly onRemove: () => void;
}) {
  const { t, locale } = useI18n();
  const theme = useTheme();
  const route = targetRouteFor({
    ws: workspaceSlug,
    targetKind: allocation.targetKind,
    targetId: allocation.targetId,
  });
  const label = allocation.targetLabel ?? allocation.targetId;
  return (
    <Card>
      <View className="flex-row items-center gap-2">
        <View className="size-7 items-center justify-center rounded-full bg-paid-container">
          <Check size={14} color={theme.extended.paid.onColorContainer} />
        </View>
        <View className="min-w-0 flex-1 gap-0.5">
          <Pressable
            testID={`allocation-target-${allocation.paymentId}`}
            accessibilityRole="button"
            disabled={route === null}
            onPress={() => route !== null && navigate(route)}
            className="flex-row items-center gap-1 self-start active:opacity-70"
          >
            <Text variant="row" color="primary" numberOfLines={1}>
              {label}
            </Text>
            {route !== null && <ArrowUpRight size={14} color={theme.colors.primary} />}
          </Pressable>
          <Text variant="meta" color="onSurfaceVariant" numberOfLines={1}>
            {Arr.join(
              Arr.filter(
                [allocation.counterpartyName, formatDate({ locale, date: allocation.paidOn })],
                (part): part is string => part !== null && part !== "",
              ),
              " · ",
            )}
          </Text>
        </View>
        <View className="flex-row items-center gap-1">
          <Text variant="row" numeric>
            {formatMoney(locale, allocation.amount)}
          </Text>
          {writable && (
            <IconButton
              testID={`remove-allocation-${allocation.paymentId}`}
              icon={Trash2}
              label={t("common.action.remove")}
              disabled={busy}
              onPress={onRemove}
            />
          )}
        </View>
      </View>
      {allocation.taxDocumentId !== null && (
        <Pressable
          accessibilityRole="button"
          onPress={() => {
            if (allocation.taxDocumentId === null) return;
            navigate({
              _tag: "Document",
              ws: workspaceSlug,
              id: allocation.taxDocumentId,
              tab: "preview",
            });
          }}
          className="flex-row items-center gap-1 self-start rounded-badge bg-secondary-container px-2 py-0.5 active:opacity-75"
        >
          <Text variant="labelMedium" color="onSecondaryContainer">
            {t("enum.documentKind.payment_tax_document")}
          </Text>
          <ArrowUpRight size={12} color={theme.colors.onSecondaryContainer} />
        </Pressable>
      )}
    </Card>
  );
}

export function SplitAllocationSection({
  movement,
  options,
  rows,
  validation,
  busy,
  onStageCandidate,
  onAddRow,
  onUpdateRow,
  onRemoveRow,
  onSubmit,
}: {
  readonly movement: BankMovementView;
  readonly options: ReadonlyArray<AllocationTargetOption>;
  readonly rows: ReadonlyArray<SplitDraftRow>;
  readonly validation: SplitValidationResult;
  readonly busy: boolean;
  readonly onStageCandidate: (candidate: BankMovementCandidateView) => void;
  readonly onAddRow: () => void;
  readonly onUpdateRow: (id: string, patch: Partial<SplitDraftRow>) => void;
  readonly onRemoveRow: (id: string) => void;
  readonly onSubmit: () => void;
}) {
  const { t, locale } = useI18n();
  const stagedIds = new Set(
    Arr.filterMap(rows, (row) => Result.fromNullishOr(row.targetId, () => undefined)),
  );
  const unstagedCandidates = Arr.filter(
    movement.candidates,
    (candidate) => !stagedIds.has(candidate.targetId),
  );
  const available = BigDecimal.subtract(movement.remainingAmount.amount, validation.totalStaged);

  return (
    <Section
      title={t("bankMovements.detail.allocate")}
      action={
        <Button
          testID="bank-movement-add-split"
          kind="tonal"
          icon={Plus}
          label={t("bankMovements.detail.addSplit")}
          disabled={busy}
          onPress={onAddRow}
        />
      }
    >
      {unstagedCandidates.length > 0 && (
        <CandidatesList candidates={unstagedCandidates} busy={busy} onStage={onStageCandidate} />
      )}
      {rows.length === 0 && unstagedCandidates.length === 0 && (
        <Text variant="meta" color="onSurfaceVariant">
          {t("bankMovements.detail.candidatesEmpty")}
        </Text>
      )}
      {Arr.map(rows, (row, idx) => (
        <SplitRowEditor
          key={row.id}
          row={row}
          index={idx}
          currency={movement.remainingAmount.currency}
          options={options}
          busy={busy}
          onUpdate={(patch) => onUpdateRow(row.id, patch)}
          onRemove={() => onRemoveRow(row.id)}
        />
      ))}
      {rows.length > 0 && (
        <View className="flex-row flex-wrap items-center justify-between gap-2 pt-1">
          <View className="flex-row items-center gap-1.5">
            <Text
              variant="meta"
              color={
                validation._tag === "Invalid" && validation.overRemaining
                  ? "error"
                  : "onSurfaceVariant"
              }
              numeric
            >
              {t("bankMovements.detail.remaining")}:{" "}
              {formatMoney(locale, {
                amount: BigDecimal.isGreaterThan(available, BigDecimal.fromBigInt(0n))
                  ? available
                  : BigDecimal.fromBigInt(0n),
                currency: movement.remainingAmount.currency,
              })}
            </Text>
            {validation._tag === "Invalid" && validation.overRemaining && (
              <InfoHint text={t("bankMovements.detail.allocationAmount")} />
            )}
          </View>
          <Button
            testID="bank-movement-allocate-submit"
            kind="filled"
            label={t("bankMovements.detail.allocateSubmit")}
            disabled={validation._tag !== "Valid"}
            busy={busy}
            onPress={onSubmit}
          />
        </View>
      )}
    </Section>
  );
}

function CandidatesList({
  candidates,
  busy,
  onStage,
}: {
  readonly candidates: ReadonlyArray<BankMovementCandidateView>;
  readonly busy: boolean;
  readonly onStage: (candidate: BankMovementCandidateView) => void;
}) {
  const { t, locale } = useI18n();
  return (
    <View className="gap-2">
      <Text variant="labelMedium" color="onSurfaceVariant">
        {t("bankMovements.detail.candidates")}
      </Text>
      {Arr.map(candidates, (candidate) => (
        <Card key={candidate.targetId}>
          <View className="flex-row items-center justify-between gap-2">
            <View className="min-w-0 flex-1 gap-0.5">
              <View className="flex-row flex-wrap items-center gap-1.5">
                <Text variant="row" numberOfLines={1}>
                  {candidate.label ?? candidate.targetId}
                </Text>
                {candidate.variableSymbol !== null && (
                  <Badge
                    label={`${t("bankMovements.list.column.vs")} ${candidate.variableSymbol}`}
                    tone="neutral"
                  />
                )}
              </View>
              <Text variant="meta" color="onSurfaceVariant" numeric numberOfLines={1}>
                {Arr.join(
                  Arr.filter(
                    [candidate.counterpartyName, formatMoney(locale, candidate.outstanding)],
                    (part): part is string => part !== null && part !== "",
                  ),
                  " · ",
                )}
              </Text>
            </View>
            <Button
              testID={`stage-candidate-${candidate.targetId}`}
              kind="outlined"
              icon={Plus}
              label={t("common.action.add")}
              disabled={busy}
              onPress={() => onStage(candidate)}
            />
          </View>
        </Card>
      ))}
    </View>
  );
}

function SplitRowEditor({
  row,
  index,
  currency,
  options,
  busy,
  onUpdate,
  onRemove,
}: {
  readonly row: SplitDraftRow;
  readonly index: number;
  readonly currency: string;
  readonly options: ReadonlyArray<AllocationTargetOption>;
  readonly busy: boolean;
  readonly onUpdate: (patch: Partial<SplitDraftRow>) => void;
  readonly onRemove: () => void;
}) {
  const { t } = useI18n();
  return (
    <Card>
      <View className="flex-row items-center justify-between gap-2">
        <Text variant="labelMedium" color="onSurfaceVariant">
          #{index + 1} · {t("bankMovements.detail.target")}
        </Text>
        <IconButton
          testID={`remove-split-${index}`}
          icon={X}
          label={t("bankMovements.detail.removeSplit")}
          disabled={busy}
          onPress={onRemove}
        />
      </View>
      <SearchableSelect
        testID={`split-target-${index}`}
        label={t("bankMovements.detail.target")}
        value={row.targetId}
        options={options}
        disabled={busy}
        onChange={(targetId) => onUpdate({ targetId })}
      />
      <View className="flex-row gap-2">
        <View className="flex-1">
          <TextField
            testID={`split-amount-${index}`}
            label={`${t("bankMovements.detail.allocationAmount")} (${currency})`}
            keyboardType="decimal-pad"
            value={row.amount}
            disabled={busy}
            onChangeText={(amount) => onUpdate({ amount })}
          />
        </View>
      </View>
      <TextField
        testID={`split-note-${index}`}
        label={t("bankMovements.detail.allocationNote")}
        value={row.note}
        disabled={busy}
        onChangeText={(note) => onUpdate({ note })}
      />
    </Card>
  );
}
