import type { DashboardView, Money, ReportKind } from "@kvitbit/domain/contract";
import type { Remote } from "@kvitbit/ui-port/api";
import { formatMoney, formatMonth } from "@kvitbit/ui-port/format";
import * as Arr from "effect/Array";
import * as Str from "effect/String";
import { AlertCircle } from "lucide-react-native";
import type { ReactNode } from "react";
import { View } from "react-native";
import { useI18n } from "../../i18n/i18n-provider";
import {
  Badge,
  Button,
  Card,
  DashboardOverviewSkeleton,
  ListRow,
  RemoteView,
  Section,
  SplitRow,
  Text,
  useWindowSizeClass,
} from "../../ui";
import { cashflowBarRatio, maxCashflowAmount } from "./model";

export function DashboardOverview({
  state,
  onRetry,
  onOpenReport,
  onOpenIncompleteExpenses,
  sideContent,
}: {
  readonly state: Remote<DashboardView>;
  readonly onRetry: () => void;
  readonly onOpenReport: (report: ReportKind) => void;
  readonly onOpenIncompleteExpenses: () => void;
  /** Rendered beside Cashflow in the 5:3 subgrid row on wide screens. */
  readonly sideContent?: ReactNode;
}) {
  const { t } = useI18n();
  const { isWide } = useWindowSizeClass();
  return (
    <RemoteView
      state={state}
      onRetry={onRetry}
      loading={<DashboardOverviewSkeleton label={t("common.state.loading")} />}
    >
      {(data) => {
        const incomplete =
          data.incompleteExpenses > 0 ? (
            <IncompleteExpenses count={data.incompleteExpenses} onOpen={onOpenIncompleteExpenses} />
          ) : null;
        const cashflow =
          data.cashflow.length > 0 ? (
            <CashflowSection points={data.cashflow} onOpen={() => onOpenReport("cashflow")} />
          ) : null;
        return (
          <View className="gap-4">
            <DashboardTiles data={data} onOpenReport={onOpenReport} />
            {isWide && sideContent !== undefined ? (
              <SplitRow
                leftSpan={5}
                rightSpan={3}
                left={cashflow ?? <View />}
                right={
                  <View className="flex-1 gap-3">
                    {incomplete}
                    {sideContent}
                  </View>
                }
              />
            ) : (
              <>
                {incomplete}
                {cashflow}
              </>
            )}
          </View>
        );
      }}
    </RemoteView>
  );
}

function DashboardTiles({
  data,
  onOpenReport,
}: {
  readonly data: DashboardView;
  readonly onOpenReport: (report: ReportKind) => void;
}) {
  const { t } = useI18n();
  const { isWide } = useWindowSizeClass();
  const openReceivables = () => onOpenReport("receivables");
  const tileClass = isWide ? "min-w-0 flex-1 basis-0" : "min-w-37 grow basis-[45%]";
  return (
    <View className={isWide ? "flex-row gap-3" : "flex-row flex-wrap gap-3"}>
      <MoneyTile
        title={t("dashboard.tile.revenue")}
        amount={data.revenue}
        className={tileClass}
        onPress={() => onOpenReport("revenue")}
      />
      <MoneyTile
        title={t("dashboard.tile.expenses")}
        amount={data.expenses}
        className={tileClass}
        onPress={() => onOpenReport("expenses")}
      />
      <MoneyTile
        title={t("dashboard.tile.unpaid")}
        amount={data.unpaid}
        className={tileClass}
        onPress={openReceivables}
      />
      <OverdueTile overdue={data.overdue} className={tileClass} onPress={openReceivables} />
    </View>
  );
}

function MoneyTile({
  title,
  amount,
  className,
  onPress,
}: {
  readonly title: string;
  readonly amount: Money;
  readonly className: string;
  readonly onPress: () => void;
}) {
  const { locale } = useI18n();
  return (
    <Card className={className} accessibilityLabel={title} onPress={onPress}>
      <Text variant="labelMedium" color="onSurfaceVariant">
        {title}
      </Text>
      <Text variant="headlineSmall" numeric>
        {formatMoney(locale, amount)}
      </Text>
    </Card>
  );
}

