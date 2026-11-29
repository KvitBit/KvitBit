import type { DashboardView, Money, ReportKind } from "@kvitbit/domain/contract";
import type { Remote } from "@kvitbit/ui-port/api";
import { formatMoney, formatMonth } from "@kvitbit/ui-port/format";
import * as Arr from "effect/Array";
import { AlertCircle } from "lucide-react-native";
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
  Text,
} from "../../ui";
import { cashflowBarRatio, maxCashflowAmount } from "./model";

export function DashboardOverview({
  state,
  onRetry,
  onOpenReport,
  onOpenIncompleteExpenses,
}: {
  readonly state: Remote<DashboardView>;
  readonly onRetry: () => void;
  readonly onOpenReport: (report: ReportKind) => void;
  readonly onOpenIncompleteExpenses: () => void;
}) {
  const { t } = useI18n();
  return (
    <RemoteView
      state={state}
      onRetry={onRetry}
      loading={<DashboardOverviewSkeleton label={t("common.state.loading")} />}
    >
      {(data) => (
        <View className="gap-4">
          <DashboardTiles data={data} onOpenReport={onOpenReport} />
          {data.incompleteExpenses > 0 ? (
            <IncompleteExpenses count={data.incompleteExpenses} onOpen={onOpenIncompleteExpenses} />
          ) : null}
          {data.cashflow.length > 0 ? (
            <CashflowSection points={data.cashflow} onOpen={() => onOpenReport("cashflow")} />
          ) : null}
        </View>
      )}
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
  const openReceivables = () => onOpenReport("receivables");
  return (
    <View className="flex-row flex-wrap gap-3">
      <MoneyTile
        title={t("dashboard.tile.revenue")}
        amount={data.revenue}
        onPress={() => onOpenReport("revenue")}
      />
      <MoneyTile
        title={t("dashboard.tile.expenses")}
        amount={data.expenses}
        onPress={() => onOpenReport("expenses")}
      />
      <MoneyTile
        title={t("dashboard.tile.unpaid")}
        amount={data.unpaid}
        onPress={openReceivables}
      />
      <OverdueTile overdue={data.overdue} onPress={openReceivables} />
    </View>
  );
}

function MoneyTile({
  title,
  amount,
  onPress,
}: {
  readonly title: string;
  readonly amount: Money;
  readonly onPress: () => void;
}) {
  const { locale } = useI18n();
  return (
    <Card className="min-w-[148px] grow basis-[45%]" accessibilityLabel={title} onPress={onPress}>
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
  onPress,
}: {
  readonly overdue: DashboardView["overdue"];
  readonly onPress: () => void;
}) {
  const { t, locale } = useI18n();
  return (
    <Card
      className="min-w-[148px] grow basis-[45%]"
      accessibilityLabel={t("dashboard.tile.overdue")}
      onPress={onPress}
    >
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
  const cashflowMax = maxCashflowAmount(points);
  return (
    <Section
      title={t("dashboard.cashflow.title")}
      action={<Button kind="text" label={t("common.action.view")} onPress={onOpen} />}
    >
      <Card>
        <View className="flex-row gap-4">
          <View className="flex-row items-center gap-1">
            <View className="h-2.5 w-2.5 rounded-full bg-primary" />
            <Text variant="labelSmall" color="onSurfaceVariant">
              {t("dashboard.cashflow.income")}
            </Text>
          </View>
          <View className="flex-row items-center gap-1">
            <View className="h-2.5 w-2.5 rounded-full bg-tertiary" />
            <Text variant="labelSmall" color="onSurfaceVariant">
              {t("dashboard.cashflow.outgoing")}
            </Text>
          </View>
        </View>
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
                    className="h-1.5 rounded-[3px] bg-primary"
                    style={{ width: `${Math.max(inPct, 2)}%` }}
                  />
                  <View
                    className="h-1.5 rounded-[3px] bg-tertiary"
                    style={{ width: `${Math.max(outPct, 2)}%` }}
                  />
                </View>
              </View>
            );
          })}
        </View>
      </Card>
    </Section>
  );
}
