import type { DashboardView, Money, ReportKind } from "@kvitbit/domain/contract";
import type { Remote } from "@kvitbit/ui-port/api";
import {
  formatCompactMoney,
  formatMoney,
  formatMonth,
  formatMonthShort,
} from "@kvitbit/ui-port/format";
import * as Arr from "effect/Array";
import * as BigDecimal from "effect/BigDecimal";
import * as Option from "effect/Option";
import AlertCircle from "lucide-react-native/icons/circle-exclamation-point";
import { type ReactNode, useState } from "react";
import { Pressable, ScrollView, View } from "react-native";
import { useI18n } from "../../i18n/i18n-provider";
import {
  Badge,
  Button,
  Card,
  cn,
  DashboardOverviewSkeleton,
  ListRow,
  RemoteView,
  Section,
  SplitRow,
  Text,
  useWindowSizeClass,
} from "../../ui";
import { cashflowBarPercent, defaultCashflowMonth, maxCashflowAmount } from "./model";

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
      cachedNotice={true}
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
        {overdue.count > 0 && (
          <Badge
            tone="warning"
            label={t("dashboard.tile.countInvoices", { count: overdue.count })}
          />
        )}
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
  const title = local({
    cs: "Nedokončené náklady",
    en: "Incomplete expenses",
    pl: "Niekompletne wydatki",
    sk: "Neúplné náklady",
    uk: "Неповні витрати",
    vi: "Chi phí chưa đầy đủ",
  });
  return (
    <Card accessibilityLabel={title} onPress={onOpen}>
      <ListRow
        leading={AlertCircle}
        title={title}
        subtitle={local({
          cs: "Doplňte chybějící údaje pro účetnictví",
          en: "Finish missing details for your books",
          pl: "Uzupełnij brakujące dane do księgowości",
          sk: "Doplňte chýbajúce údaje pre účtovníctvo",
          uk: "Доповніть відсутні дані для бухгалтерії",
          vi: "Bổ sung thông tin còn thiếu cho sổ sách kế toán",
        })}
        badge={<Badge tone="warning" label={String(count)} />}
      />
    </Card>
  );
}

type CashflowPoint = DashboardView["cashflow"][number];

function CashflowLegend({ maxMoney }: { readonly maxMoney: Money }) {
  const { t, locale } = useI18n();
  return (
    <View className="flex-row items-center justify-between gap-2">
      <View className="flex-row gap-3">
        <View className="flex-row items-center gap-1">
          <View className="size-2.5 rounded-full bg-primary" />
          <Text variant="labelMedium" color="onSurfaceVariant">
            {t("dashboard.cashflow.income")}
          </Text>
        </View>
        <View className="flex-row items-center gap-1">
          <View className="size-2.5 rounded-full bg-tertiary" />
          <Text variant="labelMedium" color="onSurfaceVariant">
            {t("dashboard.cashflow.outgoing")}
          </Text>
        </View>
      </View>
      <Text variant="labelMedium" color="onSurfaceVariant" numeric>
        {t("dashboard.cashflow.max", { amount: formatCompactMoney(locale, maxMoney) })}
      </Text>
    </View>
  );
}

function CashflowReadout({ point }: { readonly point: CashflowPoint }) {
  const { locale } = useI18n();
  const outgoingSigned: Money = {
    amount: BigDecimal.negate(point.out.amount),
    currency: point.out.currency,
  };
  return (
    <View className="flex-row items-center justify-between gap-2 rounded-xs border border-outline-variant/60 bg-surface-container-low px-2.5 py-1.5">
      <Text variant="labelMedium" numberOfLines={1}>
        {formatMonth(locale, point.month)}
      </Text>
      <View className="flex-row items-center gap-2.5">
        <Text variant="labelMedium" color="primary" numeric>
          {formatCompactMoney(locale, point.in, { signed: true })}
        </Text>
        <Text variant="labelMedium" color="tertiary" numeric>
          {formatCompactMoney(locale, outgoingSigned, { signed: true })}
        </Text>
      </View>
    </View>
  );
}

