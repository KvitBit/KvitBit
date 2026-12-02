import type {
  DashboardView,
  ReportKind,
  WorkspaceSlug,
  WorkspaceSummary,
} from "@kvitbit/domain/contract";
import {
  inWorkspace,
  type KvitbitApiClient,
  type Remote,
  Remote as RemoteOps,
} from "@kvitbit/ui-port/api";
import type { Period, Route } from "@kvitbit/ui-port/view-models";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import { useFocusEffect } from "expo-router";
import { Camera, FilePlus2, MailPlus, UserPlus } from "lucide-react-native";
import { useCallback, useMemo, useRef, useState } from "react";
import { View } from "react-native";
import { useI18n } from "../../i18n/i18n-provider";
import { navigate } from "../../navigation/routes";
import { useRemote } from "../../runtime/api-runtime";
import { useSession } from "../../session/session-provider";
import {
  Banner,
  Button,
  Card,
  type Choice,
  DashboardOverviewSkeleton,
  ListRow,
  Screen,
  Section,
  SegmentedChoice,
  SplitRow,
  Text,
  useWindowSizeClass,
} from "../../ui";
import { useWorkspace } from "../../workspace/workspace-provider";
import { NotificationBell } from "../notifications/notification-bell";
import type { ReceivableDocumentRow } from "../reports/model";
import { canManageInvitations } from "../settings/permissions";
import { OverdueDocuments, RecentActivity, RecentDocuments } from "./dashboard-feeds";
import { DashboardOverview } from "./dashboard-overview";
import { loadOverdueDocuments, loadRecentDocuments, loadWorkspaceActivity } from "./data";
import {
  canWriteWorkspace,
  type DashboardActivity,
  type DashboardPeriodPreset,
  dashboardViewMode,
  periodRange,
  pragueToday,
  type RecentDashboardDocuments,
} from "./model";
import { usePagedFeed } from "./paged-feed";

export interface DashboardContentProps {
  readonly workspace: WorkspaceSummary;
  readonly userName?: string | null;
  readonly preset: DashboardPeriodPreset;
  readonly reportPeriod: Period;
  readonly onSelectPreset: (preset: DashboardPeriodPreset) => void;
  readonly dashboard: Remote<DashboardView>;
  readonly onRetryDashboard: () => void;
  readonly overdueDocs: Remote<ReadonlyArray<ReceivableDocumentRow>>;
  readonly onRetryOverdue: () => void;
  readonly recentDocs: Remote<RecentDashboardDocuments>;
  readonly onRetryRecent: () => void;
  readonly activity: Remote<ReadonlyArray<DashboardActivity>>;
  readonly onRetryActivity: () => void;
  readonly hasExpenses: Remote<boolean>;
  readonly onNavigate: (route: Route) => void;
}

function DashboardReadyBody(props: DashboardContentProps & { readonly isWide: boolean }) {
  const { t } = useI18n();
  const { workspace, isWide, onNavigate } = props;
  const ws = workspace.slug;
  const writable = canWriteWorkspace(workspace);
  const openReport = (report: ReportKind) =>
    onNavigate({ _tag: "Reports", ws, report, period: props.reportPeriod });
  const periodChoices: ReadonlyArray<Choice<DashboardPeriodPreset>> = useMemo(
    () => [
      { value: "this_month", label: t("common.time.thisMonth") },
      { value: "last_month", label: t("common.time.lastMonth") },
      { value: "this_quarter", label: t("common.time.thisQuarter") },
      { value: "this_year", label: t("common.time.thisYear") },
    ],
    [t],
  );
  const overdue = (
    <OverdueDocuments
      ws={ws}
      onNavigate={onNavigate}
      state={props.overdueDocs}
      onRetry={props.onRetryOverdue}
      openReceivables={() => openReport("receivables")}
    />
  );
  const recentDocs = (
    <RecentDocuments
      ws={ws}
      onNavigate={onNavigate}
      state={props.recentDocs}
      onRetry={props.onRetryRecent}
    />
  );
  const recentActivity = (
    <RecentActivity
      ws={ws}
      onNavigate={onNavigate}
      state={props.activity}
      onRetry={props.onRetryActivity}
    />
  );
  return (
    <>
      <SegmentedChoice
        label={t("reports.suite.period")}
        value={props.preset}
        choices={periodChoices}
        onChange={props.onSelectPreset}
      />
      {writable ? <QuickActions ws={ws} onNavigate={onNavigate} /> : null}
      <DashboardOverview
        state={props.dashboard}
        onRetry={props.onRetryDashboard}
        onOpenReport={openReport}
        onOpenIncompleteExpenses={() =>
          onNavigate({ _tag: "Expenses", ws, query: { incomplete: true } })
        }
        sideContent={isWide ? overdue : undefined}
      />
      {isWide ? (
        <SplitRow leftSpan={4} rightSpan={4} left={recentDocs} right={recentActivity} />
      ) : (
        <>
          {overdue}
          {recentActivity}
          {recentDocs}
        </>
      )}
    </>
  );
}