function OverdueTile({
  overdue,
  className,
  onPress,
}: {
  readonly overdue: DashboardView["overdue"];
  readonly className: string;
  readonly onPress: () => void;
}) {
  const { t, locale } = useI18n();
  return (
    <Card className={className} accessibilityLabel={t("dashboard.tile.overdue")} onPress={onPress}>
      <View className="flex-row items-center justify-between gap-1">
        <Text variant="labelMedium" color="onSurfaceVariant">
          {t("dashboard.tile.overdue")}
        </Text>
        {overdue.count > 0 ? (
          <Badge
            tone="warning"
            label={t("dashboard.tile.countInvoices", { count: overdue.count })}
          />
        ) : null}
      </View>
      <Text variant="headlineSmall" numeric>
        {formatMoney(locale, overdue.total)}
      </Text>
    </Card>
  );
}

function IncompleteExpenses({
  count,
  onOpen,
}: {
  readonly count: number;
  readonly onOpen: () => void;
}) {
  const { local } = useI18n();
  const title = local({ cs: "Nedokončené náklady", en: "Incomplete expenses" });
  return (
    <Card accessibilityLabel={title} onPress={onOpen}>
      <ListRow
        leading={AlertCircle}
        title={title}
        subtitle={local({
          cs: "Doplňte chybějící údaje pro účetnictví",
          en: "Finish missing details for your books",
        })}
        badge={<Badge tone="warning" label={String(count)} />}
      />
    </Card>
  );
}

function CashflowSection({
  points,
  onOpen,
}: {
  readonly points: DashboardView["cashflow"];
  readonly onOpen: () => void;
}) {
  const { t, locale } = useI18n();
  const { isWide } = useWindowSizeClass();
  const cashflowMax = maxCashflowAmount(points);
  return (
    <Section
      title={t("dashboard.cashflow.title")}
      action={<Button kind="text" label={t("common.action.view")} onPress={onOpen} />}
      className="flex-1"
    >
      <Card className="flex-1">
        <View className="flex-row gap-4">
          <View className="flex-row items-center gap-1">
            <View className="size-2.5 rounded-full bg-primary" />
            <Text variant="labelSmall" color="onSurfaceVariant">
              {t("dashboard.cashflow.income")}
            </Text>
          </View>
          <View className="flex-row items-center gap-1">
            <View className="size-2.5 rounded-full bg-tertiary" />
            <Text variant="labelSmall" color="onSurfaceVariant">
              {t("dashboard.cashflow.outgoing")}
            </Text>
          </View>
        </View>
        {isWide ? (
          <View className="h-36 flex-row items-end gap-1.5 border-b border-outline-variant pt-3">
            {Arr.map(points, (point) => {
              const inPct = Math.round(cashflowBarRatio(point.in.amount, cashflowMax) * 100);
              const outPct = Math.round(cashflowBarRatio(point.out.amount, cashflowMax) * 100);
              const label = Str.slice(0, 3)(formatMonth(locale, point.month));
              return (
                <View key={point.month} className="h-full flex-1 items-center justify-end gap-1">
                  <View className="w-full flex-1 flex-row items-end justify-center gap-0.5">
                    <View
                      className="w-2 rounded-t-xs bg-primary"
                      style={{ height: `${Math.max(inPct, 3)}%` }}
                    />
                    <View
                      className="w-2 rounded-t-xs bg-tertiary"
                      style={{ height: `${Math.max(outPct, 3)}%` }}
                    />
                  </View>
                  <Text variant="labelSmall" color="onSurfaceVariant" numberOfLines={1}>
                    {label}
                  </Text>
                </View>
              );
            })}
          </View>
        ) : (
          <View className="gap-3">
            {Arr.map(points, (point) => {
              const inPct = Math.round(cashflowBarRatio(point.in.amount, cashflowMax) * 100);
              const outPct = Math.round(cashflowBarRatio(point.out.amount, cashflowMax) * 100);
              return (
                <View key={point.month} className="gap-1">
                  <View className="flex-row items-center justify-between">
                    <Text variant="meta" color="onSurfaceVariant">
                      {formatMonth(locale, point.month)}
                    </Text>
                    <Text variant="meta" numeric>
                      {formatMoney(locale, point.net, { signed: true })}
                    </Text>
                  </View>
                  <View className="gap-1">
                    <View
                      className="h-1.5 rounded-xs bg-primary"
                      style={{ width: `${Math.max(inPct, 2)}%` }}
                    />
                    <View
                      className="h-1.5 rounded-xs bg-tertiary"
                      style={{ width: `${Math.max(outPct, 2)}%` }}
                    />
                  </View>
                </View>
              );
            })}
          </View>
        )}
      </Card>
    </Section>
  );
}