function CashflowBar({
  pct,
  barWidth,
  toneClass,
}: {
  readonly pct: number;
  readonly barWidth: string;
  readonly toneClass: string;
}) {
  return (
    <View
      className={cn(barWidth, "rounded-t-xs", toneClass, pct === 0 && "opacity-25")}
      style={pct === 0 ? { height: 1 } : { height: `${pct}%` }}
    />
  );
}

function CashflowColumn({
  point,
  cashflowMax,
  selected,
  isWide,
  onSelect,
}: {
  readonly point: CashflowPoint;
  readonly cashflowMax: BigDecimal.BigDecimal;
  readonly selected: boolean;
  readonly isWide: boolean;
  readonly onSelect: () => void;
}) {
  const { t, locale } = useI18n();
  const inPct = cashflowBarPercent(point.in.amount, cashflowMax);
  const outPct = cashflowBarPercent(point.out.amount, cashflowMax);
  const shortLabel = formatMonthShort(locale, point.month);
  const barWidth = isWide ? "w-2" : "w-3";
  const a11yLabel = `${formatMonth(locale, point.month)}, ${t("dashboard.cashflow.income")} ${formatMoney(locale, point.in)}, ${t("dashboard.cashflow.outgoing")} ${formatMoney(locale, point.out)}`;

  return (
    <Pressable
      testID={`cashflow-month-${point.month}`}
      accessibilityRole="button"
      accessibilityState={{ selected }}
      accessibilityLabel={a11yLabel}
      onPress={onSelect}
      className="min-w-12 flex-1 items-center"
    >
      <View
        className={cn(
          "h-24 w-full flex-row items-end justify-center gap-0.5 rounded-t-xs border-b border-outline-variant px-0.5",
          selected && "bg-surface-container-high/60",
        )}
      >
        <CashflowBar pct={inPct} barWidth={barWidth} toneClass="bg-primary" />
        <CashflowBar pct={outPct} barWidth={barWidth} toneClass="bg-tertiary" />
      </View>
      <View className={cn("items-center justify-center", isWide ? "mt-1 h-4" : "mt-1 h-7")}>
        <Text
          variant="labelMedium"
          color={selected ? "onSurface" : "onSurfaceVariant"}
          numberOfLines={1}
          {...(isWide
            ? {}
            : {
                className: "w-8 text-center",
                style: { transform: [{ rotate: "-45deg" }] },
              })}
        >
          {shortLabel}
        </Text>
      </View>
    </Pressable>
  );
}

function CashflowSection({
  points,
  onOpen,
}: {
  readonly points: DashboardView["cashflow"];
  readonly onOpen: () => void;
}) {
  const { t } = useI18n();
  const { isWide } = useWindowSizeClass();
  const [selectedMonth, setSelectedMonth] = useState<string | null>(() =>
    defaultCashflowMonth(points),
  );
  const cashflowMax = maxCashflowAmount(points);
  const firstPoint = points[0];
  if (firstPoint === undefined) return null;

  const selectedPoint = Option.getOrElse(
    Arr.findFirst(points, (point) => point.month === selectedMonth),
    () => {
      const fallback = defaultCashflowMonth(points);
      return Option.getOrElse(
        Arr.findFirst(points, (point) => point.month === fallback),
        () => firstPoint,
      );
    },
  );
  const maxMoney: Money = { amount: cashflowMax, currency: firstPoint.in.currency };

  return (
    <Section
      title={t("dashboard.cashflow.title")}
      action={<Button kind="text" label={t("common.action.view")} onPress={onOpen} />}
      className="flex-1"
    >
      <Card className="flex-1 gap-2.5">
        <CashflowLegend maxMoney={maxMoney} />
        <CashflowReadout point={selectedPoint} />
        <View className="relative">
          <View
            pointerEvents="none"
            className="absolute top-12 right-0 left-0 border-t border-outline-variant/40"
          />
          <ScrollView
            horizontal
            testID="cashflow-months"
            contentContainerClassName="grow items-end gap-2"
          >
            {Arr.map(points, (point) => (
              <CashflowColumn
                key={point.month}
                point={point}
                cashflowMax={cashflowMax}
                selected={point.month === selectedPoint.month}
                isWide={isWide}
                onSelect={() => setSelectedMonth(point.month)}
              />
            ))}
          </ScrollView>
        </View>
      </Card>
    </Section>
  );
}