export function DashboardContent(props: DashboardContentProps) {
  const { t } = useI18n();
  const { isWide } = useWindowSizeClass();
  const { workspace, userName, onNavigate } = props;
  const mode = dashboardViewMode({
    workspace,
    documents: props.recentDocs,
    hasExpenses: props.hasExpenses,
  });

  const body =
    mode === "empty" ? (
      <GettingStarted workspace={workspace} onNavigate={onNavigate} />
    ) : mode === "loading" ? (
      <DashboardOverviewSkeleton label={t("common.state.loading")} />
    ) : (
      <DashboardReadyBody {...props} isWide={isWide} />
    );

  return (
    <View className="gap-4">
      {!isWide && userName !== null && userName !== undefined && userName !== "" ? (
        <Text variant="titleMedium" color="onSurfaceVariant">
          {t("dashboard.greeting", { name: userName })}
        </Text>
      ) : null}
      {workspace.closed ? <Banner tone="warning" text={t("shell.closedWorkspace")} /> : null}
      {body}
    </View>
  );
}

function GettingStarted({
  workspace,
  onNavigate,
}: {
  readonly workspace: WorkspaceSummary;
  readonly onNavigate: (route: Route) => void;
}) {
  const { t, local } = useI18n();
  const ws = workspace.slug;
  return (
    <Section title={t("dashboard.quick.title")}>
      <Card density="list">
        <ListRow
          leading={UserPlus}
          title={t("dashboard.quick.addContact")}
          onPress={() => onNavigate({ _tag: "Contact", ws, id: "new", mode: "edit" })}
        />
        <ListRow
          leading={FilePlus2}
          title={t("dashboard.quick.firstInvoice")}
          onPress={() => onNavigate({ _tag: "DocumentNew", ws, kind: "invoice" })}
        />
        {canManageInvitations(workspace.role, workspace.closed) ? (
          <ListRow
            leading={MailPlus}
            title={local({
              cs: "Pozvěte svou účetní nebo účetního",
              en: "Invite your accountant",
            })}
            onPress={() => onNavigate({ _tag: "Settings", ws, section: "team" })}
          />
        ) : null}
      </Card>
    </Section>
  );
}

function QuickActions({
  ws,
  onNavigate,
}: {
  readonly ws: WorkspaceSlug;
  readonly onNavigate: (route: Route) => void;
}) {
  const { t, local } = useI18n();
  return (
    <Section title={local({ cs: "Rychlé akce", en: "Quick actions" })}>
      <View className="flex-row flex-wrap gap-2">
        <Button
          label={t("shell.fab.newInvoice")}
          icon={FilePlus2}
          onPress={() => onNavigate({ _tag: "DocumentNew", ws, kind: "invoice" })}
          testID="dashboard-action-new-invoice"
        />
        <Button
          kind="tonal"
          label={t("shell.fab.snapReceipt")}
          icon={Camera}
          onPress={() => onNavigate({ _tag: "ExpenseCapture", ws })}
          testID="dashboard-action-capture-expense"
        />
        <Button
          kind="outlined"
          label={t("dashboard.quick.addContact")}
          icon={UserPlus}
          onPress={() => onNavigate({ _tag: "Contact", ws, id: "new", mode: "edit" })}
          testID="dashboard-action-add-contact"
        />
      </View>
    </Section>
  );
}

function useExpensePresence(workspace: WorkspaceSummary) {
  const canWrite = canWriteWorkspace(workspace);
  return useRemote(
    useMemo(
      () =>
        canWrite
          ? (api: KvitbitApiClient) =>
              Effect.map(
                api.expenses.list({ params: inWorkspace(workspace.id), query: { limit: 1 } }),
                (page) => page.items.length > 0 || page.nextCursor !== null,
              )
          : null,
      [workspace.id, canWrite],
    ),
  );
}

export function DashboardScreen() {
  const { workspace } = useWorkspace();
  return <WorkspaceDashboard key={workspace.id} workspace={workspace} />;
}

function WorkspaceDashboard({ workspace }: { readonly workspace: WorkspaceSummary }) {
  const session = useSession();
  const { t } = useI18n();
  const [preset, setPreset] = useState<DashboardPeriodPreset>("this_month");
  const visited = useRef<boolean>(false);
  const today = useMemo(() => pragueToday(), []);
  const range = useMemo(() => periodRange(preset, today), [preset, today]);

  const dashboard = useRemote(
    useCallback(
      (api: KvitbitApiClient) =>
        api.reports.dashboard({
          params: inWorkspace(workspace.id),
          query: { from: range.from, to: range.to },
        }),
      [workspace.id, range.from, range.to],
    ),
  );

  const overdueDocs = useRemote(
    useCallback(
      (api: KvitbitApiClient) =>
        loadOverdueDocuments({ api, workspaceId: workspace.id, query: { from: today, to: today } }),
      [workspace.id, today],
    ),
  );

  const recentDocs = useRemote(
    useCallback(
      (api: KvitbitApiClient) => loadRecentDocuments({ api, workspaceId: workspace.id }),
      [workspace.id],
    ),
  );

  const loadActivity = useCallback(
    (api: KvitbitApiClient) => loadWorkspaceActivity({ api, workspaceId: workspace.id }),
    [workspace.id],
  );
  const activity = usePagedFeed(loadActivity);

  const hasExpenses = useExpensePresence(workspace);

  const refreshing = Arr.some(
    [dashboard.state, overdueDocs.state, recentDocs.state, hasExpenses.state],
    (state) => RemoteOps.isBusy<unknown, unknown>(state),
  );

  const reloadDashboard = dashboard.reload;
  const reloadOverdue = overdueDocs.reload;
  const reloadRecent = recentDocs.reload;
  const reloadActivity = activity.reload;
  const reloadExpenses = hasExpenses.reload;
  const onRefresh = useCallback(() => {
    reloadDashboard();
    reloadOverdue();
    reloadRecent();
    reloadExpenses();
    reloadActivity();
  }, [reloadDashboard, reloadOverdue, reloadRecent, reloadExpenses, reloadActivity]);

  useFocusEffect(
    useCallback(() => {
      if (visited.current) onRefresh();
      visited.current = true;
    }, [onRefresh]),
  );

  const { isExpanded } = useWindowSizeClass();
  const userName = session.state.status === "signed-in" ? session.state.user.name : null;

  return (
    <Screen
      title={dashboardScreenTitle(isExpanded, workspace.name, t("dashboard.title"))}
      onRefresh={onRefresh}
      refreshing={refreshing}
      actions={<NotificationBell />}
    >
      <DashboardContent
        workspace={workspace}
        userName={userName}
        preset={preset}
        reportPeriod={range.reportPeriod}
        onSelectPreset={setPreset}
        dashboard={dashboard.state}
        onRetryDashboard={reloadDashboard}
        overdueDocs={overdueDocs.state}
        onRetryOverdue={reloadOverdue}
        recentDocs={recentDocs.state}
        onRetryRecent={reloadRecent}
        activity={activity.state}
        onRetryActivity={reloadActivity}
        hasExpenses={hasExpenses.state}
        onNavigate={(route) => navigate(route)}
      />
    </Screen>
  );
}

function dashboardScreenTitle(
  isExpanded: boolean,
  workspaceName: string,
  fallback: string,
): string {
  return isExpanded || workspaceName === "" ? fallback : workspaceName;
}
